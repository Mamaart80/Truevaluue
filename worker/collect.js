// Collecte Worker : même logique que le serveur (buildLabObservation,
// fusion des snapshots, règlement des résultats), découpée en micro-lots
// par invocation cron (limites Worker gratuit : subrequests et CPU).

import {
  balancedFlag,
  classifyConfiguration,
  favoriteOf,
  goalsProfile,
  normalizeOdds,
  rankSides,
} from '../src/observatoire.js';

export const LAB_MARKETS = ['1x2', 'btts', 'half-time', 'over-under-1-5', 'over-under-2-5', 'over-under-3-5'];
const LAB_INTENSITY_THRESHOLDS = [4, 12, 24, 40];
const MAX_SNAPSHOTS_PER_SIDE = 50;

export function buildLabObservation(odds, fixturesById, resultsById, options, source = 'flashscore') {
  const fixture = fixturesById.get(odds.fixtureId) || {};
  const result = resultsById.get(odds.fixtureId) || {};
  const markets = {};
  for (const [key, sides] of Object.entries(odds.markets || {})) {
    const normalized = normalizeOdds(sides.map((s) => s.consensusOdds ?? s.odds?.[0]), options);
    markets[key] = sides.map((s, i) => {
      const savedOdds = Number.isFinite(s.consensusOdds)
        ? s.consensusOdds
        : Number.isFinite(s.odds?.[0])
          ? s.odds[0]
          : null;
      return {
        label: s.label,
        odds: s.odds,
        consensusOdds: savedOdds,
        openingOdds: Number.isFinite(s.openingOdds) ? s.openingOdds : null,
        recordedOdds: savedOdds,
        probPct: normalized.values[i] ?? null,
        rawPct: normalized.rawValues[i] ?? null,
        bookmaker: s.bookmaker || null,
        oddsByBookmaker: s.oddsByBookmaker || {},
      };
    });
  }
  const blockFor = (key) => {
    const sides = markets[key] || [];
    const fav = favoriteOf(sides);
    return fav ? { ...fav, balanced: balancedFlag(sides, options.balancedThresholdPp) } : null;
  };
  const lines = [1.5, 2.5, 3.5].map((line) => {
    const sides = markets[`over-under-${String(line).replace('.', '-')}`] || [];
    const fav = favoriteOf(sides);
    return { line, issue: fav?.label ?? null, probPct: fav?.probPct ?? null };
  });
  const goals = goalsProfile(lines, options);
  const signature = classifyConfiguration(
    { ft: blockFor('1x2'), btts: blockFor('btts'), ht: blockFor('half-time'), goals },
    options
  );
  const ranked = rankSides(markets['1x2'] || []);
  const margin = ranked.length >= 2 ? Math.round((ranked[0].probPct - ranked[1].probPct) * 10) / 10 : null;
  let intensity = null;
  if (Number.isFinite(margin)) {
    const [a, b, c, d] = LAB_INTENSITY_THRESHOLDS;
    intensity = margin < a ? 'equilibre' : margin < b ? 'faible' : margin < c ? 'moderee' : margin < d ? 'forte' : 'extreme';
  }
  const concordance = { convergences: 0, neutrals: 0, contradictions: 0, unavailable: 0 };
  for (const sides of Object.values(markets)) {
    const byBook = new Map();
    for (const s of sides) {
      for (const [name, odds] of Object.entries(s.oddsByBookmaker || {})) {
        if (!name || !Number.isFinite(odds) || odds <= 1) continue;
        const current = byBook.get(name);
        if (!current || odds < current.odds) byBook.set(name, { label: s.label, odds });
      }
    }
    if (byBook.size === 0) { concordance.unavailable += 1; continue; }
    const labels = new Set([...byBook.values()].map((v) => v.label));
    if (labels.size === 1) concordance.convergences += 1;
    else if (labels.size === 2) concordance.neutrals += 1;
    else concordance.contradictions += 1;
  }
  const capturedAt = odds.updatedAt || new Date().toISOString();
  const snapshots = [];
  for (const key of LAB_MARKETS) {
    const sides = markets[key] || [];
    if (!sides.length) continue;
    const opening = normalizeOdds(sides.map((s) => s.openingOdds), options);
    const hasOpening = opening.complete && sides.some((s) => Number.isFinite(s.openingOdds) && s.openingOdds !== s.consensusOdds);
    for (const [i, s] of sides.entries()) {
      if (!Number.isFinite(s.probPct)) continue;
      if (hasOpening && Number.isFinite(opening.values[i])) {
        snapshots.push({ at: capturedAt, phase: 'opening', market: key, side: s.label, probPct: opening.values[i] });
      }
      snapshots.push({ at: capturedAt, phase: 'close', market: key, side: s.label, probPct: s.probPct });
    }
  }
  return {
    fixtureId: odds.fixtureId,
    date: fixture.date || result.date || null,
    league: fixture.league || odds.league || '?',
    home: fixture.home || null,
    away: fixture.away || null,
    results: {
      homeScore: result.homeScore ?? null,
      awayScore: result.awayScore ?? null,
      homeHt: result.homeHt ?? null,
      awayHt: result.awayHt ?? null,
      resultVerified: result.scoreVerified ?? null,
    },
    markets,
    signature,
    intensity,
    concordance,
    snapshots,
    source,
    capturedAt: new Date().toISOString(),
  };
}

export function applyLabResultData(observations, resultData = [], date = null) {
  const byId = new Map(resultData.map((f) => [String(f.id), f]));
  let updated = 0;
  const next = observations.map((obs) => {
    if (date && String(obs.date || '').slice(0, 10) !== date) return obs;
    const result = byId.get(String(obs.fixtureId));
    if (!result) return obs;
    const homeScore = Number.isFinite(result.homeScore) ? result.homeScore : obs.results?.homeScore ?? null;
    const awayScore = Number.isFinite(result.awayScore) ? result.awayScore : obs.results?.awayScore ?? null;
    const homeHt = Number.isFinite(result.homeHt) ? result.homeHt : obs.results?.homeHt ?? null;
    const awayHt = Number.isFinite(result.awayHt) ? result.awayHt : obs.results?.awayHt ?? null;
    const scoreVerified = typeof result.scoreVerified === 'boolean' ? result.scoreVerified : obs.results?.resultVerified ?? null;
    const previous = obs.results || {};
    if (
      previous.homeScore === homeScore &&
      previous.awayScore === awayScore &&
      previous.homeHt === homeHt &&
      previous.awayHt === awayHt &&
      previous.resultVerified === scoreVerified
    ) {
      return obs;
    }
    updated += 1;
    return { ...obs, results: { homeScore, awayScore, homeHt, awayHt, resultVerified: scoreVerified } };
  });
  return { observations: updated ? next : observations, updated };
}

function capSnapshots(snapshots) {
  const byKey = new Map();
  for (const s of snapshots || []) {
    const k = `${s.market}|${s.side}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(s);
  }
  const out = [];
  for (const list of byKey.values()) {
    list.sort((a, b) => (a.phase === 'opening' ? 0 : 1) - (b.phase === 'opening' ? 0 : 1) || String(a.at).localeCompare(String(b.at)));
    const openings = list.filter((s) => s.phase === 'opening').slice(0, 1);
    const others = list.filter((s) => s.phase !== 'opening');
    out.push(...openings, ...others.slice(-(MAX_SNAPSHOTS_PER_SIDE - openings.length)));
  }
  out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return out;
}

export function persistLab(store, labStore, metaUpdates, { observationsChanged = true, retentionDays = 365 } = {}) {
  let retained = labStore.observations || [];
  if (Number.isFinite(retentionDays) && retentionDays > 0) {
    const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString().slice(0, 10);
    retained = retained.filter((o) => {
      const day = String(o?.date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day >= cutoff) return true;
      return !Number.isFinite(o?.results?.homeScore) || !Number.isFinite(o?.results?.awayScore);
    });
  }
  const meta = { ...(labStore.meta || {}), ...metaUpdates };
  delete meta.quota;
  if (observationsChanged) store.setJson('lab-observations.json', retained);
  store.setJson('lab-meta.json', meta);
  labStore.observations = retained;
  labStore.meta = meta;
  return { retained, meta };
}

function collectedDaysSet(meta) {
  const raw = meta?.collectedDays;
  const days = new Set((Array.isArray(raw) ? raw : []).map((d) => String(d).slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)));
  if (!Array.isArray(raw)) {
    const last = String(meta?.lastCollect || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(last)) days.add(last);
  }
  return days;
}

function progressOf(meta) {
  const raw = meta?.labProgress;
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

async function collectOneDate({ client, store, labStore, date, offset, limit, labOptions, retentionDays = 365 }) {
  const report = await client.collectDaily(date, { offset, limit });
  const fixturesById = new Map(report.fixtureData.map((f) => [f.id, f]));
  const resultsById = new Map(report.resultData.map((f) => [f.id, f]));
  const built = report.oddsData.map((o) => buildLabObservation(o, fixturesById, resultsById, labOptions, 'flashscore'));
  const verification = { verified: 0, conflicts: 0, unchecked: 0 };
  const merged = [...(labStore.observations || [])];
  const mergedIndex = new Map(merged.map((obs, i) => [`${obs.fixtureId}|${obs.date}`, i]));
  for (const obs of built) {
    const key = `${obs.fixtureId}|${obs.date}`;
    const idx = mergedIndex.get(key);
    if (idx !== undefined) {
      const snapshotKey = (s) => `${s.at}|${s.phase || 'close'}|${s.market}|${s.side}`;
      const seen = new Set((merged[idx].snapshots || []).map(snapshotKey));
      obs.snapshots = capSnapshots([...(merged[idx].snapshots || []), ...obs.snapshots.filter((s) => !seen.has(snapshotKey(s)))]);
      for (const [market, sides] of Object.entries(obs.markets || {})) {
        for (const side of sides) {
          const previous = (merged[idx].markets?.[market] || []).find((s) => s.label === side.label);
          if (previous && Number.isFinite(previous.recordedOdds)) side.recordedOdds = previous.recordedOdds;
        }
      }
      obs.firstCapturedAt = merged[idx].firstCapturedAt || merged[idx].capturedAt || obs.capturedAt;
      merged[idx] = obs;
    } else {
      obs.firstCapturedAt = obs.capturedAt;
      mergedIndex.set(key, merged.length);
      merged.push(obs);
    }
  }
  const withResults = applyLabResultData(merged, report.resultData, date);
  const today = new Date().toISOString().slice(0, 10);
  const complete = report.complete !== false;
  const total = Number.isFinite(Number(report.total)) ? Number(report.total) : null;
  const nextOffset = Number.isFinite(Number(report.nextOffset)) ? Math.trunc(Number(report.nextOffset)) : 0;
  const startOffset = Number.isFinite(Number(report.offset)) ? Math.trunc(Number(report.offset)) : 0;
  const events = Number(report.events) || 0;
  const noOdds = Number(report.noOdds) || 0;
  const cotesIndisponibles = events > 0 && noOdds >= events;
  const progress = { ...progressOf(labStore.meta) };
  if (complete && !cotesIndisponibles) delete progress[date];
  else progress[date] = { offset: cotesIndisponibles ? startOffset : nextOffset, total, updatedAt: new Date().toISOString() };
  const collectedDays = [...collectedDaysSet(labStore.meta)].filter((d) => !(d === date && (report.blocked || cotesIndisponibles)));
  const markedCollected = !report.blocked && complete && !cotesIndisponibles && date < today && !collectedDays.includes(date);
  if (markedCollected) { collectedDays.push(date); collectedDays.sort(); }
  labStore.observations = withResults.observations;
  persistLab(store, labStore, {
    version: labOptions?.version || labStore.meta?.version,
    lastCollect: report.blocked || cotesIndisponibles ? labStore.meta?.lastCollect || null : collectedDays.at(-1) || labStore.meta?.lastCollect || null,
    collectedDays,
    labProgress: progress,
    collectedFrom: 'flashscore',
    collectedAt: new Date().toISOString(),
    calls: report.calls,
    blocked: report.blocked,
    resultVerification: verification,
    workerTick: (Number(labStore.meta?.workerTick) || 0) + 1,
  }, { observationsChanged: built.length > 0 || withResults.updated > 0, retentionDays });
  return {
    date,
    evenements: report.events,
    observations: built.length,
    ignores: report.skipped,
    cotes_echouees: noOdds,
    resultVerification: verification,
    total: withResults.observations.length,
    appels: report.calls,
    matchs: report.total ?? null,
    suite: report.complete === false ? report.nextOffset : null,
    termine: report.complete !== false,
    warnings: report.warnings,
    blocked: report.blocked,
    resultsUpdated: withResults.updated,
  };
}

// Un passage cron = un micro-lot : soit un lot de cotes (date la plus
// ancienne manquante, sinon aujourd'hui), soit — un tick sur cinq — le
// rafraîchissement des scores d'une date. Budget visé (tier gratuit) :
// ~15 subrequests externes, aucun calcul global dans l'invocation.
export async function runCollectTick({ client, store, labStore, labOptions, batchSize = 6, windowDays = 3, retentionDays = 365, forcedDate = null }) {
  const meta = labStore.meta || {};
  const tick = (Number(meta.workerTick) || 0) + 1;
  const nowMs = Date.now();
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const window = Math.max(0, Math.min(30, Number.isFinite(Number(windowDays)) ? Math.trunc(Number(windowDays)) : 3));

  if (!forcedDate && tick % 5 === 0 && typeof client.collectResults === 'function') {
    const days = new Set();
    for (let i = 0; i <= window; i++) days.add(new Date(nowMs - i * 86_400_000).toISOString().slice(0, 10));
    const missing = [...new Set((labStore.observations || [])
      .filter((o) => !Number.isFinite(o.results?.homeScore) || !Number.isFinite(o.results?.awayScore))
      .map((o) => String(o.date || '').slice(0, 10))
      .filter((d) => days.has(d)))].sort();
    const date = missing.sort()[0] || today;
    try {
      const report = await client.collectResults(date);
      const applied = applyLabResultData(labStore.observations || [], report.resultData, date);
      labStore.observations = applied.observations;
      persistLab(store, labStore, {
        workerTick: tick,
        resultUpdatedAt: new Date().toISOString(),
        resultCalls: report.calls,
      }, { observationsChanged: applied.updated > 0, retentionDays });
      return { kind: 'results', date, updated: applied.updated, calls: report.calls };
    } catch (err) {
      persistLab(store, labStore, { workerTick: tick }, { observationsChanged: false, retentionDays });
      return { kind: 'results', date, error: err?.message || String(err) };
    }
  }

  const collected = collectedDaysSet(meta);
  const missing = [];
  for (let i = window; i >= 1; i--) {
    const d = new Date(nowMs - i * 86_400_000).toISOString().slice(0, 10);
    if (d !== today && !collected.has(d)) missing.push(d);
  }
  const date = forcedDate || missing[0] || today;
  const entry = progressOf(meta)[date];
  const offset = Number.isFinite(Number(entry?.offset)) && Number(entry.offset) > 0 ? Math.trunc(Number(entry.offset)) : 0;
  if (typeof client.blocked === 'function' && client.blocked()) {
    persistLab(store, labStore, { workerTick: tick }, { observationsChanged: false, retentionDays });
    return { kind: 'odds', date, blocked: true, observations: 0 };
  }
  const summary = await collectOneDate({ client, store, labStore, date, offset, limit: batchSize, labOptions, retentionDays });
  return { kind: 'odds', ...summary };
}
