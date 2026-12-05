/**
 * Parseur des pages d'archives OddsPortal (HTML Next.js rendu côté serveur).
 * Aucun appel réseau : l'entrée est le HTML d'une page /results/.
 *
 * Les données sont sérialisées deux fois : la page contient un flux Next où
 * les guillemets sont échappés (`\"`). On repère `"rows":[` puis on lit le
 * tableau JSON équilibré après déséchappement.
 */

/** trouve la fin d'une valeur JSON (objet ou tableau) en respectant les chaînes */
function jsonValueEnd(text, start) {
  const opening = text[start];
  const closing = opening === '[' ? ']' : opening === '{' ? '}' : null;
  if (!closing) throw new Error(`Valeur JSON inattendue: ${opening}`);
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === opening) depth += 1;
    else if (ch === closing) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  throw new Error('JSON non terminé');
}

function extractEscapedObject(html, key) {
  const escapedKey = `\\"${key}\\":`;
  const index = html.indexOf(escapedKey);
  if (index < 0) return null;
  const valueStart = index + escapedKey.length;
  const tail = html.slice(valueStart).replace(/\\"/g, '"');
  const end = jsonValueEnd(tail, 0);
  return JSON.parse(tail.slice(0, end));
}

/** Lit les matchs et la pagination d'une page d'archives. */
export function parseArchiveHtml(html = '') {
  const text = String(html);
  const rows = extractEscapedObject(text, 'rows');
  const pagination = extractEscapedObject(text, 'pagination');
  if (!Array.isArray(rows)) throw new Error('Aucun tableau "rows" trouvé dans la page');
  return { rows, pagination };
}

const toInt = (value) => {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) ? n : null;
};

function scoresFromRow(row) {
  const full = String(row.result || '').match(/(\d+)\s*:\s*(\d+)/);
  const ht = String(row.partialresult || '')
    .split(',')[0]
    .match(/(\d+)\s*:\s*(\d+)/);
  return {
    homeScore: full ? toInt(full[1]) : null,
    awayScore: full ? toInt(full[2]) : null,
    homeHt: ht ? toInt(ht[1]) : null,
    awayHt: ht ? toInt(ht[2]) : null,
  };
}

/**
 * Issues 1X2 d'une ligne d'archive. Ordre observé : 1, X, 2. On le valide avec
 * `outcomeResultId` (1 = issue réalisée) et le score final : si le favori
 * affiché ne correspond pas au résultat, l'entrée est marquée `mappingOk:false`
 * plutôt que de substituer une cote inventée.
 */
export function map1x2Outcome(row) {
  const list = Array.isArray(row.odds) ? row.odds.filter((o) => o?.bettingTypeId === 1 && o?.scopeId === 2) : [];
  if (list.length !== 3) return { labels: new Map(), mappingOk: false, reasons: ['passage 1X2 invalide'] };
  const labels = new Map(list.map((o, index) => [String(o.outcomeId), ['1', 'X', '2'][index]]));
  const scores = scoresFromRow(row);
  const winnerIndex = list.findIndex((o) => o.outcomeResultId === 1);
  const expected = scores.homeScore === null || scores.awayScore === null
    ? null
    : scores.homeScore > scores.awayScore
      ? 0
      : scores.homeScore < scores.awayScore
        ? 2
        : 1;
  const reasons = [];
  if (winnerIndex < 0 && expected !== null) reasons.push('issue gagnante absente');
  if (expected !== null && winnerIndex !== expected) reasons.push(`gagnant ${winnerIndex} != score ${expected}`);
  return { labels, mappingOk: reasons.length === 0, reasons };
}

/** Convertit une ligne d'archive en observation intermédiaire normalisée. */
export function normalizeArchiveRow(row) {
  const scores = scoresFromRow(row);
  const mapper = map1x2Outcome(row);
  const hd = (row.odds || []).filter((o) => o?.bettingTypeId === 1 && o?.scopeId === 2);
  // `positionsWithProviders` est partagé entre les trois issues : la clé '0'
  // porte la cote domicile, '1' le nul et '2' l'extérieur (tableau ou dict).
  const positions = hd[0]?.positionsWithProviders || {};
  const oddsAt = (position) => {
    const out = {};
    for (const [bookmakerId, payload] of Object.entries(positions[String(position)] || {})) {
      const raw = payload?.odds;
      const value = Array.isArray(raw) ? raw[0] : Object.values(raw || {})[0];
      if (Number.isFinite(value)) out[`book-${bookmakerId}`] = value;
    }
    return out;
  };
  const sides = hd.map((o, index) => {
    const label = mapper.labels.get(String(o.outcomeId)) || ['1', 'X', '2'][index] || null;
    const oddsByBookmaker = oddsAt(index);
    const values = Object.values(oddsByBookmaker).filter(Number.isFinite);
    return {
      label,
      odds: values,
      consensusOdds: Number.isFinite(o.avgOdds) ? o.avgOdds : null,
      closingBestOdds: Number.isFinite(o.maxOdds) ? o.maxOdds : null,
      oddsByBookmaker,
      outcomeId: String(o.outcomeId),
      realized: o.outcomeResultId === 1,
    };
  });
  const timestamp = Number(row['date-start-timestamp'] || row['date-start-base']);
  const date = Number.isFinite(timestamp) && timestamp > 0 ? new Date(timestamp * 1000).toISOString().slice(0, 10) : null;
  return {
    fixtureId: String(row.encodeEventId || row.id || ''),
    date,
    league: row['tournament-name'] || null,
    country: row['country-name'] || null,
    home: row['home-name'] || null,
    away: row['away-name'] || null,
    status: row['event-stage-name'] || null,
    url: row.url || null,
    ...scores,
    markets: { '1x2': sides },
    mapping: { mappingOk: mapper.mappingOk, reasons: mapper.reasons },
  };
}

/** Normalise toutes les lignes d'une page. */
export function normalizeArchivePage(html) {
  const { rows, pagination } = parseArchiveHtml(html);
  return { fixtures: rows.map(normalizeArchiveRow), pagination };
}
