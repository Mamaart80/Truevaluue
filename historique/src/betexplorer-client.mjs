/* global fetch, AbortSignal */
/**
 * Client BetExplorer — module autonome.
 *
 * BetExplorer et OddsPortal partagent les mêmes identifiants d'événement et les
 * mêmes cotes. Les pages BestExplorer sont du HTML simple et les tableaux de
 * cotes arrivent via `/match-odds/{eventId}/{sportId}/{betType}/odds/` en JSON
 * non chiffré. Tout est séquentiel, espacé et reprenable.
 */
import { setTimeout as sleep } from 'node:timers/promises';

export const DEFAULT_HEADERS = Object.freeze({
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-GB,en;q=0.9',
  'x-requested-with': 'XMLHttpRequest',
});

const BASE = 'https://www.betexplorer.com';

/** Client séquentiel avec délai irrégulier et back-off sur 429/5xx. */
export class BetExplorerClient {
  constructor({ delayMs = 1500, jitter = 0.4, retries = 2, fetchFn = fetch } = {}) {
    this.delayMs = delayMs;
    this.jitter = jitter;
    this.retries = retries;
    this.fetchFn = fetchFn;
    this.calls = 0;
    this.lastStatus = null;
  }

  async #wait() {
    const factor = 1 - this.jitter + Math.random() * this.jitter * 2;
    await sleep(Math.max(150, Math.round(this.delayMs * factor)));
  }

  async get(path, { raw = false, referer = null } = {}) {
    const url = path.startsWith('http') ? path : `${BASE}${path}`;
    let attempt = 0;
    while (true) {
      await this.#wait();
      const response = await this.fetchFn(url, {
        headers: {
          ...DEFAULT_HEADERS,
          ...(referer ? { Referer: referer } : {}),
        },
        signal: AbortSignal.timeout(30_000),
      });
      this.calls += 1;
      this.lastStatus = response.status;
      if (response.ok) {
        const text = await response.text();
        return raw ? text : JSON.parse(text);
      }
      const retryAfter = Number(response.headers.get?.('retry-after'));
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * 2 ** attempt;
      if ((response.status === 429 || response.status >= 500) && attempt < this.retries) {
        attempt += 1;
        await sleep(waitMs);
        continue;
      }
      const error = new Error(`BetExplorer HTTP ${response.status} — ${url}`);
      error.status = response.status;
      throw error;
    }
  }

  resultsPage(seasonUrl) {
    return this.get(seasonUrl, { raw: true });
  }

  oddsHtml(eventId, sportId, betType) {
    return this
      .get(`/match-odds/${encodeURIComponent(eventId)}/${sportId}/${betType}/odds/?lang=en`)
      .then((payload) => payload?.odds || '');
  }

  /** Historique d'une cote : ouverture et date de première cote. */
  archiveOdds({ outcomeId, bookmakerId, bt, sc, hcp }) {
    const path = `/archive-odds/${encodeURIComponent(outcomeId)}/${encodeURIComponent(bookmakerId)}/${bt}/${sc}/${encodeURIComponent(hcp)}/`;
    return this.get(path);
  }
}

const dec = (value) => {
  const n = Number.parseFloat(String(value ?? ''));
  return Number.isFinite(n) && n > 1 ? n : null;
};

/** Parse le tableau des résultats d'une saison (toutes les lignes sont servies d'un coup). */
export function parseResultsPage(html = '') {
  const text = String(html);
  const rows = [...text.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)]
    .map((match) => match[1])
    .filter((row) => row.includes('class="in-match"'));
  return rows.map((row) => {
    const link = row.match(/href="\/football\/([^"]+)\/([A-Za-z0-9]{8})\/"/);
    const teams = row.match(/<span>(?:<strong>)?([^<]+)(?:<\/strong>)?<\/span>\s*-\s*<span>(?:<strong>)?([^<]+)(?:<\/strong>)?<\/span>/);
    const score = row.match(/<td class="h-text-center"><a[^>]*>(\d+):(\d+)<\/a>/);
    const date = row.match(/<td class="h-text-right h-text-no-wrap">([\d.]+)<\/td>/);
    const cells = row.split(/<td class="table-main__odds/).slice(1);
    const sides = cells
      .map((cell) => ({
        outcomeId: cell.match(/data-oid="([^"]+)"/)?.[1] || null,
        odds: dec(cell.match(/data-odd="([\d.]+)"/)?.[1]),
      }))
      .filter((side) => side.odds !== null);
    const [dd, mm, yyyy] = (date?.[1] || '').split('.');
    const isoDate =
      dd && mm && yyyy && yyyy.length === 4 ? `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}` : null;
    const path = link?.[1] || '';
    const parts = path.split('/');
    return {
      fixtureId: link?.[2] || null,
      date: isoDate,
      country: parts[0] || null,
      league: parts.slice(1, -1).join('/') || null,
      home: teams?.[1]?.trim() || null,
      away: teams?.[2]?.trim() || null,
      homeScore: score ? Number(score[1]) : null,
      awayScore: score ? Number(score[2]) : null,
      url: link ? `/football/${path}/${link[2]}/` : null,
      markets: {
        '1x2': sides.map((side, index) => ({ ...side, label: ['1', 'X', '2'][index] || null })),
      },
    };
  });
}

/**
 * Parse un tableau de cotes renvoyé par /match-odds/. Chaque cellule porte
 * `data-odd`, `data-oid`, `data-pos`, `data-bt`, `data-sc`, `data-hcp` et
 * `data-bookmaker-id`, ce qui suffit à reconstruire les issues par bookmaker.
 */
export function parseOddsHtml(html = '') {
  const sides = [];
  const bookmakers = new Set();
  for (const match of String(html).matchAll(/<td\b([^>]*data-odd=[^>]*)>/g)) {
    const attrs = match[1];
    const value = dec(attrs.match(/data-odd="([\d.]+)"/)?.[1]);
    if (value === null) continue;
    const get = (name) => attrs.match(new RegExp(`data-${name}="([^"]*)"`))?.[1] ?? null;
    const bookmakerId = get('bookmaker-id') || get('bid');
    if (bookmakerId) bookmakers.add(bookmakerId);
    sides.push({
      outcomeId: get('oid'),
      position: get('pos'),
      odds: value,
      bookmakerId,
      bookmaker: get('bookie'),
      bt: get('bt'),
      sc: get('sc'),
      hcp: get('hcp'),
      created: get('created'),
    });
  }
  return { sides, bookmakers: [...bookmakers] };
}

/** Dernière cote historique = ouverture (l'API renvoie la chronologie). */
export function openingFromHistory(history = []) {
  if (!Array.isArray(history) || !history.length) return null;
  const first = [...history].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))[0];
  return dec(first?.odd);
}
