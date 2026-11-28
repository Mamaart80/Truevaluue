// Data Hub — API-Football (plan gratuit 100 requêtes/jour).
// Une seule requête de cotes par jour et par snapshot, cache brut horodaté,
// budget journalier avec réserve, back-off sur 429, idempotence.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ProxyAgent } from 'undici';

const DEFAULT_URL = 'https://v3.football.api-sports.io';
const DEFAULT_DELAY_MS = 2500;
const ODDS_PAGE_SIZE = 10;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

function parseHeaderQuota(headers) {
  const get = (name) => {
    const value = headers?.get?.(name);
    if (value === null || value === undefined) return null;
    const n = Number.parseInt(String(value), 10);
    return Number.isFinite(n) ? n : null;
  };
  return {
    limit: get('x-ratelimit-requests-limit'),
    remaining: get('x-ratelimit-requests-remaining'),
    reset: get('x-ratelimit-requests-reset'),
    perMinuteLimit: get('x-ratelimit-limit'),
    perMinuteRemaining: get('x-ratelimit-remaining'),
  };
}

function marketKeyFromName(name) {
  const n = String(name || '').toLowerCase();
  // Les lignes « première mi-temps » ne doivent pas être prises pour le match entier,
  // sauf le résultat MT lui-même (« First Half Winner » / « Half Time Result »).
  if (n.includes('first half') || n.includes('1st half')) {
    return n.includes('winner') || n.includes('result') ? 'half-time' : null;
  }
  if (n.includes('1x2') || n.includes('match result') || n.includes('match winner')) return '1x2';
  if (n.includes('both team') || n.includes('btts')) return 'btts';
  if (n.includes('halftime') || n.includes('half time')) return 'half-time';
  const line = n.match(/(over|under)\s+([0-9]+[.,][0-9])/);
  if (line) {
    const key = String(line[2]).replace(',', '.').replace('.', '-');
    return `over-under-${key}`;
  }
  return null;
}

function sideLabel(market, rawName) {
  const name = String(rawName || '').trim();
  if (market === '1x2' || market === 'half-time') {
    if (/home|domicile|^1$/i.test(name)) return '1';
    if (/draw|nul|^x$/i.test(name)) return 'X';
    if (/away|extérieur|exterieur|^2$/i.test(name)) return '2';
  }
  if (market === 'btts') {
    if (/^yes$|oui/i.test(name)) return 'Oui';
    if (/^no$|non/i.test(name)) return 'Non';
  }
  if (market.startsWith('over-under-')) {
    return /^over/i.test(name) ? 'Over' : /^under/i.test(name) ? 'Under' : null;
  }
  return name || null;
}

export function createApiFootballClient({
  cfg = {},
  fetchImpl = fetch,
  dataDir = 'data',
  delayMs = DEFAULT_DELAY_MS,
} = {}) {
  const key = cfg.apiFootballKey || null;
  const base = String(cfg.apiFootballUrl || DEFAULT_URL).replace(/\/+$/, '');
  const host = cfg.apiFootballHost || 'v3.football.api-sports.io';
  const reserve = Math.max(0, Number(cfg.apiFootballReserve ?? 10));
  // IP de sortie dédiée : seules les requêtes API-Football passent par ce proxy.
  // L'URL peut contenir des identifiants : jamais journalisée.
  const proxyUrl = cfg.apiFootballProxyUrl || null;
  const dispatcher = proxyUrl ? new ProxyAgent(proxyUrl) : null;
  const cacheDir = path.resolve(process.cwd(), dataDir, 'api-football-cache');
  const headers = () => ({
    Accept: 'application/json',
    'x-apisports-key': String(key),
    'x-rapidapi-key': String(key),
    'x-rapidapi-host': host,
  });
  const quota = {
    limit: null,
    remaining: null,
    reset: null,
    perMinuteLimit: null,
    perMinuteRemaining: null,
    calls: 0,
    cached: 0,
  };
  let lastCallAt = 0;
  // Le plan gratuit annonce aussi une limite PAR MINUTE (souvent 10).
  // On la respecte strictement : 60 s / limite + marge, même si le réglage
  // local demandait un délai plus court.
  let effectiveDelay = delayMs;

  const cachePath = (endpoint, params) =>
    path.join(cacheDir, `${createHash('sha256').update(`${endpoint}|${JSON.stringify(params)}`).digest('hex')}.json`);

  const readCache = (file, ttlMs) => {
    try {
      if (!fs.existsSync(file)) return null;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Number.isFinite(parsed.fetchedAt)) return null;
      if (ttlMs > 0 && Date.now() - parsed.fetchedAt > ttlMs) return null;
      return parsed;
    } catch {
      return null;
    }
  };

  async function request(endpoint, params = {}, { force = false, cacheTtlMs = 0 } = {}) {
    if (!key) throw new Error('API_FOOTBALL_KEY manquante.');
    if (Number.isFinite(quota.remaining) && quota.remaining <= reserve) {
      throw new Error(`Quota API-Football proche de l’épuisement (${quota.remaining} restantes, réserve ${reserve}).`);
    }
    const file = cachePath(endpoint, params);
    if (!force) {
      const cached = readCache(file, cacheTtlMs);
      if (cached) {
        quota.cached += 1;
        return { payload: cached.payload, cached: true, quota: cached.quota || null };
      }
    }
    let attempt = 0;
    while (attempt < 3) {
      const wait = effectiveDelay - (Date.now() - lastCallAt);
      if (wait > 0) await sleep(wait);
      const url = new URL(`${base}/${String(endpoint).replace(/^\/+/, '')}`);
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
      }
      const res = await fetchImpl(url.toString(), {
        headers: headers(),
        ...(dispatcher ? { dispatcher } : {}),
      });
      lastCallAt = Date.now();
      quota.calls += 1;
      const hq = parseHeaderQuota(res.headers);
      if (hq.limit !== null) quota.limit = hq.limit;
      if (hq.remaining !== null) quota.remaining = hq.remaining;
      if (hq.reset !== null) quota.reset = hq.reset;
      if (hq.perMinuteLimit !== null) quota.perMinuteLimit = hq.perMinuteLimit;
      if (hq.perMinuteRemaining !== null) quota.perMinuteRemaining = hq.perMinuteRemaining;
      if (Number.isFinite(hq.perMinuteLimit) && hq.perMinuteLimit > 0) {
        effectiveDelay = Math.max(delayMs, Math.ceil(60_000 / hq.perMinuteLimit) + 500);
      }
      if (res.status === 429) {
        attempt += 1;
        const retryAfter = Number.parseInt(String(res.headers?.get?.('retry-after') || ''), 10);
        await sleep(Number.isFinite(retryAfter) ? retryAfter * 1000 : 2 ** attempt * 2000);
        continue;
      }
      if (!res.ok) throw new Error(`API-Football ${endpoint}: HTTP ${res.status}`);
      let json;
      try {
        json = await res.json();
      } catch {
        throw new Error(`API-Football ${endpoint}: réponse JSON invalide`);
      }
      if (Array.isArray(json?.errors) && json.errors.length) {
        throw new Error(`API-Football ${endpoint}: ${String(json.errors[0]).slice(0, 120)}`);
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ fetchedAt: Date.now(), payload: json, quota: hq }), 'utf8');
      return { payload: json, cached: false, quota: hq };
    }
    throw new Error(`API-Football ${endpoint}: trop de réessais après 429.`);
  }

  return {
    enabled: Boolean(key),
    proxyActive: Boolean(dispatcher),
    async verifyEgress() {
      const res = await fetchImpl('https://api.ipify.org?format=json', {
        headers: { Accept: 'application/json' },
        ...(dispatcher ? { dispatcher } : {}),
      });
      if (!res.ok) throw new Error(`Vérification IP de sortie: HTTP ${res.status}`);
      return res.json();
    },
    quota: () => ({ ...quota }),
    cacheDir,
    request,
    fixtures: (date, opts) => request('fixtures', { date }, opts),
    results: (date, opts) => request('fixtures', { date, status: 'FT' }, opts),
    odds: (date, page, opts) => request('odds', { date, page }, opts),

    // Snapshot quotidien : 1 fixtures + 1 résultats + N pages de cotes.
    async collectDaily(date, { priorityLeagues = [], maxOddsPages = 85, onProgress = null } = {}) {
      const report = {
        date,
        requests: 0,
        fixtures: 0,
        results: 0,
        oddsPages: 0,
        oddsFixtures: 0,
        warnings: [],
        quota: null,
        fixtureData: [],
        resultData: [],
        oddsData: [],
      };
      if (!key) throw new Error('API_FOOTBALL_KEY manquante.');
      const fixturesRes = await request('fixtures', { date }, { cacheTtlMs: 12 * 3600_000 });
      const resultsRes = await request('fixtures', { date, status: 'FT' }, { cacheTtlMs: 24 * 3600_000 });
      const fixtureRows = Array.isArray(fixturesRes.payload?.response) ? fixturesRes.payload.response : [];
      const resultRows = Array.isArray(resultsRes.payload?.response) ? resultsRes.payload.response : [];
      report.fixtureData = fixtureRows.map(normalizeFixture);
      report.resultData = resultRows.map(normalizeFixture);
      report.fixtures = fixtureRows.length;
      report.results = resultRows.length;
      const rank = (row) => {
        const name = String(row?.league?.name || '');
        const id = String(row?.league?.id || '');
        const idx = priorityLeagues.findIndex((p) => String(p) === id || String(p).toLowerCase() === name.toLowerCase());
        return idx < 0 ? priorityLeagues.length : idx;
      };
      const prioritized = fixtureRows.slice().sort((a, b) => rank(a) - rank(b));
      report.priorityOrder = prioritized.slice(0, Math.min(20, prioritized.length)).map((r) => r?.league?.name || null);
      for (let page = 1; page <= maxOddsPages; page += 1) {
        if (Number.isFinite(quota.remaining) && quota.remaining <= reserve) {
          report.warnings.push('Réserve atteinte : collecte des cotes arrêtée.');
          break;
        }
        let res;
        try {
          res = await request('odds', { date, page }, { cacheTtlMs: 24 * 3600_000 });
        } catch (err) {
          report.warnings.push(err.message);
          break;
        }
        const rows = Array.isArray(res.payload?.response) ? res.payload.response : [];
        if (rows.length === 0) break;
        report.oddsPages += 1;
        report.oddsFixtures += rows.length;
        for (const row of rows) report.oddsData.push(normalizeOddsRow(row));
        if (onProgress) onProgress({ page, rows: rows.length });
        if (rows.length < ODDS_PAGE_SIZE) break;
      }
      report.quota = { ...quota };
      return report;
    },
  };
}

export function normalizeFixture(row = {}) {
  const home = row?.teams?.home?.name ?? null;
  const away = row?.teams?.away?.name ?? null;
  const score = row?.score?.fulltime || {};
  const half = row?.score?.halftime || {};
  return {
    id: row?.fixture?.id ?? null,
    date: row?.fixture?.date ?? null,
    league: row?.league?.name ?? null,
    leagueId: row?.league?.id ?? null,
    country: row?.league?.country ?? null,
    season: row?.league?.season ?? null,
    home,
    away,
    status: row?.fixture?.status?.short ?? null,
    homeScore: Number.isFinite(score.home) ? score.home : null,
    awayScore: Number.isFinite(score.away) ? score.away : null,
    homeHt: Number.isFinite(half.home) ? half.home : null,
    awayHt: Number.isFinite(half.away) ? half.away : null,
  };
}

/** Convertit `bookmakers[].bets[].values[]` en marchés {clé: [{label, odds}]}. */
export function normalizeOddsRow(row = {}) {
  const markets = {};
  for (const bookmaker of Array.isArray(row?.bookmakers) ? row.bookmakers : []) {
    for (const bet of Array.isArray(bookmaker?.bets) ? bookmaker.bets : []) {
      const values = Array.isArray(bet?.values) ? bet.values : [];
      const name = String(bet?.name || '');
      const nameKey = marketKeyFromName(name);
      // « Goals Over/Under » porte la ligne dans le nom des issues, mais un
      // marché « First Half » ne doit jamais devenir un marché du match entier.
      const lowerName = name.toLowerCase();
      const genericOU =
        /over\s*\/?\s*under|goals over/i.test(name) &&
        !lowerName.includes('first half') &&
        !lowerName.includes('1st half') &&
        !lowerName.includes('second half');
      const derived = nameKey === null && genericOU ? marketKeyFromName(values[0]?.value ?? values[0]?.name) : null;
      const key = nameKey || derived;
      if (!key) continue;
      if (!markets[key]) markets[key] = [];
      for (const entry of values) {
        const label = sideLabel(key, entry?.value ?? entry?.name);
        const odd = Number(entry?.odd);
        if (!label || !Number.isFinite(odd) || odd <= 1) continue;
        const name = bookmaker.name || null;
        const existing = markets[key].find((s) => s.label === label);
        if (!existing) {
          markets[key].push({ label, odds: [odd], bookmaker: name, oddsByBookmaker: name ? { [name]: odd } : {} });
        } else {
          if (!existing.odds.includes(odd)) existing.odds.push(odd);
          if (name) existing.oddsByBookmaker[name] = odd;
        }
      }
    }
  }
  return {
    fixtureId: row?.fixture?.id ?? null,
    league: row?.league?.name ?? null,
    updatedAt: row?.update ?? null,
    markets,
  };
}
