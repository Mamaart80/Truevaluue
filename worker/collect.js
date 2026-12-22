// Collecte Worker : même logique que le serveur (buildLabObservation,
// fusion des snapshots, règlement des résultats), découpée en micro-lots
// par invocation cron (limites Worker gratuit : subrequests et CPU).

import {
  balancedFlag,
  classifyConfiguration,
  dedupeObservations,
  favoriteOf,
  goalsProfile,
  kickoffFromDate,
  matchPhase,
  normalizeOdds,
  rankSides,
} from '../src/observatoire.js';
import { dayKeyOf } from './store.js';
import { writeNormalizedObs, deleteNormalizedDay } from './d1-normalized.js';

// Double écriture normalisée D1 (phase 2a) : tolérante aux erreurs — un
// échec ici ne doit jamais casser la collecte ni le tick (le blob reste
// la source de vérité lue tant que les routes ne sont pas basculées).
async function dualWriteNormalized(normalizedDb, observations) {
  if (!normalizedDb || !observations?.length) return;
  try {
    await writeNormalizedObs(normalizedDb, observations);
  } catch (err) {
    console.error('[worker] double écriture D1 normalisée impossible:', err?.message || err);
  }
}

async function dualDeleteNormalizedDay(normalizedDb, dateDay) {
  if (!normalizedDb || !dateDay) return;
  try {
    await deleteNormalizedDay(normalizedDb, dateDay);
  } catch (err) {
    console.error('[worker] suppression D1 normalisée impossible:', err?.message || err);
  }
}

export const LAB_MARKETS = ['1x2', 'btts', 'half-time', 'over-under-1-5', 'over-under-2-5', 'over-under-3-5', 'half-full-time', 'correct-score'];
const LAB_INTENSITY_THRESHOLDS = [4, 12, 24, 40];
const MAX_SNAPSHOTS_PER_SIDE = 50;

export function labOutcomeFor(market, result = {}) {
  const hs = result.homeScore;
  const as = result.awayScore;
  if (!Number.isFinite(hs) || !Number.isFinite(as)) return null;
  if (market === '1x2') return hs > as ? '1' : hs < as ? '2' : 'X';
  if (market === 'btts') return hs > 0 && as > 0 ? 'Oui' : 'Non';
  if (market === 'half-time') {
    const h = result.homeHt;
    const a = result.awayHt;
    if (!Number.isFinite(h) || !Number.isFinite(a)) return null;
    return h > a ? '1' : h < a ? '2' : 'X';
  }
  if (market === 'half-full-time') {
    const h = result.homeHt;
    const a = result.awayHt;
    if (!Number.isFinite(h) || !Number.isFinite(a)) return null;
    const ht = h > a ? '1' : h < a ? '2' : 'X';
    const ft = hs > as ? '1' : hs < as ? '2' : 'X';
    return `${ht}/${ft}`;
  }
  if (market === 'correct-score') return `${hs}:${as}`;
  const line = { 'over-under-1-5': 1.5, 'over-under-2-5': 2.5, 'over-under-3-5': 3.5 }[market];
  if (line === undefined) return null;
  return hs + as > line ? 'Over' : 'Under';
}

// Compteurs d'un jour : servent l'overview et les comptes de /matches sans
// avoir a parser les observations. Definitions alignees sur index.js :
// verified/conflicts/nonVerified sur toutes les observations du jour,
// evaluable = score fini + favori 1x2 (meme si resultat en conflit),
// up/past = phase horaire (matchPhase : score ou coup d'envoi depasse
// de plus de la grace = past, sinon up),
// scorelessPast = passes sans score fini (eligibilite du tick resultats).
export function computeDayCounters(list = [], now = Date.now()) {
  const counters = {
    n: 0, complet: 0, incoherent: 0, verified: 0, conflicts: 0, nonVerified: 0,
    up: 0, past: 0, scorelessPast: 0, evaluable: 0, hits: 0, brierSum: 0, coverage: {}, leagues: [], sources: {},
    playedMin: null, playedMax: null,
  };
  const leagues = new Set();
  for (const o of dedupeObservations(list || [])) {
    counters.n += 1;
    leagues.add(o?.league || '?');
    const srcName = o?.source || 'flashscore';
    counters.sources[srcName] = (counters.sources[srcName] || 0) + 1;
    if (o?.signature?.complet) counters.complet += 1;
    if (o?.signature?.coherent === false) counters.incoherent += 1;
    const verdict = o?.results?.resultVerified;
    if (verdict === true) counters.verified += 1;
    else if (verdict === false) counters.conflicts += 1;
    else counters.nonVerified += 1;
    const played = Number.isFinite(o?.results?.homeScore) && Number.isFinite(o?.results?.awayScore);
    if (played && o?.results?.resultVerified !== false) {
      const day = String(o?.date || '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
        if (!counters.playedMin || day < counters.playedMin) counters.playedMin = day;
        if (!counters.playedMax || day > counters.playedMax) counters.playedMax = day;
      }
    }
    if (matchPhase(o, now) === 'past') {
      counters.past += 1;
      // Passé sans score : signal d'éligibilité pour le tick résultats,
      // indépendant de up (une date à up=0 peut encore avoir des scores
      // à appliquer — les compteurs seuls l'excluraient à tort).
      if (!played) counters.scorelessPast += 1;
    } else counters.up += 1;
    for (const market of LAB_MARKETS) {
      if ((o?.markets?.[market] || []).some((side) => Number.isFinite(side?.probPct))) {
        counters.coverage[market] = (counters.coverage[market] || 0) + 1;
      }
    }
    if (played) {
      const fav = favoriteOf(o.markets?.['1x2'] || []);
      if (fav) {
        counters.evaluable += 1;
        const hit = labOutcomeFor('1x2', o.results) === fav.label;
        if (hit) counters.hits += 1;
        counters.brierSum += (fav.probPct / 100 - (hit ? 1 : 0)) ** 2;
      }
    }
  }
  counters.leagues = [...leagues].sort((a, b) => a.localeCompare(b, 'fr'));
  return counters;
}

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
    kickoffAt: kickoffFromDate(fixture.kickoffAt) || kickoffFromDate(fixture.date) || kickoffFromDate(result.kickoffAt) || kickoffFromDate(result.date),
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
  const updatedObservations = [];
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
    const changed = { ...obs, results: { homeScore, awayScore, homeHt, awayHt, resultVerified: scoreVerified } };
    updatedObservations.push(changed);
    return changed;
  });
  return { observations: updated ? next : observations, updated, updatedObservations };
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

export function persistLab(store, labStore, metaUpdates, { observationsChanged = true, retentionDays = 365, daysMode = false, changedDay = null, dayObservations = null, dayIndexMutations = null, extraDayWrites = null, skipDayWrites = false } = {}) {
  if (daysMode) {
    // Mode jours : seul le jour touche est reecrit ; l'index des compteurs
    // en meta fait foi pour l'overview et les comptes de /matches. La meta
    // est ecrite en dernier par le flush (voir store.js).
    const meta = { ...(labStore.meta || {}), ...metaUpdates };
    const dayIndex = { ...(meta.dayIndex || {}) };
    if (dayIndexMutations) {
      for (const d of dayIndexMutations.delete || []) delete dayIndex[d];
      for (const [d, counters] of Object.entries(dayIndexMutations.set || {})) dayIndex[d] = counters;
    }
    if (changedDay && dayObservations) {
      if (dayObservations.length) {
        dayIndex[changedDay] = computeDayCounters(dayObservations);
        // Phase 2 terminée : les jours vivent dans les tables normalisées
        // (double écriture du tick) — plus de réécriture blob des fichiers-jours.
        if (!skipDayWrites) store.setJson(dayKeyOf(changedDay), dayObservations);
      } else if (!(dayIndex[changedDay]?.n > 0)) {
        // Passage à vide : ne pas effacer un jour déjà indexé (ses
        // observations peuvent vivre dans la mémoire d'autres
        // isolats tant que son fichier n'est pas persisté).
        delete dayIndex[changedDay];
      }
    }
    // Jours supplémentaires touchés au même tick (application
    // inter-jours des résultats : la tranche veille mise à jour par
    // le feed du jour candidat, cf. runCollectTick).
    if (extraDayWrites) {
      for (const [d, list] of Object.entries(extraDayWrites)) {
        if (!list?.length) continue;
        dayIndex[d] = computeDayCounters(list);
        if (!skipDayWrites) store.setJson(dayKeyOf(d), list);
      }
    }
    meta.dayIndex = dayIndex;
    delete meta.quota;
    store.setJson('lab-meta.json', meta);
    labStore.meta = meta;
    return { retained: dayObservations || [], meta };
  }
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

function mergeBuiltInto(list, built, resultData, date) {
  const merged = [...(list || [])];
  const mergedIndex = new Map(merged.map((obs, i) => [`${obs.fixtureId}|${obs.date}`, i]));
  for (const obs of built) {
    const key = `${obs.fixtureId}|${obs.date}`;
    const idx = mergedIndex.get(key);
    if (idx !== undefined) {
      const snapshotKey = (snap) => `${snap.at}|${snap.phase || 'close'}|${snap.market}|${snap.side}`;
      const seen = new Set((merged[idx].snapshots || []).map(snapshotKey));
      obs.snapshots = capSnapshots([...(merged[idx].snapshots || []), ...obs.snapshots.filter((snap) => !seen.has(snapshotKey(snap)))]);
      for (const [market, sides] of Object.entries(obs.markets || {})) {
        for (const side of sides) {
          const previous = (merged[idx].markets?.[market] || []).find((sd) => sd.label === side.label);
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
  return applyLabResultData(merged, resultData, date);
}

// Progression, jours collectes et metadonnees de fin de lot : logique
// partagee entre le mode fichier unique et le mode jours.
function finalizeCollectMeta(labStore, report, date, labOptions) {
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
  return {
    noOdds,
    metaUpdates: {
      version: labOptions?.version || labStore.meta?.version,
      lastCollect: report.blocked || cotesIndisponibles ? labStore.meta?.lastCollect || null : collectedDays.at(-1) || labStore.meta?.lastCollect || null,
      collectedDays,
      labProgress: progress,
      collectedFrom: 'flashscore',
      collectedAt: new Date().toISOString(),
      calls: report.calls,
      blocked: report.blocked,
      resultVerification: { verified: 0, conflicts: 0, unchecked: 0 },
      workerTick: (Number(labStore.meta?.workerTick) || 0) + 1,
    },
  };
}

function applyRetentionToSlice(list, retentionDays) {
  if (!(Number.isFinite(retentionDays) && retentionDays > 0)) return list;
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString().slice(0, 10);
  return (list || []).filter((o) => {
    const day = String(o?.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day >= cutoff) return true;
    return !Number.isFinite(o?.results?.homeScore) || !Number.isFinite(o?.results?.awayScore);
  });
}

// Jour entier eligible a l'eviction (tous resultats connus, hors fenetre de
// retention) : un seul par tick, amorti sur les passages.
function pruneCandidateOf(meta, retentionDays, excludeDay) {
  if (!(Number.isFinite(retentionDays) && retentionDays > 0)) return null;
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString().slice(0, 10);
  const idx = meta?.dayIndex || {};
  let best = null;
  for (const [day, counters] of Object.entries(idx)) {
    if (day === 'unknown' || day === excludeDay) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day >= cutoff) continue;
    if (!counters || (counters.past || 0) < (counters.n || 0)) continue;
    if (!best || day < best) best = day;
  }
  return best;
}

function collectSummary(report, built, withResults, total, noOdds) {
  return {
    evenements: report.events,
    observations: built.length,
    ignores: report.skipped,
    cotes_echouees: noOdds,
    resultVerification: { verified: 0, conflicts: 0, unchecked: 0 },
    total,
    appels: report.calls,
    matchs: report.total ?? null,
    suite: report.complete === false ? report.nextOffset : null,
    termine: report.complete !== false,
    warnings: report.warnings,
    blocked: report.blocked,
    resultsUpdated: withResults.updated,
  };
}

async function collectOneDate({ client, store, labStore, date, offset, limit, labOptions, retentionDays = 365, normalizedDb = null }) {
  const report = await client.collectDaily(date, { offset, limit });
  const fixturesById = new Map(report.fixtureData.map((f) => [f.id, f]));
  const resultsById = new Map(report.resultData.map((f) => [f.id, f]));
  const built = report.oddsData.map((o) => buildLabObservation(o, fixturesById, resultsById, labOptions, 'flashscore'));
  const withResults = mergeBuiltInto(labStore.observations || [], built, report.resultData, date);
  const { metaUpdates, noOdds } = finalizeCollectMeta(labStore, report, date, labOptions);
  labStore.observations = withResults.observations;
  persistLab(store, labStore, metaUpdates, { observationsChanged: built.length > 0 || withResults.updated > 0, retentionDays });
  await dualWriteNormalized(normalizedDb, [...built, ...(withResults.updatedObservations || [])]);
  return { date, ...collectSummary(report, built, withResults, withResults.observations.length, noOdds) };
}

// Variante jours : ne charge et ne reecrit que les fichiers-jours touches.
// Une observation est rangee dans le fichier de SA date de match (et non
// dans le fichier du jour de collecte) : le feed d'un jour peut contenir
// des matchs de la veille ou du lendemain, et les ranger dans le fichier
// de collecte creait des doublons inter-jours.
async function collectOneDateDays({ client, store, labStore, date, offset, limit, labOptions, retentionDays = 365, loadDay, pruneDay = null, normalizedDb = null }) {
  const report = await client.collectDaily(date, { offset, limit });
  const fixturesById = new Map(report.fixtureData.map((f) => [f.id, f]));
  const resultsById = new Map(report.resultData.map((f) => [f.id, f]));
  const built = report.oddsData.map((o) => buildLabObservation(o, fixturesById, resultsById, labOptions, 'flashscore'));
  const dayOfObs = (obs) => {
    const d = String(obs?.date || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : date;
  };
  const builtByDay = new Map();
  for (const obs of built) {
    const d = dayOfObs(obs);
    if (!builtByDay.has(d)) builtByDay.set(d, []);
    builtByDay.get(d).push(obs);
  }
  if (!builtByDay.has(date)) builtByDay.set(date, []);
  const writes = new Map();
  let updatedTotal = 0;
  const updatedAll = [];
  const deletedDays = [];
  for (const [d, builtFor] of builtByDay) {
    const dayObs = (await loadDay(d)) || [];
    const withResults = mergeBuiltInto(dayObs, builtFor, report.resultData, d);
    updatedTotal += withResults.updated;
    updatedAll.push(...(withResults.updatedObservations || []));
    if (withResults.observations.length === 0 && dayObs.length > 0 && pruneDay) { await pruneDay(d); deletedDays.push(d); }
    writes.set(d, applyRetentionToSlice(withResults.observations, retentionDays));
  }
  const mutations = { set: {}, delete: [] };
  const pruneCandidate = pruneCandidateOf(labStore.meta, retentionDays, date);
  if (pruneCandidate) {
    if (pruneDay) await pruneDay(pruneCandidate);
    mutations.delete.push(pruneCandidate);
  }
  const idxBefore = labStore.meta?.dayIndex || {};
  let totalAll = 0;
  for (const counters of Object.values(idxBefore)) totalAll += counters?.n || 0;
  for (const [d, retained] of writes) {
    totalAll -= idxBefore[d]?.n || 0;
    totalAll += retained.length;
  }
  if (pruneCandidate) totalAll -= idxBefore[pruneCandidate]?.n || 0;
  const retained = writes.get(date) || [];
  const extraDayWrites = {};
  for (const [d, list] of writes) if (d !== date && list.length) extraDayWrites[d] = list;
  const { metaUpdates, noOdds } = finalizeCollectMeta(labStore, report, date, labOptions);
  labStore.observations = retained;
  persistLab(store, labStore, metaUpdates, {
    daysMode: true,
    changedDay: date,
    dayObservations: retained,
    dayIndexMutations: mutations,
    extraDayWrites: Object.keys(extraDayWrites).length ? extraDayWrites : null,
    retentionDays,
    skipDayWrites: Boolean(normalizedDb),
  });
  await dualWriteNormalized(normalizedDb, [...built, ...updatedAll]);
  for (const d of deletedDays) await dualDeleteNormalizedDay(normalizedDb, d);
  if (pruneCandidate) await dualDeleteNormalizedDay(normalizedDb, pruneCandidate);
  return { date, ...collectSummary(report, built, { observations: retained, updated: updatedTotal }, totalAll, noOdds) };
}

// Un passage cron = un micro-lot : soit un lot de cotes (date la plus
// ancienne manquante, sinon aujourd'hui), soit — un tick sur cinq — le
// rafraîchissement des scores d'une date. Budget visé (tier gratuit) :
// ~15 subrequests externes, aucun calcul global dans l'invocation.
export async function runCollectTick({ client, store, labStore, labOptions, batchSize = 6, windowDays = 3, retentionDays = 365, forcedDate = null, daysMode = false, loadDay = null, pruneDay = null, normalizedDb = null }) {
  if (daysMode && typeof loadDay !== 'function') throw new Error('Mode jours sans chargeur de jour (loadDay).');
  const meta = labStore.meta || {};
  const tick = (Number(meta.workerTick) || 0) + 1;
  const nowMs = Date.now();
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const window = Math.max(0, Math.min(30, Number.isFinite(Number(windowDays)) ? Math.trunc(Number(windowDays)) : 3));
  const windowDaysSet = new Set();
  for (let i = 0; i <= window; i++) windowDaysSet.add(new Date(nowMs - i * 86_400_000).toISOString().slice(0, 10));

  if (!forcedDate && tick % 5 === 0 && typeof client.collectResults === 'function') {
    if (daysMode) {
      const idx = meta.dayIndex || {};
      // Anti-famine : la candidate la moins récemment tentée d'abord
      // (jamais tentée en premier, puis la plus récente à égalité).
      // Une date bloquée par un fixture définitivement sans score ne
      // peut plus affamer les autres indéfiniment.
      const attempts = (meta.resultsAttempts && typeof meta.resultsAttempts === 'object' && !Array.isArray(meta.resultsAttempts))
        ? meta.resultsAttempts : {};
      // Candidates : dates de la fenêtre encore « à venir » selon les
      // compteurs, plus celles absentes de l'index (aujourd'hui pas
      // encore persisté par un tick cotes, par exemple) — sinon une
      // date hors index ne serait jamais tentée et sa veille jamais
      // appliquée. L'anti-famine borne le coût des dates vides.
      // Éligibilité élargie aux passés sans score (scorelessPast) :
      // une date recalculée à up=0 avec des scores pas encore au feed
      // lors des dernières tentatives ne doit pas sortir de la rotation
      // pour toujours. Hors fenêtre, ces dates ne sont tentées qu'une
      // fois par 6 h (reports définitifs type match reporté à la source).
      // Les anciennes entrées sans le champ scorelessPast sont éligibles
      // en rattrapage borné (J-7) jusqu'à leur première réécriture.
      const catchupFrom = new Date(nowMs - 7 * 86_400_000).toISOString().slice(0, 10);
      const scorelessRetryMs = 6 * 3600_000;
      const eligible = (d) => {
        if (!(d in idx)) return windowDaysSet.has(d);
        const c = idx[d] || {};
        if ((c.up || 0) > 0) return windowDaysSet.has(d);
        if (c.scorelessPast === undefined) return windowDaysSet.has(d) || d >= catchupFrom;
        if ((c.scorelessPast || 0) > 0) {
          if (windowDaysSet.has(d)) return true;
          const lastAttempt = Date.parse(attempts[d] || '') || 0;
          return nowMs - lastAttempt >= scorelessRetryMs;
        }
        return false;
      };
      const universe = new Set([
        ...windowDaysSet,
        ...Object.keys(idx).filter((d) => (idx[d]?.scorelessPast || 0) > 0 || (idx[d]?.scorelessPast === undefined && d >= catchupFrom)),
      ]);
      const candidates = [...universe]
        .filter(eligible)
        .sort((a, b) => {
          const aa = Date.parse(attempts[a] || '') || 0;
          const ab = Date.parse(attempts[b] || '') || 0;
          if (aa !== ab) return aa - ab;
          return a < b ? 1 : -1;
        });
      const date = candidates[0] || today;
      const nextAttempts = { ...attempts, [date]: new Date(nowMs).toISOString() };
      const prevDay = new Date(new Date(`${date}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
      try {
        const report = await client.collectResults(date);
        const dayObs = (await loadDay(date)) || [];
        const applied = applyLabResultData(dayObs, report.resultData, date);
        const retained = applyRetentionToSlice(applied.observations, retentionDays);
        // Inter-jours : le feed du jour candidat peut contenir des
        // matchs datés de la veille (fenêtres de jour décalées côté
        // source) — appliquer aussi à la tranche précédente.
        let extraDayWrites = null;
        let prevUpdated = 0;
        const resultsUpdatedAll = [...(applied.updatedObservations || [])];
        // Pas de garde sur le compteur up de la veille : depuis la
        // définition par phase, une veille entièrement « passée » peut
        // encore contenir des scores à appliquer depuis le feed du jour.
        if (idx[prevDay]) {
          const prevObs = (await loadDay(prevDay)) || [];
          if (prevObs.length) {
            const prevApplied = applyLabResultData(prevObs, report.resultData, null);
            if (prevApplied.updated > 0) {
              prevUpdated = prevApplied.updated;
              resultsUpdatedAll.push(...(prevApplied.updatedObservations || []));
              extraDayWrites = { [prevDay]: applyRetentionToSlice(prevApplied.observations, retentionDays) };
            }
          }
        }
        const mutations = { set: {}, delete: [] };
        const pruneCandidate = pruneCandidateOf(labStore.meta, retentionDays, date);
        if (pruneCandidate) {
          if (pruneDay) await pruneDay(pruneCandidate);
          mutations.delete.push(pruneCandidate);
        }
        if (retained.length === 0 && dayObs.length > 0 && pruneDay) await pruneDay(date);
        labStore.observations = retained;
        persistLab(store, labStore, {
          workerTick: tick,
          resultUpdatedAt: new Date().toISOString(),
          resultCalls: report.calls,
          resultsAttempts: nextAttempts,
        }, { daysMode: true, changedDay: date, dayObservations: retained, dayIndexMutations: mutations, retentionDays, extraDayWrites, skipDayWrites: Boolean(normalizedDb) });
        await dualWriteNormalized(normalizedDb, resultsUpdatedAll);
        if (pruneCandidate) await dualDeleteNormalizedDay(normalizedDb, pruneCandidate);
        return { kind: 'results', date, updated: applied.updated + prevUpdated, calls: report.calls };
      } catch (err) {
        persistLab(store, labStore, { workerTick: tick, resultsAttempts: nextAttempts }, { daysMode: true, retentionDays });
        return { kind: 'results', date, error: err?.message || String(err) };
      }
    }
    const attempts = (meta.resultsAttempts && typeof meta.resultsAttempts === 'object' && !Array.isArray(meta.resultsAttempts))
      ? meta.resultsAttempts : {};
    const missing = [...new Set((labStore.observations || [])
      .filter((o) => !Number.isFinite(o.results?.homeScore) || !Number.isFinite(o.results?.awayScore))
      .map((o) => String(o.date || '').slice(0, 10))
      .filter((d) => windowDaysSet.has(d)))]
      .sort((a, b) => {
        const aa = Date.parse(attempts[a] || '') || 0;
        const ab = Date.parse(attempts[b] || '') || 0;
        if (aa !== ab) return aa - ab;
        return a < b ? 1 : -1;
      });
    const date = missing[0] || today;
    const nextAttempts = { ...attempts, [date]: new Date(nowMs).toISOString() };
    try {
      const report = await client.collectResults(date);
      // Sans filtre de date : le feed du jour candidat peut contenir
      // des matchs datés de la veille (fenêtres décalées côté source).
      const applied = applyLabResultData(labStore.observations || [], report.resultData, null);
      labStore.observations = applied.observations;
      persistLab(store, labStore, {
        workerTick: tick,
        resultUpdatedAt: new Date().toISOString(),
        resultCalls: report.calls,
        resultsAttempts: nextAttempts,
      }, { observationsChanged: applied.updated > 0, retentionDays });
      await dualWriteNormalized(normalizedDb, applied.updatedObservations || []);
      return { kind: 'results', date, updated: applied.updated, calls: report.calls };
    } catch (err) {
      persistLab(store, labStore, { workerTick: tick, resultsAttempts: nextAttempts }, { observationsChanged: false, retentionDays });
      return { kind: 'results', date, error: err?.message || String(err) };
    }
  }

  const collected = collectedDaysSet(meta);
  const missing = [];
  for (let i = window; i >= 1; i--) {
    const d = new Date(nowMs - i * 86_400_000).toISOString().slice(0, 10);
    if (d !== today && !collected.has(d)) missing.push(d);
  }
  // Dates futures : une fois aujourd'hui termine (et les manquants du
  // passe rattrapes), les ticks tournent sur demain/+2/+3 jours pour
  // que les matchs a venir soient collectes AVANT leur jour — sinon
  // leurs fichiers-jours n'existent pas quand le tick d'alertes les
  // cherche, et ils ne peuvent jamais etre alertes (fraicheur expiree
  // le jour du match). La rotation par tick borne le cout : un feed
  // encore vide pour +2/+3 ne coute qu'un passage sur trois.
  const prog = progressOf(meta);
  let date = forcedDate || missing[0] || null;
  if (!date) {
    if (prog[today]) {
      date = today;
    } else if (!collectedDaysSet(meta).has(today) && tick % 2 === 0) {
      // Aujourd'hui pas encore entamé (aucune progression) : le faire
      // entrer en rotation un tick sur deux avec les dates futures —
      // sinon il ne serait collecté que la veille comme date future,
      // et un jour manqué à ce moment-là ne serait jamais repris
      // le jour même (sélection par progression préexistante).
      date = today;
    } else {
      const futurePick = [1, 2, 3][tick % 3];
      date = new Date(nowMs + futurePick * 86_400_000).toISOString().slice(0, 10);
    }
  }
  const entry = prog[date];
  const offset = Number.isFinite(Number(entry?.offset)) && Number(entry.offset) > 0 ? Math.trunc(Number(entry.offset)) : 0;
  if (typeof client.blocked === 'function' && client.blocked()) {
    persistLab(store, labStore, { workerTick: tick }, daysMode
      ? { daysMode: true, retentionDays }
      : { observationsChanged: false, retentionDays });
    return { kind: 'odds', date, blocked: true, observations: 0 };
  }
  if (daysMode) {
    const summary = await collectOneDateDays({ client, store, labStore, date, offset, limit: batchSize, labOptions, retentionDays, loadDay, pruneDay, normalizedDb });
    return { kind: 'odds', ...summary };
  }
  const summary = await collectOneDate({ client, store, labStore, date, offset, limit: batchSize, labOptions, retentionDays, normalizedDb });
  return { kind: 'odds', ...summary };
}
