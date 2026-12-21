// Data Hub — Flashscore (feed x-fsign + GraphQL de cotes).
// Source unique du Laboratoire v2 : 1X2, résultat mi-temps, BTTS et Over/Under.
//
// Flashscore n'est pas une API publique : la collecte reste volontairement
// lente. Les appels sont séquentiels, espacés d'un délai irrégulier autour de
// `delayMs`, avec retry sur 429/5xx et un disjoncteur de 30 min sur 403 pour ne
// jamais insister sur une IP déjà refusée. Tous les matchs du feed sont tentés,
// par lots, et seuls ceux qui couvrent au moins trois des huit marchés Lab
// sont conservés (les signatures partielles portent alors des « ? »).

const DEFAULT_FEED_HOST = 'https://local-global.flashscore.ninja/2/x/feed';
const DEFAULT_ODDS_URL = 'https://global.ds.lsapp.eu/odds/pq_graphql';
const DEFAULT_FSIGN = 'SW9D1eZo';
const DEFAULT_ODDS_HASH = 'oce';
const DEFAULT_PROJECT_ID = 2;
const DEFAULT_GEO = 'FR';
const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Marchés que le moteur Observatoire consomme réellement. Un match entre
// dans le Lab dès qu'au moins trois d'entre eux sont présents : la
// signature porte alors des « ? » sur les blocs manquants, sans être rejetée.
export const LAB_REQUIRED_MARKETS = Object.freeze([
  '1x2',
  'btts',
  'half-time',
  'over-under-1-5',
  'over-under-2-5',
  'over-under-3-5',
  'half-full-time',
  'correct-score',
]);

const HALF_FULL_LABELS = Object.freeze([
  '1/1', '1/X', '1/2', 'X/1', 'X/X', 'X/2', '2/1', '2/X', '2/2',
]);
const HALF_FULL_SET = new Set(HALF_FULL_LABELS);

// Score exact : grille commune 0:0–4:4 (25 issues). Les books proposent des
// scores hors grille très variables (5:0, 1:6…) : ils sont ignorés à la
// normalisation plutôt que de publier des médianes sur des ensembles incohérents.
const CORRECT_SCORE_LABELS = Object.freeze(
  Array.from({ length: 5 }, (_, h) => Array.from({ length: 5 }, (_, a) => `${h}:${a}`)).flat()
);
const CORRECT_SCORE_SET = new Set(CORRECT_SCORE_LABELS);

const MAX_WARNINGS = 50;

const RETRY_BASE_MS = 5_000;
const BLOCK_MS = 30 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;

const round = (v, d = 4) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null;


function dayOffset(date, nowMs = Date.now()) {
  const today = new Date(nowMs);
  const utcToday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const target = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(target.getTime())) throw new Error(`date invalide : ${date}`);
  return Math.round((target.getTime() - utcToday) / 86_400_000);
}

function decimal(value) {
  const n = Number.parseFloat(String(value));
  return Number.isFinite(n) && n > 1 ? n : null;
}

function toInt(value) {
  const n = Number.parseInt(String(value), 10);
  return Number.isFinite(n) ? n : null;
}

// Mélange de Fisher-Yates : rend l'ordre des appels non reproductible.
function shuffled(items, random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Champs du feed : enregistrements par « ~ », champs par « ¬ », clé/valeur par « ÷ ».
function feedFields(chunk) {
  const fields = {};
  for (const part of chunk.split('¬')) {
    const i = part.indexOf('÷');
    if (i > 0) fields[part.slice(0, i)] = part.slice(i + 1);
  }
  return fields;
}

/** Matchs d'une journée : id, compétition, statut, coup d'envoi, équipes, score final. */
export function parseFeed(text = '') {
  const matches = [];
  let league = null;
  let current = null;
  for (const chunk of String(text).split('~')) {
    if (!chunk) continue;
    const fields = feedFields(chunk);
    if (fields.ZA) {
      league = fields.ZA.trim() || league;
      if (!fields.AA) {
        current = null;
        continue;
      }
    }
    if (fields.AA) {
      current = {
        id: fields.AA,
        league,
        status: fields.AB || null,
        startTimestamp: toInt(fields.AD),
        home: null,
        away: null,
        homeScore: null,
        awayScore: null,
      };
      matches.push(current);
    }
    if (!current) continue;
    if (fields.AE !== undefined) current.home = fields.AE;
    if (fields.AF !== undefined) current.away = fields.AF;
    if (fields.AB) current.status = fields.AB;
    // AG/AH valent « 0 » sur les matchs à venir : on ne les retient que terminés.
    if (current.status === '3') {
      const home = toInt(fields.AG);
      const away = toInt(fields.AH);
      if (home !== null) current.homeScore = home;
      if (away !== null) current.awayScore = away;
    }
  }
  return matches;
}

/**
 * Score de la première période, lu dans `df_sui_1_{id}` :
 * `AC÷1st Half¬IG÷1¬IH÷0` = 1-0 à la mi-temps (vérifié sur les buts et leurs minutes).
 */
export function parseHalfTimeScore(text = '') {
  for (const chunk of String(text).split('~')) {
    if (!chunk) continue;
    const fields = feedFields(chunk);
    if (!fields.AC || !/1st half/i.test(fields.AC)) continue;
    const home = toInt(fields.IG);
    const away = toInt(fields.IH);
    if (home !== null && away !== null) return { home, away };
  }
  return null;
}

/**
 * Détail des périodes du résumé `df_sui_1_{id}`. En additionnant les deux
 * périodes on obtient un second score final, indépendant des champs AG/AH du
 * feed : un désaccord signale une donnée suspecte sans rien corriger.
 */
export function parsePeriodScores(text = '') {
  let first = null;
  let second = null;
  for (const chunk of String(text).split('~')) {
    if (!chunk) continue;
    const fields = feedFields(chunk);
    const label = String(fields.AC || '').toLowerCase();
    const home = toInt(fields.IG);
    const away = toInt(fields.IH);
    if (home === null || away === null) continue;
    if (label.includes('1st half')) first = { home, away };
    else if (label.includes('2nd half')) second = { home, away };
  }
  if (!first) return null;
  return {
    home: first.home,
    away: first.away,
    secondHalf: second,
    final: second ? { home: first.home + second.home, away: first.away + second.away } : null,
  };
}

function aggregateSides(perBookmaker, labels) {
  // Médianes calculées sur les seuls books proposant TOUTES les issues :
  // mélanger des ensembles de books différents par issue fausserait la
  // marge retirée ensuite. Si aucun book n'est complet, le marché est
  // abandonné (null) plutôt que de publier un consensus incohérent.
  const source = [...perBookmaker.entries()].filter(([, bucket]) =>
    labels.every((l) => bucket[l] !== undefined)
  );
  if (!source.length) return null;
  const sides = [];
  for (const label of labels) {
    const oddsByBookmaker = {};
    const values = [];
    const openings = [];
    for (const [bookmaker, bucket] of source) {
      const side = bucket[label];
      if (!side) continue;
      oddsByBookmaker[bookmaker] = side.value;
      values.push(side.value);
      openings.push(side.opening);
    }
    if (!values.length) return null;
    sides.push({
      label,
      // `odds[0]` reste une cote valide ; le moteur préfère `consensusOdds`.
      odds: values,
      consensusOdds: round(median(values)),
      openingOdds: round(median(openings)),
      bookmaker: 'consensus',
      bookmakers: values.length,
      oddsByBookmaker,
    });
  }
  return sides;
}

/**
 * Transforme la réponse `findOddsByEventId` en marchés du Lab v2.
 * Chaque issue est agrégée sur les bookmakers disponibles (médiane des cotes) :
 * le moteur n'attend qu'une cote par issue, `oddsByBookmaker` garde le détail.
 */
export function normalizeOddsPayload(payload = {}) {
  const data = payload?.data?.findOddsByEventId;
  const entries = Array.isArray(data?.odds) ? data.odds : [];
  const names = new Map(
    (Array.isArray(data?.settings?.bookmakers) ? data.settings.bookmakers : []).map((b) => [
      String(b?.bookmaker?.id),
      b?.bookmaker?.name || `book-${b?.bookmaker?.id}`,
    ])
  );
  const bookmakerName = (id) => names.get(String(id)) || `book-${id}`;

  // Certaines réponses exposent l'identité domicile/extérieur des participants.
  // Quand c'est le cas, on s'en sert au lieu de supposer que le premier
  // participant du tableau est le domicile (l'ordre peut varier d'un bookmaker
  // à l'autre et inverserait les libellés 1/2, donc les résultats du Lab).
  const participants = [
    ...(Array.isArray(data?.eventParticipants) ? data.eventParticipants : []),
    ...(Array.isArray(data?.participants) ? data.participants : []),
  ];
  const participantId = (p) => String(p?.id ?? p?.participantId ?? p?.eventParticipantId ?? '');
  const role = (p) => String(p?.role ?? p?.homeAway ?? '').toLowerCase();
  const homeIds = new Set(
    participants.filter((p) => p?.home === true || p?.isHome === true || role(p) === 'home').map(participantId).filter(Boolean)
  );
  const awayIds = new Set(
    participants.filter((p) => p?.away === true || p?.isAway === true || role(p) === 'away').map(participantId).filter(Boolean)
  );
  // Sans participants explicites (cas réel observé : le payload n'en expose
  // aucun), l'identité domicile se détermine UNE fois par événement : vote
  // majoritaire sur la paire ordonnée (premier, second participant) des
  // entrées HOME_DRAW_AWAY. Une entrée bookmaker qui ne contient pas cette
  // paire est ensuite ignorée plutôt que de supposer sa propre position —
  // c'est ce qui empêchait un mélange silencieux 1/2 entre books.
  const pairVotes = new Map();
  for (const entry of entries) {
    if (entry?.bettingType !== 'HOME_DRAW_AWAY') continue;
    const ids = (entry.odds || [])
      .filter((item) => item?.active !== false && item.eventParticipantId)
      .map((item) => String(item.eventParticipantId));
    if (ids.length < 2) continue;
    const pair = `${ids[0]}|${ids[1]}`;
    pairVotes.set(pair, (pairVotes.get(pair) || 0) + 1);
  }
  let votedHomeId = null;
  let votedAwayId = null;
  let bestVotes = 0;
  for (const [, count] of pairVotes) bestVotes = Math.max(bestVotes, count);
  const winningPairs = [...pairVotes.entries()].filter(([, count]) => count === bestVotes);
  // Égalité parfaite entre paires différentes : aucune circonscription
  // fiable du domicile — les entrées concernées seront ignorées (marché
  // perdu) plutôt que de risquer une inversion silencieuse 1/2.
  const ambiguousHome = winningPairs.length > 1;
  if (!ambiguousHome && winningPairs.length === 1) {
    [votedHomeId, votedAwayId] = winningPairs[0][0].split('|');
  }

  const collect = (bettingType, bettingScope, extract) => {
    const perBookmaker = new Map();
    for (const entry of entries) {
      if (entry?.bettingType !== bettingType || entry?.bettingScope !== bettingScope) continue;
      const sides = extract(entry);
      if (!sides) continue;
      const bookmaker = bookmakerName(entry.bookmakerId);
      const bucket = perBookmaker.get(bookmaker) || {};
      for (const [label, side] of Object.entries(sides)) {
        if (bucket[label] !== undefined) continue;
        const value = decimal(side?.value ?? side);
        if (value === null) continue;
        bucket[label] = { value, opening: decimal(side?.opening) ?? value };
      }
      if (Object.keys(bucket).length) perBookmaker.set(bookmaker, bucket);
    }
    return perBookmaker;
  };

  const sideOf = (item) => ({ value: item.value, opening: item.opening });

  // 1X2 : le nul n'a pas de participant. Quand l'identité domicile/extérieur est
  // fournie, on la respecte ; sinon on garde l'ordre du feed par défaut.
  const hda = (entry) => {
    const items = (entry.odds || []).filter((item) => item?.active !== false);
    const withParticipant = items.filter((item) => item.eventParticipantId);
    const draw = items.find((item) => !item.eventParticipantId);
    if (withParticipant.length < 2 || !draw) return null;
    const byId = (ids) => withParticipant.find((item) => ids.has(String(item.eventParticipantId)));
    const home =
      byId(homeIds) ||
      (votedHomeId ? byId(new Set([votedHomeId])) : null) ||
      (!votedHomeId && !ambiguousHome ? withParticipant[0] : null);
    const away =
      byId(awayIds) ||
      (votedAwayId ? byId(new Set([votedAwayId])) : null) ||
      (!votedHomeId && !ambiguousHome ? withParticipant.find((item) => item !== home) || withParticipant[1] : null);
    if (!home || !away) return null;
    return { 1: sideOf(home), X: sideOf(draw), 2: sideOf(away) };
  };

  const btts = (entry) => {
    const items = (entry.odds || []).filter((item) => item?.active !== false);
    const yes = items.find((item) => item.bothTeamsToScore === true);
    const no = items.find((item) => item.bothTeamsToScore === false);
    if (!yes || !no) return null;
    return { Oui: sideOf(yes), Non: sideOf(no) };
  };

  // Mi-temps / fin de match : les 9 combinaisons (issue MT / issue FT) sont
  // exigées pour qu'un bookmaker compte ; un book incomplet est écarté.
  const halfFull = (entry) => {
    const items = (entry.odds || []).filter((item) => item?.active !== false);
    const out = {};
    for (const item of items) {
      const label = String(item?.winner || '').toUpperCase();
      if (!HALF_FULL_SET.has(label) || out[label] !== undefined) continue;
      const side = sideOf(item);
      if (decimal(side.value) === null) continue;
      out[label] = side;
    }
    if (!HALF_FULL_LABELS.every((label) => out[label] !== undefined)) return null;
    return out;
  };

  // Score exact : les 25 issues de la grille commune sont exigées actives
  // chez un bookmaker pour qu'il compte ; un book incomplet est écarté.
  const correctScore = (entry) => {
    const items = (entry.odds || []).filter((item) => item?.active !== false);
    const out = {};
    for (const item of items) {
      const label = String(item?.score || '').trim();
      if (!CORRECT_SCORE_SET.has(label) || out[label] !== undefined) continue;
      const side = sideOf(item);
      if (decimal(side.value) === null) continue;
      out[label] = side;
    }
    if (!CORRECT_SCORE_LABELS.every((label) => out[label] !== undefined)) return null;
    return out;
  };

  const totals = (line) => (entry) => {
    const items = (entry.odds || []).filter(
      (item) =>
        item?.active !== false &&
        Number.parseFloat(String(item?.handicap?.value)) === line
    );
    const over = items.find((item) => String(item.selection).toUpperCase() === 'OVER');
    const under = items.find((item) => String(item.selection).toUpperCase() === 'UNDER');
    if (!over || !under) return null;
    return { Over: sideOf(over), Under: sideOf(under) };
  };

  const markets = {};
  const put = (key, sides) => {
    if (sides) markets[key] = sides;
  };
  put('1x2', aggregateSides(collect('HOME_DRAW_AWAY', 'FULL_TIME', hda), ['1', 'X', '2']));
  put('half-time', aggregateSides(collect('HOME_DRAW_AWAY', 'FIRST_HALF', hda), ['1', 'X', '2']));
  put('btts', aggregateSides(collect('BOTH_TEAMS_TO_SCORE', 'FULL_TIME', btts), ['Oui', 'Non']));
  put('half-full-time', aggregateSides(collect('HALF_FULL_TIME', 'FULL_TIME', halfFull), HALF_FULL_LABELS));
  put('correct-score', aggregateSides(collect('CORRECT_SCORE', 'FULL_TIME', correctScore), CORRECT_SCORE_LABELS));
  for (const line of [1.5, 2.5, 3.5]) {
    const key = `over-under-${String(line).replace('.', '-')}`;
    put(key, aggregateSides(collect('OVER_UNDER', 'FULL_TIME', totals(line)), ['Over', 'Under']));
  }

  const bookmakers = names.size
    ? [...names.values()]
    : [...new Set(entries.map((entry) => bookmakerName(entry.bookmakerId)))];
  return { markets, bookmakers, entries: entries.length };
}

/** Nombre de marchés Lab présents (tableau d'issues non vide) d'un match. */
export function countLabMarkets(markets = {}) {
  return LAB_REQUIRED_MARKETS.filter((key) => Array.isArray(markets[key]) && markets[key].length > 0).length;
}

/** Seuil d'acceptation d'un match dans l'Observatoire : au moins 3 des 8 marchés. */
export const LAB_MIN_MARKETS = 3;

export function hasLabMarkets(markets = {}) {
  return countLabMarkets(markets) >= LAB_MIN_MARKETS;
}

/**
 * Extrait les constantes découvrables d'un bundle ou de la page d'accueil :
 * hash de la requête persistée des cotes, x-fsign du feed, URL du endpoint
 * GraphQL des cotes (config client_urls). Les bundles échappent les slashes
 * et les guillemets (JSON dans une chaîne JS) : on normalise avant les regex.
 * L'hôte du feed n'y figure pas sous une forme exploitable : il reste une
 * valeur d'environnement/défaut, sans découverte automatique.
 */
export function extractSourceConfig(text) {
  const t = String(text || '').replaceAll('\\/', '/').replaceAll('\\"', '"');
  const out = {};
  const hash = t.match(/ODDS_EVENT_COMPARISON\s*[:=]\s*"([^"]+)"/);
  if (hash) out.oddsHash = hash[1];
  const sign = t.match(/feed_sign\s*=\s*['"]([^'"]+)['"]/);
  if (sign) out.feedSign = sign[1];
  const odds = t.match(/"odds"\s*:\s*"(https:\/\/[^"]+pq_graphql)"/);
  if (odds) out.oddsUrl = odds[1];
  return out;
}

export function extractOddsComparisonHash(text) {
  return extractSourceConfig(text).oddsHash || null;
}

export function extractFeedSign(text) {
  return extractSourceConfig(text).feedSign || null;
}

async function discoverFromBundles({ fetchImpl = null, homeUrl = 'https://www.flashscore.com/football/', extraHeaders = {}, throttle = null, maxFetches = 80, wanted = [] } = {}) {
  // Wrapper par defaut : extraire la reference globale `fetch` casse
  // l'appel sous workerd ("Illegal invocation", contexte `this` exige).
  const doFetch = fetchImpl ?? ((...args) => fetch(...args));
  const seen = new Set();
  let budget = maxFetches;
  const found = {};
  const complete = () => wanted.length > 0 && wanted.every((k) => found[k]);
  const getText = async (url) => {
    if (seen.has(url) || budget-- <= 0) return null;
    seen.add(url);
    if (throttle) await throttle();
    try {
      const res = await doFetch(url, { headers: { ...extraHeaders }, signal: AbortSignal.timeout(20_000) });
      if (res?.status !== 200) return null;
      return await res.text();
    } catch {
      return null;
    }
  };
  const absorb = (text) => {
    if (!text) return;
    const part = extractSourceConfig(text);
    for (const [k, v] of Object.entries(part)) {
      if (v && !found[k]) found[k] = v;
    }
  };
  const home = await getText(homeUrl);
  if (!home) return found;
  absorb(home);
  if (complete()) return found;
  const queue = [];
  for (const m of home.matchAll(/<script[^>]+src="([^"]+)"/gi)) {
    try { queue.push(new URL(m[1], homeUrl).href); } catch { /* src invalide : ignorée */ }
  }
  for (let i = 0; i < queue.length; i += 1) {
    const text = await getText(queue[i]);
    if (!text) continue;
    absorb(text);
    if (complete()) return found;
    for (const m of text.matchAll(/([A-Za-z0-9_-]*(?:FindOddsByEventId|HashQueries)[A-Za-z0-9_.-]*\.js)/g)) {
      try {
        const ref = new URL(m[1], queue[i]).href;
        if (!seen.has(ref)) queue.push(ref);
      } catch { /* référence invalide : ignorée */ }
    }
  }
  return found;
}

/**
 * Découvre les constantes de la source depuis les bundles JS publics du
 * site (page d'accueil → bundles → chunks FindOddsByEventId/HashQueries).
 * Lecture seule, bornée en nombre de fetches ; champs absents si introuvables.
 */
export async function discoverSourceConfig(options = {}) {
  return discoverFromBundles({ ...options, wanted: ['oddsHash', 'feedSign', 'oddsUrl'] });
}

export async function discoverOddsHash(options = {}) {
  const found = await discoverFromBundles({ ...options, wanted: ['oddsHash'] });
  return found.oddsHash || null;
}

export async function discoverFeedSign(options = {}) {
  const found = await discoverFromBundles({ ...options, wanted: ['feedSign'] });
  return found.feedSign || null;
}

export function createFlashscoreClient({
  cfg = {},
  fetchImpl = null,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
} = {}) {
  const doFetch = fetchImpl ?? ((...args) => fetch(...args));
  const enabled = cfg.flashscoreEnabled !== false;
  const feedHost = String(cfg.flashscoreFeedHost || DEFAULT_FEED_HOST).replace(/\/+$/, '');
  let oddsUrl = String(cfg.flashscoreOddsUrl || cfg.flashscoreDiscoveredOddsUrl || DEFAULT_ODDS_URL);
  let fsign = cfg.flashscoreFsign || cfg.flashscoreDiscoveredFsign || DEFAULT_FSIGN;
  let oddsHash = cfg.flashscoreOddsHash || cfg.flashscoreDiscoveredHash || DEFAULT_ODDS_HASH;
  let lastSourceDiscoveryAt = 0;
  let sourceDiscoveryInFlight = null;
  const projectId = Number(cfg.flashscoreProjectId) || DEFAULT_PROJECT_ID;
  const geo = String(cfg.flashscoreGeo || DEFAULT_GEO).toUpperCase();
  const subdivision = String(cfg.flashscoreSubdivision || geo).toUpperCase();
  const userAgent = cfg.flashscoreUserAgent || DEFAULT_UA;
  const delayMs = Math.max(0, Number(cfg.flashscoreDelayMs ?? 1_500) || 0);
  const retryBaseMs = Math.max(0, Number(cfg.flashscoreRetryBaseMs ?? RETRY_BASE_MS) || 0);
  const fetchHalfTime = cfg.flashscoreFetchHalfTime !== false;
  const random = typeof cfg.random === 'function' ? cfg.random : Math.random;

  // Espacement irrégulier : attendre exactement `delayMs` entre chaque appel
  // dessine un rythme d'automate. On tire à chaque fois entre 0,8× et 1,5×,
  // donc jamais plus vite que 1,2 s avec le réglage par défaut.
  const jitteredDelay = () => (delayMs > 0 ? Math.round(delayMs * (0.8 + random() * 0.7)) : 0);
  const jitteredBackoff = (attempt) => Math.round(retryBaseMs * 2 ** attempt * (0.75 + random() * 0.5));

  let lastCallAt = 0;
  let calls = 0;
  let lastStatus = null;
  let blockedUntil = 0;

  const isBlocked = () => blockedUntil > now();
  const headers = () => ({
    'User-Agent': userAgent,
    Accept: '*/*',
    'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
    Referer: 'https://www.flashscore.com/',
  });

  async function pace() {
    const wait = jitteredDelay() - (now() - lastCallAt);
    if (wait > 0) await sleepImpl(wait);
  }

  function retryDelay(res, attempt) {
    const raw = res?.headers?.get?.('retry-after');
    const seconds = Number.parseFloat(String(raw));
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(60_000, seconds * 1000);
    return jitteredBackoff(attempt);
  }

  // Constantes retirées côté source (hash 404, x-fsign 401, URL des cotes
  // injoignable) : redécouverte unique depuis les bundles publics, appliquée
  // aux champs réellement changés (persistance seulement si non épinglés
  // par l'environnement), cooldown 10 min entre passages.
  async function refreshSourceConfig() {
    if (sourceDiscoveryInFlight) return sourceDiscoveryInFlight;
    if (lastSourceDiscoveryAt && now() - lastSourceDiscoveryAt < 10 * 60_000) return null;
    lastSourceDiscoveryAt = now();
    sourceDiscoveryInFlight = (async () => {
      try {
        const found = await discoverSourceConfig({
          fetchImpl: doFetch,
          extraHeaders: headers(),
          throttle: async () => { await sleepImpl(200); },
        });
        const changed = {};
        if (found.oddsHash && found.oddsHash !== oddsHash) {
          oddsHash = found.oddsHash;
          changed.oddsHash = found.oddsHash;
          if (!cfg.flashscoreOddsHash) { try { cfg.onOddsHashDiscovered?.(found.oddsHash); } catch { /* best-effort */ } }
        }
        if (found.feedSign && found.feedSign !== fsign) {
          fsign = found.feedSign;
          changed.feedSign = found.feedSign;
          if (!cfg.flashscoreFsign) { try { cfg.onFsignDiscovered?.(found.feedSign); } catch { /* best-effort */ } }
        }
        if (found.oddsUrl && found.oddsUrl !== oddsUrl) {
          oddsUrl = found.oddsUrl;
          changed.oddsUrl = found.oddsUrl;
          if (!cfg.flashscoreOddsUrl) { try { cfg.onOddsUrlDiscovered?.(found.oddsUrl); } catch { /* best-effort */ } }
        }
        return Object.keys(changed).length ? changed : null;
      } catch {
        return null;
      } finally {
        sourceDiscoveryInFlight = null;
      }
    })();
    return sourceDiscoveryInFlight;
  }

  async function httpText(url, extraHeaders, label, options = {}) {
    let refreshedSource = false;
    for (let attempt = 0; attempt <= 2; attempt += 1) {
      if (isBlocked()) {
        throw new Error('Flashscore : collecte suspendue 30 min après un refus 403.');
      }
      await pace();
      let res;
      try {
        const requestUrl = typeof url === 'function' ? url() : url;
        res = await doFetch(requestUrl, { headers: { ...headers(), ...(typeof extraHeaders === 'function' ? extraHeaders() : extraHeaders) }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      } catch (error) {
        lastCallAt = now();
        calls += 1;
        if (attempt < 2) {
          await sleepImpl(jitteredBackoff(attempt));
          continue;
        }
        if (options.allowHashRefresh && !refreshedSource) {
          refreshedSource = true;
          const changed = await refreshSourceConfig();
          if (changed?.oddsUrl) { attempt = -1; continue; }
        }
        const err = new Error(`Flashscore ${label} : réseau (${error?.message || error})`);
        err.status = null;
        throw err;
      }
      lastCallAt = now();
      calls += 1;
      lastStatus = res.status;
      const text = await res.text();
      if (res.status === 200) return text;

      if (res.status === 401 && options.allowFsignRefresh && attempt === 0) {
        const changed = await refreshSourceConfig();
        if (changed?.feedSign) continue;
      }
      if (res.status === 401) {
        const err = new Error('Flashscore : en-tête x-fsign refusé (401).');
        err.status = 401;
        throw err;
      }
      if (res.status === 403) {
        blockedUntil = now() + BLOCK_MS;
        const err = new Error('Flashscore : accès refusé (403), collecte suspendue 30 min.');
        err.status = 403;
        throw err;
      }
      if (res.status === 404 && options.allowHashRefresh && attempt === 0 && !refreshedSource) {
        refreshedSource = true;
        const changed = await refreshSourceConfig();
        if (changed?.oddsHash || changed?.oddsUrl) continue;
      }
      if (res.status === 429 || res.status >= 500) {
        if (attempt < 2) {
          await sleepImpl(res.status === 429 ? retryDelay(res, attempt) : jitteredBackoff(attempt));
          continue;
        }
        if (res.status === 429) blockedUntil = now() + BLOCK_MS;
        const err = new Error(
          res.status === 429
            ? 'Flashscore : trop de requêtes (429), collecte suspendue 30 min.'
            : `Flashscore ${label} : HTTP ${res.status}`
        );
        err.status = res.status;
        throw err;
      }
      const err = new Error(`Flashscore ${label} : HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const err = new Error(`Flashscore ${label} : échec après plusieurs tentatives.`);
    err.status = null;
    throw err;
  }

  const oddsEndpoint = (eventId) => {
    const url = new URL(oddsUrl);
    url.searchParams.set('_hash', oddsHash);
    url.searchParams.set('eventId', eventId);
    url.searchParams.set('projectId', String(projectId));
    url.searchParams.set('geoIpCode', geo);
    url.searchParams.set('geoIpSubdivisionCode', subdivision);
    return url.toString();
  };

  function status() {
    return {
      nom: 'flashscore',
      active: enabled,
      geo,
      subdivision,
      delayMs,
      calls,
      lastStatus,
      blocked: isBlocked(),
      blockedUntil: isBlocked() ? new Date(blockedUntil).toISOString() : null,
      oddsHash,
      feedSign: fsign,
      oddsUrl,
    };
  }

  /**
   * Un lot de la journée : `offset`/`limit` permettent d'étaler la collecte
   * sur plusieurs passages plutôt que d'épuiser le feed d'un coup.
   * `nextOffset` et `complete` disent au serveur où reprendre.
   */
  async function collectDaily(date, { offset = 0, limit = 0 } = {}) {
    if (!enabled) throw new Error('Flashscore désactivé (FLASHSCORE_ENABLED=0).');
    const startCalls = calls;
    const dayIndex = dayOffset(date, now());
    const report = {
      source: 'flashscore',
      date,
      calls: 0,
      matches: 0,
      total: 0,
      offset: 0,
      nextOffset: 0,
      complete: true,
      events: 0,
      withOdds: 0,
      skipped: 0,
      noOdds: 0,
      warningsOmitted: 0,
      fixtureData: [],
      resultData: [],
      oddsData: [],
      warnings: [],
      blocked: false,
    };

    const feed = await httpText(`${feedHost}/f_1_${dayIndex}_3_en_1`, () => ({ 'x-fsign': fsign }), 'feed', { allowFsignRefresh: true });
    const matches = parseFeed(feed);
    report.matches = matches.length;

    // Aucun filtre de compétition ni plafond : tous les matchs à venir ou
    // terminés sont tentés, puis seuls ceux qui couvrent au moins trois
    // des huit marchés Lab sont conservés. Tri par coup d'envoi pour un
    // curseur stable entre deux passages.
    const sorted = matches
      .filter((match) => match.status === '1' || match.status === '3')
      .sort((a, b) => (a.startTimestamp || 0) - (b.startTimestamp || 0));
    report.total = sorted.length;
    const start = Math.max(0, Math.min(Math.trunc(Number(offset) || 0), report.total));
    const span = Math.trunc(Number(limit) || 0);
    const end = span > 0 ? Math.min(report.total, start + span) : report.total;
    report.offset = start;
    report.nextOffset = end;
    report.complete = end >= report.total;

    if (!sorted.length) {
      report.warnings.push(matches.length ? 'aucun match à venir ou terminé' : 'feed vide pour cette date');
      report.calls = calls - startCalls;
      return report;
    }
    // Ordre de passage mélangé : deux lots ne suivent jamais le même ordre, et
    // des matchs voisins du feed ne sont pas toujours appelés à la suite.
    const selected = shuffled(sorted.slice(start, end), random);

    const warn = (message) => {
      if (report.warnings.length < MAX_WARNINGS) report.warnings.push(message);
      else report.warningsOmitted += 1;
    };

    for (const match of selected) {
      const fixture = {
        id: match.id,
        date: match.startTimestamp ? new Date(match.startTimestamp * 1000).toISOString() : null,
        league: match.league,
        home: match.home,
        away: match.away,
        status: match.status,
        homeScore: match.status === '3' ? match.homeScore : null,
        awayScore: match.status === '3' ? match.awayScore : null,
        homeHt: null,
        awayHt: null,
        scoreVerified: null,
      };
      report.events += 1;

      let payload;
      try {
        payload = JSON.parse(await httpText(() => oddsEndpoint(match.id), {}, 'cotes', { allowHashRefresh: true }));
      } catch (error) {
        if (error.status === 401 || error.status === 403) throw error;
        report.noOdds += 1;
        warn(`${match.id} : ${error.message}`);
        report.fixtureData.push(fixture);
        report.resultData.push(fixture);
        if (isBlocked()) break;
        continue;
      }

      const normalized = normalizeOddsPayload(payload);
      if (!hasLabMarkets(normalized.markets)) {
        report.skipped += 1;
        if (report.skipped <= 5) {
          warn(
            `${match.id} : marchés Lab insuffisants (${countLabMarkets(normalized.markets)}/${LAB_REQUIRED_MARKETS.length}, minimum ${LAB_MIN_MARKETS})`
          );
        }
        report.fixtureData.push(fixture);
        report.resultData.push(fixture);
        continue;
      }

      // Le score mi-temps exige un appel dédié : uniquement sur match terminé
      // et si la cote mi-temps existe, pour ne pas doubler les appels inutilement.
      if (match.status === '3' && fetchHalfTime && normalized.markets['half-time']) {
        try {
          const periods = parsePeriodScores(
            await httpText(`${feedHost}/df_sui_1_${match.id}`, () => ({ 'x-fsign': fsign }), 'mi-temps', { allowFsignRefresh: true })
          );
          if (periods) {
            fixture.homeHt = periods.home;
            fixture.awayHt = periods.away;
            if (periods.final) {
              fixture.scoreVerified =
                periods.final.home === fixture.homeScore && periods.final.away === fixture.awayScore;
              if (!fixture.scoreVerified) warn(`${match.id} : score feed et somme des périodes divergents`);
            }
          } else {
            warn(`${match.id} : score mi-temps introuvable`);
          }
        } catch (error) {
          if (error.status === 401 || error.status === 403) throw error;
          warn(`${match.id} : mi-temps ${error.message}`);
        }
      }

      report.fixtureData.push(fixture);
      report.resultData.push(fixture);
      report.oddsData.push({
        fixtureId: match.id,
        league: match.league,
        updatedAt: new Date(now()).toISOString(),
        markets: normalized.markets,
        bookmakers: normalized.bookmakers,
      });
      report.withOdds += 1;
    }

    report.blocked = isBlocked();
    report.calls = calls - startCalls;
    return report;
  }

  /**
   * Résultats seuls : un appel de feed, sans cote. Sert à compléter les scores
   * des observations déjà stockées, y compris quand les marchés sont fermés ou
   * incomplets et que `collectDaily` ne peut plus reconstruire l'observation.
   */
  async function collectResults(date) {
    if (!enabled) throw new Error('Flashscore désactivé (FLASHSCORE_ENABLED=0).');
    const startCalls = calls;
    const dayIndex = dayOffset(date, now());
    const feed = await httpText(`${feedHost}/f_1_${dayIndex}_3_en_1`, () => ({ 'x-fsign': fsign }), 'feed', { allowFsignRefresh: true });
    const matches = parseFeed(feed);
    const resultData = matches
      .filter((match) => match.status === '3' && Number.isFinite(match.homeScore) && Number.isFinite(match.awayScore))
      .map((match) => ({
        id: match.id,
        date: match.startTimestamp ? new Date(match.startTimestamp * 1000).toISOString() : null,
        league: match.league,
        home: match.home,
        away: match.away,
        status: match.status,
        homeScore: match.homeScore,
        awayScore: match.awayScore,
        homeHt: null,
        awayHt: null,
        scoreVerified: null,
      }));
    return {
      source: 'flashscore',
      date,
      calls: calls - startCalls,
      matches: matches.length,
      resultData,
      blocked: isBlocked(),
    };
  }

  return {
    enabled,
    geo,
    subdivision,
    delayMs,
    status,
    blocked: isBlocked,
    collectDaily,
    collectResults,
  };
}
