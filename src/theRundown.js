// Data Hub — TheRundown (plan gratuit : 20 000 points/jour, 3 bookmakers, délai 5 min).
// Source complémentaire pour le Laboratoire v2 : 1X2, résultat mi-temps et Over/Under.
// Le BTTS n'est pas exposé dans les marchés publiés : il reste « indisponible ».

const DEFAULT_URL = 'https://therundown.io';
const DEFAULT_SPORTS = [11, 12, 13, 14, 15, 16, 17]; // EPL, L1, BL, LL, SA, UCL, UEL
const DEFAULT_AFFILIATES = '3,19,23'; // Pinnacle, DraftKings, FanDuel/BetMGM selon le compte
const DEFAULT_MARKETS = '1,3,4'; // moneyline (1X2), total O/U, 1re mi-temps

function americanToDecimal(price) {
  const p = Number(price);
  // Les cotes américaines négatives sont valides (favori). Seul le sentinelle
  // 0 / 0.0001 signifie « hors-jeu ».
  if (!Number.isFinite(p) || p === 0 || p === 0.0001) return null;
  return p > 0 ? Math.round((1 + p / 100) * 10000) / 10000 : Math.round((1 + 100 / -p) * 10000) / 10000;
}

function parseQuota(headers) {
  const get = (name) => {
    const value = headers?.get?.(name);
    if (value === null || value === undefined) return null;
    const n = Number.parseInt(String(value), 10);
    return Number.isFinite(n) ? n : null;
  };
  return {
    remaining: get('x-datapoints-remaining'),
    used: get('x-datapoints-used'),
    limit: get('x-datapoints-limit'),
    period: headers?.get?.('x-datapoints-period') || null,
  };
}

function sameTeam(name, team) {
  const normalize = (v) =>
    String(v || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
  const a = normalize(name);
  const b = normalize(team);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function sideLabelForResult(participant, homeName, awayName) {
  const name = String(participant?.name || '');
  if (/draw|nul|^x$/i.test(name)) return 'X';
  if (sameTeam(name, homeName)) return '1';
  if (sameTeam(name, awayName)) return '2';
  return null;
}

/** Extrait les cotes d'un marché en sides { label, odds, bookmaker, oddsByBookmaker }. */
export function sidesFromMarket(event, marketId, labelFn, lineFilter = null) {
  const market = (event?.markets || []).find(
    (m) => m.market_id === marketId && (m.period_id === 0 || m.period_id === undefined)
  );
  if (!market) return [];
  const sides = [];
  for (const participant of market.participants || []) {
    const label = labelFn(participant, event);
    if (!label) continue;
    for (const line of participant.lines || []) {
      if (lineFilter && !lineFilter(line)) continue;
      for (const [affiliateId, price] of Object.entries(line.prices || {})) {
        if (price.is_main_line === false) continue;
        const decimal = americanToDecimal(price.price);
        if (decimal === null) continue;
        let side = sides.find((s) => s.label === label);
        if (!side) {
          side = { label, odds: [], bookmaker: String(affiliateId), oddsByBookmaker: {} };
          sides.push(side);
        }
        if (!side.odds.includes(decimal)) side.odds.push(decimal);
        side.oddsByBookmaker[String(affiliateId)] = decimal;
      }
    }
  }
  return sides;
}

export function normalizeRundownEvent(event = {}) {
  const teams = Array.isArray(event.teams) ? event.teams : [];
  const away = teams.find((t) => t.is_away) || teams[0] || {};
  const home = teams.find((t) => t.is_home) || teams[1] || {};
  const homeName = home.name || null;
  const awayName = away.name || null;
  const score = event.score || {};
  const final = score.event_status === 'STATUS_FINAL';
  const periodHome = Array.isArray(score.score_home_by_period) ? score.score_home_by_period[0] : null;
  const periodAway = Array.isArray(score.score_away_by_period) ? score.score_away_by_period[0] : null;

  const markets = {};
  const ft = sidesFromMarket(event, 1, (p) => sideLabelForResult(p, homeName, awayName));
  if (ft.length) markets['1x2'] = ft;
  const ht = sidesFromMarket(event, 4, (p) => sideLabelForResult(p, homeName, awayName));
  if (ht.length) markets['half-time'] = ht;
  // Les lignes O/U sont portées par `line.value`, pas par le nom du participant.
  for (const lineValue of [1.5, 2.5, 3.5]) {
    const sides = sidesFromMarket(
      event,
      3,
      (p) => (/^over/i.test(p?.name || '') ? 'Over' : /^under/i.test(p?.name || '') ? 'Under' : null),
      (line) => Number.parseFloat(String(line.value || '')) === lineValue
    );
    if (sides.length) markets[`over-under-${String(lineValue).replace('.', '-')}`] = sides;
  }

  return {
    id: event.event_id || null,
    date: event.event_date || null,
    league: event.schedule?.league_name || event.schedule?.event_name || null,
    home: homeName,
    away: awayName,
    status: score.event_status || null,
    homeScore: final && Number.isFinite(score.score_home) ? score.score_home : null,
    awayScore: final && Number.isFinite(score.score_away) ? score.score_away : null,
    homeHt: Number.isFinite(periodHome) ? periodHome : null,
    awayHt: Number.isFinite(periodAway) ? periodAway : null,
    markets,
  };
}

export function createTheRundownClient({
  cfg = {},
  fetchImpl = fetch,
  delayMs = 1200,
} = {}) {
  const key = cfg.theRundownKey || null;
  const base = String(cfg.theRundownUrl || DEFAULT_URL).replace(/\/+$/, '');
  const sports = Array.isArray(cfg.theRundownSports) && cfg.theRundownSports.length
    ? cfg.theRundownSports
    : DEFAULT_SPORTS;
  const affiliates = String(cfg.theRundownAffiliates || DEFAULT_AFFILIATES);
  const marketIds = String(cfg.theRundownMarkets || DEFAULT_MARKETS);
  const quota = { remaining: null, used: null, limit: null, period: null, calls: 0 };
  let lastCallAt = 0;

  async function request(endpoint, params = {}) {
    if (!key) throw new Error('THERUNDOWN_API_KEY manquante.');
    const wait = delayMs - (Date.now() - lastCallAt);
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    const url = new URL(`${base}${endpoint}`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
    const res = await fetchImpl(url.toString(), {
      headers: { 'X-TheRundown-Key': String(key), Accept: 'application/json' },
    });
    lastCallAt = Date.now();
    quota.calls += 1;
    const q = parseQuota(res.headers);
    if (q.remaining !== null) quota.remaining = q.remaining;
    if (q.used !== null) quota.used = q.used;
    if (q.limit !== null) quota.limit = q.limit;
    if (q.period) quota.period = q.period;
    if (!res.ok) throw new Error(`TheRundown ${endpoint}: HTTP ${res.status}`);
    return res.json();
  }

  return {
    enabled: Boolean(key),
    quota: () => ({ ...quota }),
    sports,
    request,

    events: (date, sportId) =>
      request(`/api/v2/sports/${Number(sportId)}/events/${date}`, {
        market_ids: marketIds,
        affiliate_ids: affiliates,
        main_line: 'true',
        hide_closed: 'true',
        hide_no_markets: 'true',
      }),

    async collectDaily(date) {
      if (!key) throw new Error('THERUNDOWN_API_KEY manquante.');
      const report = {
        source: 'therundown',
        date,
        calls: 0,
        events: 0,
        withOdds: 0,
        fixtureData: [],
        resultData: [],
        oddsData: [],
        warnings: [],
        quota: null,
      };
      for (const sportId of sports) {
        let json;
        try {
          json = await request(`/api/v2/sports/${Number(sportId)}/events/${date}`, {
            market_ids: marketIds,
            affiliate_ids: affiliates,
            main_line: 'true',
            hide_closed: 'true',
            hide_no_markets: 'true',
          });
        } catch (err) {
          report.warnings.push(`sport ${sportId}: ${err.message}`);
          continue;
        }
        for (const raw of Array.isArray(json?.events) ? json.events : []) {
          const normalized = normalizeRundownEvent(raw);
          if (!normalized.id) continue;
          report.events += 1;
          report.fixtureData.push(normalized);
          report.resultData.push(normalized);
          const markets = Object.fromEntries(
            Object.entries(normalized.markets).map(([key, sides]) => [key, sides])
          );
          if (Object.keys(markets).length === 0) continue;
          report.oddsData.push({
            fixtureId: normalized.id,
            league: normalized.league,
            updatedAt: raw.score?.updated_at || new Date().toISOString(),
            markets,
          });
          report.withOdds += 1;
        }
      }
      report.calls = quota.calls;
      report.quota = { ...quota };
      return report;
    },
  };
}
