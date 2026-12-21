// Laboratoire v2 — fonctions pures : normalisation des cotes, moteur de
// configuration (72 signatures + drapeaux d'équilibre) et métriques de performance.
// Aucune valeur inventée : une donnée absente reste null / incomplet.

import { createHash } from 'node:crypto';

export const LAB_CONFIG_VERSION = 'lab-v2-phase1';

export const DEFAULT_LAB_OPTIONS = Object.freeze({
  marginMethod: 'proportional', // proportional | shin | power
  balancedThresholdPp: 4,
  minSignatureN: 100,
  minLeagueN: 20,
  lowReliabilityMaxN: 100,
  wilsonZ: 1.96,
  calibrationBuckets: [0, 20, 40, 60, 80, 100],
  shrinkageStrength: 100,
});

const round = (v, d = 2) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null;

export function optionsWith(overrides = {}) {
  const merged = { ...DEFAULT_LAB_OPTIONS, ...overrides };
  return {
    ...merged,
    marginMethod: ['proportional', 'shin', 'power'].includes(merged.marginMethod)
      ? merged.marginMethod
      : 'proportional',
  };
}

// Identifiant de reproductibilité : seuils + méthode de marge + version du moteur.
export function configurationVersion(options = {}) {
  const o = optionsWith(options);
  const payload = JSON.stringify({
    version: LAB_CONFIG_VERSION,
    marginMethod: o.marginMethod,
    balancedThresholdPp: o.balancedThresholdPp,
    minSignatureN: o.minSignatureN,
    minLeagueN: o.minLeagueN,
    lowReliabilityMaxN: o.lowReliabilityMaxN,
    wilsonZ: o.wilsonZ,
    calibrationBuckets: o.calibrationBuckets,
    shrinkageStrength: o.shrinkageStrength,
  });
  return `${LAB_CONFIG_VERSION}:${createHash('sha256').update(payload).digest('hex').slice(0, 12)}`;
}

function solveByBisection(fn, lo, hi, iterations = 80) {
  let a = lo;
  let b = hi;
  let fa = fn(a);
  if (Math.abs(fa) < 1e-12) return a;
  const fb = fn(b);
  if (Math.abs(fb) < 1e-12) return b;
  if (fa * fb > 0) return null;
  for (let i = 0; i < iterations; i += 1) {
    const mid = (a + b) / 2;
    const fm = fn(mid);
    if (Math.abs(fm) < 1e-12) return mid;
    if (fa * fm < 0) {
      b = mid;
    } else {
      a = mid;
      fa = fm;
    }
  }
  return (a + b) / 2;
}

// Shin (1993) : on résout z sur les probabilités implicites BRUTES
// q_i = 100/cote_i (dont la somme dépasse 1 à cause de la marge) :
// sum_i [sqrt(z² + 4(1−z) q_i²) − z] / [2(1−z)] = 1.
// NB : normaliser d'abord par la somme rendrait z = 0 racine triviale
// et Shin identique au proportionnel — c'était le bug précédent.
function shinProbabilities(raw) {
  const q = raw.map((p) => p / 100);
  const term = (z, p) =>
    (Math.sqrt(z ** 2 + 4 * (1 - z) * p ** 2) - z) / (2 * (1 - z));
  const z = solveByBisection(
    (candidate) => {
      if (candidate >= 1) return -1;
      return q.reduce((acc, p) => acc + term(candidate, p), 0) - 1;
    },
    0,
    0.999999
  );
  if (z === null) return null;
  return q.map((p) => term(z, p) * 100);
}

// Méthode puissance : q_i^k dont la somme vaut 1, sur les probabilités
// implicites brutes. Normaliser d'abord par la somme rendrait k = 1
// toujours racine (méthode dégénérée en proportionnel).
function powerProbabilities(raw) {
  const q = raw.map((p) => p / 100);
  const sum = q.reduce((a, b) => a + b, 0);
  if (sum <= 1) return q.map((p) => (p / sum) * 100);
  const k = solveByBisection(
    (exponent) => q.reduce((acc, p) => acc + p ** exponent, 0) - 1,
    1,
    100
  );
  if (k === null) return null;
  return q.map((p) => p ** k * 100);
}

/**
 * Probabilités sans marge. `odds` est un tableau de cotes décimales.
 * Retourne `complete:false` dès qu'une cote manque : aucune valeur n'est substituée.
 */
export function normalizeOdds(odds, options = {}) {
  const o = optionsWith(options);
  const values = Array.isArray(odds) ? odds : [];
  const raw = values.map((v) => (Number.isFinite(v) && v > 1 ? 100 / v : null));
  const complete = raw.every((v) => v !== null) && raw.length > 0;
  if (!complete) {
    // Marché incomplet : aucune probabilité n'est publiée. Servir les
    // valeurs brutes des autres issues les mélangerait aux probabilités
    // normalisées (gonflées de la marge) dans toutes les métriques.
    return {
      values: raw.map(() => null),
      rawValues: raw.map((v) => round(v)),
      marginPct: null,
      method: o.marginMethod,
      complete: false,
    };
  }
  const sum = raw.reduce((a, b) => a + b, 0);
  let normalized = null;
  let usedMethod = o.marginMethod;
  if (o.marginMethod === 'shin') normalized = shinProbabilities(raw);
  else if (o.marginMethod === 'power') normalized = powerProbabilities(raw);
  if (!normalized) {
    normalized = raw.map((v) => (v / sum) * 100);
    usedMethod = 'proportional';
  }
  return {
    values: normalized.map((v) => round(v)),
    rawValues: raw.map((v) => round(v)),
    marginPct: round(sum - 100),
    method: usedMethod,
    complete: true,
  };
}

export function rankSides(sides = []) {
  return sides
    .filter((s) => s && Number.isFinite(s.probPct))
    // Conserver `odds`, `consensusOdds`, `oddsByBookmaker`… : `labRecords`
    // s'appuie dessus pour `closingOdds`. Ne pas les jeter.
    .map((s) => ({ ...s }))
    .sort((a, b) => b.probPct - a.probPct);
}

export function favoriteOf(sides = []) {
  return rankSides(sides)[0] || null;
}

// Phase d'un match : 'past' si le score est connu OU si le coup
// d'envoi est dépassé de plus de la grâce (match terminé jamais
// résolu inclus) ; 'up' sinon. Sans horaire lisible, repli sur le
// score seul (ancien comportement) — jamais d'invention. La grâce
// couvre les matchs en cours pas encore collectés.
export const UPCOMING_GRACE_MS = 3 * 3600_000;
export function matchPhase(obs, now = Date.now()) {
  if (Number.isFinite(obs?.results?.homeScore) && Number.isFinite(obs?.results?.awayScore)) return 'past';
  const raw = String(obs?.date || '');
  // Date seule (sans heure) : prudent, le match reste « à venir »
  // jusqu'à la fin du jour en question plutôt que dès minuit.
  const start = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? Date.parse(`${raw}T23:59:59.999Z`) : Date.parse(raw);
  if (!Number.isFinite(start)) return 'up';
  return start >= now - UPCOMING_GRACE_MS ? 'up' : 'past';
}

/* ---------- Dédoublonnage des observations ----------
 * Un même match peut exister en plusieurs copies (collecté via deux
 * fenêtres de jours adjacentes, horodatages de coup d'envoi variables).
 * Clé canonique : fixture + jour de coup d'envoi. En cas de doublon, la
 * copie avec score final fait foi, puis la plus récemment capturée,
 * puis celle qui porte le plus de relevés. Sans fixtureId, jamais de
 * fusion : la copie est conservée telle quelle. */

export function observationKey(obs) {
  const fixtureId = String(obs?.fixtureId ?? '');
  if (!fixtureId) return null;
  return `${fixtureId}|${String(obs?.date || '').slice(0, 10)}`;
}

export function observationRank(obs) {
  const hasScore =
    Number.isFinite(obs?.results?.homeScore) && Number.isFinite(obs?.results?.awayScore) ? 1 : 0;
  const captured = Date.parse(obs?.capturedAt || obs?.firstCapturedAt || '') || 0;
  const snapshots = Array.isArray(obs?.snapshots) ? obs.snapshots.length : 0;
  return [hasScore, captured, snapshots];
}

function rankAtLeast(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true; // égalité de rang : la copie la plus récente dans la liste gagne
}

export function dedupeObservations(list = []) {
  const out = [];
  const indexByKey = new Map();
  for (const obs of list || []) {
    const key = observationKey(obs);
    if (!key) {
      out.push(obs);
      continue;
    }
    const idx = indexByKey.get(key);
    if (idx === undefined) {
      indexByKey.set(key, out.length);
      out.push(obs);
      continue;
    }
    if (rankAtLeast(observationRank(obs), observationRank(out[idx]))) out[idx] = obs;
  }
  return out;
}

/** Bande de force du favori d'après sa probabilité (dérivation à la lecture). */
export function favoriteBand(probPct) {
  if (!Number.isFinite(probPct)) return null;
  return probPct < 45 ? 'F1' : probPct <= 60 ? 'F2' : 'F3';
}

/** Horodatage complet (avec heure) ou null : une date seule ne permet pas de délai avant coup d'envoi. */
export function kickoffFromDate(value) {
  if (typeof value !== 'string' || !value.includes('T')) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** Heures entre un relevé et le coup d'envoi (négatif si relevé après le coup d'envoi). */
export function hoursBeforeKickoff(kickoffAt, at) {
  const ko = Date.parse(kickoffAt || '');
  const t = Date.parse(at || '');
  if (!Number.isFinite(ko) || !Number.isFinite(t)) return null;
  return round((ko - t) / 3600000, 1);
}

export function balancedFlag(sides = [], thresholdPp = DEFAULT_LAB_OPTIONS.balancedThresholdPp) {
  const ranked = rankSides(sides);
  if (ranked.length < 2) return null;
  return round(ranked[0].probPct - ranked[1].probPct) <= thresholdPp;
}

export const GOALS_PATTERNS = Object.freeze({
  'Under|Under|Under': 'G1',
  'Over|Under|Under': 'G2',
  'Over|Over|Under': 'G3',
  'Over|Over|Over': 'G4',
});

/**
 * Profil de buts. `lines` = [{ line:1.5, issue:'Over'|'Under', probPct }].
 * La monotonie P(Over3.5) <= P(Over2.5) <= P(Over1.5) est vérifiée sur des
 * probabilités réelles : sinon le profil est incohérent, jamais forcé.
 */
export function goalsProfile(lines = [], options = {}) {
  const o = optionsWith(options);
  const byLine = new Map(
    lines
      .filter((l) => [1.5, 2.5, 3.5].includes(Number(l.line)) && Number.isFinite(l.probPct))
      .map((l) => [Number(l.line), l])
  );
  const present = [1.5, 2.5, 3.5].map((line) => byLine.get(line) || null);
  if (present.some((x) => !x)) {
    return { profile: null, status: 'incomplet', incoherent: false, balanced: null, lines: present.map((x) => x?.issue ?? null) };
  }
  const overProb = (line) => {
    const entry = byLine.get(line);
    if (entry.issue === 'Over') return entry.probPct;
    return round(100 - entry.probPct);
  };
  const p15 = overProb(1.5);
  const p25 = overProb(2.5);
  const p35 = overProb(3.5);
  const incoherent = !(p35 <= p25 && p25 <= p15);
  const pattern = present.map((x) => x.issue).join('|');
  const balanced = present.some((x) => Math.abs(x.probPct - 50) <= o.balancedThresholdPp);
  if (incoherent) {
    return { profile: null, status: 'profil_incoherent', incoherent: true, balanced, lines: present.map((x) => x.issue) };
  }
  return {
    profile: GOALS_PATTERNS[pattern] || null,
    status: GOALS_PATTERNS[pattern] ? 'complet' : 'profil_incoherent',
    incoherent: !GOALS_PATTERNS[pattern],
    balanced,
    lines: present.map((x) => x.issue),
  };
}

const FT_STATES = ['1', 'X', '2'];
const BTTS_STATES = ['Oui', 'Non'];

export function catalogue72() {
  const out = [];
  for (const ft of FT_STATES) {
    for (const btts of BTTS_STATES) {
      for (const ht of FT_STATES) {
        for (const goals of ['G1', 'G2', 'G3', 'G4']) {
          out.push([ft, btts, ht, goals].join(' | '));
        }
      }
    }
  }
  return out;
}

/** Signature de base + 4 drapeaux indépendants (les drapeaux ne multiplient pas les cases). */
export function classifyConfiguration({ ft = null, btts = null, ht = null, goals = null } = {}, options = {}) {
  const o = optionsWith(options);
  const valueOf = (p) => (typeof p === 'string' ? p : p?.label ?? p?.profile ?? null);
  const parts = [ft, btts, ht, goals].map(valueOf);
  const code = parts.map((p) => p || '?').join(' | ');
  const flags = {
    ft: typeof ft?.balanced === 'boolean' ? ft.balanced : null,
    btts: typeof btts?.balanced === 'boolean' ? btts.balanced : null,
    ht: typeof ht?.balanced === 'boolean' ? ht.balanced : null,
    goals: typeof goals?.balanced === 'boolean' ? goals.balanced : null,
  };
  return {
    code,
    complet: parts.every(Boolean),
    // Un bloc buts absent n'est pas « incohérent » : `complet` est déjà false.
    // `coherent:false` est réservé à un profil O/U réellement incohérent.
    coherent: !goals?.incoherent,
    flags,
    version: configurationVersion(o),
  };
}

/** Vue étendue 192 = 4 états par bloc (issue + équilibré). Jamais la vue par défaut. */
export function extendedStates(issue, balanced) {
  if (!issue) return '?';
  return balanced === true ? `${issue}·EQ` : issue;
}

/** Variation ouverture -> dernier relevé collecté (pas une clôture réelle). Nécessite au moins deux snapshots réels. */
export function variationFromSnapshots(snapshots = [], market = null, side = null) {
  const usable = snapshots
    .filter((s) => s && (!market || s.market === market) && (!side || s.side === side) && Number.isFinite(s.probPct))
    // L'ouverture précède toujours le dernier relevé, même si les deux points portent
    // le même `at` (une seule collecte). Les snapshots historiques sans phase
    // restent triés par date, derrière l'ouverture.
    .sort(
      (a, b) =>
        (a.phase === 'opening' ? 0 : 1) - (b.phase === 'opening' ? 0 : 1) ||
        String(a.at).localeCompare(String(b.at))
    );
  if (usable.length < 2) return null;
  const open = usable[0].probPct;
  const close = usable.at(-1).probPct;
  const deltaPp = round(close - open);
  const amplitudePct = open > 0 ? round((deltaPp / open) * 100) : null;
  let state = 'stable';
  if (Math.abs(amplitudePct ?? 0) >= 5 && Math.abs(deltaPp) >= 2) {
    state = deltaPp > 0 ? 'hausse_forte' : 'baisse_forte';
  } else if (Math.abs(amplitudePct ?? 0) >= 1.5) {
    state = deltaPp > 0 ? 'hausse_faible' : 'baisse_faible';
  }
  const probs = usable.map((s) => s.probPct);
  const steps = probs.slice(1).map((p, i) => Math.abs(p - probs[i]));
  const mid = Math.floor((probs.length - 1) / 2);
  const renversement = probs.length >= 4
    ? (probs[mid] - probs[0]) * (probs.at(-1) - probs[mid]) < 0
    : null;
  return {
    state, openPct: open, closePct: close, deltaPp, amplitudePct,
    basis: 'ouverture_derniere_collecte', snapshots: usable.length,
    points: usable.map((s) => ({ at: s.at ?? null, probPct: s.probPct })),
    amplitudePp: round(Math.max(...probs) - Math.min(...probs)),
    volatilitePp: steps.length ? round(steps.reduce((a, b) => a + b, 0) / steps.length) : null,
    renversement,
  };
}

export function wilsonInterval(k, n, z = DEFAULT_LAB_OPTIONS.wilsonZ) {
  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(k)) return [null, null];
  const p = Math.min(1, Math.max(0, k / n));
  const denom = 1 + z * z / n;
  const center = p + z * z / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z * z / (4 * n * n));
  return [round(((center - margin) / denom) * 100), round(((center + margin) / denom) * 100)];
}

export function shrinkRate(k, n, priorK = 0, priorN = DEFAULT_LAB_OPTIONS.shrinkageStrength) {
  if (!Number.isFinite(k) || !Number.isFinite(n) || n < 0) return null;
  return round(((k + priorK) / (n + priorN || 1)) * 100);
}

/** Correction Benjamini-Hochberg : q-values, avec le nombre de tests tracé à part. */
export function fdrAdjust(pValues = []) {
  const valid = pValues
    .map((p, index) => ({ p, index }))
    .filter((x) => Number.isFinite(x.p) && x.p >= 0 && x.p <= 1)
    .sort((a, b) => a.p - b.p);
  const m = valid.length;
  const out = Array(pValues.length).fill(null);
  let previous = 1;
  for (let i = m - 1; i >= 0; i -= 1) {
    const q = Math.min(previous, (valid[i].p * m) / (i + 1));
    previous = q;
    out[valid[i].index] = round(q, 4);
  }
  return { qValues: out, testsExplored: m };
}

export function twoProportionPValue(k1, n1, k2, n2) {
  if (![k1, n1, k2, n2].every(Number.isFinite) || n1 <= 0 || n2 <= 0) return null;
  const p1 = k1 / n1;
  const p2 = k2 / n2;
  const pooled = (k1 + k2) / (n1 + n2);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  if (!Number.isFinite(se) || se === 0) return 1;
  const z = (p1 - p2) / se;
  // approximation normale, queue supérieure symétrisée
  const erf = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * erf);
  // A&S 26.2.17 : 1 - P(t)*exp(-erf²) approxime erf(|z|/√2), c'est-à-dire la
  // probabilité *intérieure*. La queue bilatérale (la p-value) est le complément,
  // que l'on calcule directement pour éviter une annulation numérique.
  const tail =
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
    t *
    Math.exp(-erf * erf);
  return round(tail, 4);
}

/** Série hebdomadaire (lundi) des taux, dernières 26 semaines présentes. */
export function weeklySeriesFromOutcomes(rows = []) {
  const byWeek = new Map();
  const weekOf = new Map();
  for (const r of rows || []) {
    const day = String(r?.date || '').slice(0, 10);
    let debut = weekOf.get(day);
    if (debut === undefined) {
      const t = Date.parse(`${day}T00:00:00Z`);
      if (!Number.isFinite(t)) { weekOf.set(day, null); continue; }
      const d = new Date(t);
      d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
      debut = d.toISOString().slice(0, 10);
      weekOf.set(day, debut);
    }
    if (!debut) continue;
    const cur = byWeek.get(debut) || { debut, n: 0, hits: 0 };
    cur.n += 1;
    if (r.hit) cur.hits += 1;
    byWeek.set(debut, cur);
  }
  return [...byWeek.values()]
    .sort((a, b) => a.debut.localeCompare(b.debut))
    .slice(-26)
    .map((b) => ({ ...b, taux: b.n ? round((b.hits / b.n) * 100, 1) : null }));
}

/**
 * Métriques d'un marché. `records` = observations normalisées :
 * { market, league, date, sides:[{label,probPct}], outcome, intensity, oddsBySide }
 */
export function marketMetrics(records = [], options = {}) {
  const o = optionsWith(options);
  const list = records.filter((r) => r && Number.isFinite(r.probPct) && r.outcome != null);
  const n = list.length;
  if (n === 0) {
    return { n: 0, hits: 0, status: 'aucune donnée', periode: null, favorite: null, taux: null, ic95: [null, null], brier: null, brier_favori: null, brier_multiclasse: null, logloss: null, calibration: [], baseRate: null, margeMoyennePct: null, serie: [] };
  }
  const dates = list.map((r) => String(r.date || '').slice(0, 10)).filter(Boolean).sort();
  // Définition unique du « succès » : l'issue réelle égale le favori. `isFavorite`
  // n'est PAS exigé ici (le `labRecords` l'a toujours à true ; une source pure
  // ne doit pas produire `taux` sans `brier`).
  const hitOf = (r) => r.favoriteLabel != null && r.outcome === r.favoriteLabel;
  const favoriteHits = list.filter(hitOf).length;
  const probs = list.map((r) => Math.min(1, Math.max(0, r.probPct / 100)));
  const outcomes = list.map((r) => (hitOf(r) ? 1 : 0));
  const brier = round(probs.reduce((a, p, i) => a + (p - outcomes[i]) ** 2, 0) / n, 4);
  // Brier multiclasse (toutes les issues, 0..2) seulement si chaque
  // enregistrement porte ses probabilités par issue ; sinon null plutôt
  // qu'un mélange partiel. `brier` reste l'historique binaire sur le favori.
  const brierMulticlasse = list.every((r) => Array.isArray(r.sides) && r.sides.length > 0)
    ? round(
        list.reduce(
          (acc, r) =>
            acc + r.sides.reduce((a, s) => {
              const p = Math.min(1, Math.max(0, s.probPct / 100));
              return a + (p - (s.label === r.outcome ? 1 : 0)) ** 2;
            }, 0),
          0
        ) / n,
        4
      )
    : null;
  const logloss = round(
    -probs.reduce((a, p, i) => a + (outcomes[i] ? Math.log(Math.max(p, 1e-9)) : Math.log(Math.max(1 - p, 1e-9))), 0) / n,
    4
  );
  const buckets = [];
  const lastBucket = o.calibrationBuckets.length - 2;
  for (let i = 0; i < o.calibrationBuckets.length - 1; i += 1) {
    const lo = o.calibrationBuckets[i];
    const hi = o.calibrationBuckets[i + 1];
    // Bornes : [lo, hi) sauf dernier bucket [lo, hi] pour inclure probPct=100.
    const rows = list.filter(
      (r) => r.probPct >= lo && (r.probPct < hi || (i === lastBucket && r.probPct <= hi))
    );
    if (!rows.length) continue;
    buckets.push({
      tranche: `${lo}–${hi}`,
      n: rows.length,
      annoncePct: round(rows.reduce((a, r) => a + r.probPct, 0) / rows.length),
      observePct: round((rows.filter(hitOf).length / rows.length) * 100),
    });
  }
  const baseRate = round(outcomes.reduce((a, b) => a + b, 0) / n * 100);
  const [lo, hi] = wilsonInterval(favoriteHits, n, o.wilsonZ);
  const status =
    n < o.minLeagueN
      ? 'échantillon insuffisant'
      : n < o.lowReliabilityMaxN
      ? 'fiabilité faible'
      : 'exploitable';
  // Rétrécissement vers le taux de référence (global si l'appelant le
  // fournit via priorRate, sinon 50 %) : rétrécir vers 0 % biaiserait
  // systématiquement les petits échantillons vers le bas.
  const priorRate = Math.min(1, Math.max(0, Number(o.priorRate ?? 0.5)));
  const favoriteMode = (() => {
    const counts = new Map();
    for (const r of list) {
      if (r.favoriteLabel != null) counts.set(r.favoriteLabel, (counts.get(r.favoriteLabel) || 0) + 1);
    }
    let best = null;
    let bestCount = 0;
    for (const [label, count] of counts) {
      if (count > bestCount) { best = label; bestCount = count; }
    }
    return best;
  })();
  return {
    n,
    hits: favoriteHits,
    status,
    periode: dates.length ? { min: dates[0], max: dates.at(-1) } : null,
    // Favori le plus fréquent dans l'échantillon (l'agrégat n'a pas de
    // favori unique ; l'ancien champ désignait celui du dernier match).
    favorite: favoriteMode,
    taux: round((favoriteHits / n) * 100, 1),
    ic95: [lo, hi],
    taux_shrink: shrinkRate(favoriteHits, n, priorRate * o.shrinkageStrength, o.shrinkageStrength),
    brier,
    brier_favori: brier,
    brier_multiclasse: brierMulticlasse,
    logloss,
    calibration: buckets,
    baseRate: round(baseRate, 1),
    // Marge moyenne des bookmakers sur les records qui la portent : somme
    // des probabilités implicites des issues du marché moins 100.
    margeMoyennePct: (() => {
      const vals = list.map((r) => r.marginPct).filter((v) => Number.isFinite(v));
      return vals.length ? round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
    })(),
    intensity: intensitySplit(list, o),
    serie: o.serie === false ? [] : weeklySeriesFromOutcomes(list.map((r) => ({ date: r.date, hit: hitOf(r) }))),
  };
}

function intensitySplit(list, o) {
  const levels = ['equilibre', 'faible', 'moderee', 'forte', 'extreme'];
  const out = {};
  for (const level of levels) {
    const rows = list.filter((r) => r.intensity === level);
    if (!rows.length) continue;
    const hits = rows.filter((r) => r.favoriteLabel != null && r.outcome === r.favoriteLabel).length;
    out[level] = {
      n: rows.length,
      taux: round((hits / rows.length) * 100),
      ic95: wilsonInterval(hits, rows.length, o.wilsonZ),
    };
  }
  return out;
}

/** Découpage marché × ligue, avec seuil minimal et FDR sur les comparaisons. */
export function performanceByMarketAndLeague(records = [], options = {}) {
  const o = optionsWith(options);
  const byKey = new Map();
  for (const r of records || []) {
    if (!r || !r.market) continue;
    const key = `${r.market}||${r.league || '?'}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(r);
  }
  // Taux global d'abord : il sert de prior au rétrécissement des cellules
  // et de référence aux tests — contre le RESTE du global (échantillons
  // indépendants), pas contre un global qui inclut la cellule testée.
  const globalMetrics = marketMetrics(records, o);
  const globalRate = globalMetrics.taux;
  const globalN = globalMetrics.n;
  const globalHits = globalMetrics.hits;
  const cellOptions = { ...o, priorRate: globalRate !== null ? globalRate / 100 : 0.5, serie: false };
  const cells = [...byKey.entries()].map(([key, rows]) => {
    const [market, league] = key.split('||');
    const metrics = marketMetrics(rows, cellOptions);
    return { market, league, ...metrics, roi_indicatif: simulatedRoi(rows, o) };
  });
  const tests = cells
    .filter((c) => c.n >= o.minLeagueN)
    .map((c) =>
      twoProportionPValue(c.hits, c.n, globalHits - c.hits, globalN - c.n)
    );
  const fdr = fdrAdjust(tests);
  let idx = 0;
  for (const cell of cells) {
    if (cell.n >= o.minLeagueN) {
      cell.qValue = fdr.qValues[idx];
      cell.significant = Number.isFinite(cell.qValue) && cell.qValue < 0.05;
      idx += 1;
    } else {
      cell.qValue = null;
      cell.significant = false;
    }
  }
  return {
    version: configurationVersion(o),
    minLeagueN: o.minLeagueN,
    testsExplored: fdr.testsExplored,
    cells: cells.sort((a, b) => b.n - a.n || a.market.localeCompare(b.market)),
  };
}

/**
 * Cote utilisée pour le ROI indicatif : le consensus médian des bookmakers
 * au moment de la collecte si elle existe (`consensusOdds`, repli historique
 * `closingOdds` qui porte la même valeur), sinon la cote enregistrée dès la
 * collecte du match. Aucune de ces cotes n'est une cote de clôture réelle :
 * c'est le prix observé au passage de collecte. Les observations anciennes
 * ne portent ni `closingOdds` ni `consensusOdds` mais
 * `rawPct = 100 / cote enregistrée` : on reconstruit la cote à partir de
 * cette valeur réelle, sans en inventer une.
 */
export function oddsForRecord(record = {}) {
  if (!record) return null;
  for (const value of [record.consensusOdds, record.closingOdds, record.recordedOdds, record.openingOdds]) {
    if (Number.isFinite(value) && value > 1) return value;
  }
  const raw = Number(record.rawPct);
  if (Number.isFinite(raw) && raw > 0) {
    const implied = round(100 / raw, 4);
    if (Number.isFinite(implied) && implied > 1) return implied;
  }
  return null;
}

/** ROI indicatif sur consensus à la collecte, avec repli sur la cote enregistrée. */
export function simulatedRoi(records = [], options = {}) {
  const o = optionsWith(options);
  const priced = (records || [])
    .filter((r) => r && r.outcome != null)
    .map((r) => ({ record: r, odds: oddsForRecord(r) }))
    .filter((x) => x.odds !== null);
  const staked = priced.length;
  if (!staked) return { staked: 0, profitUnits: null, roiPct: null, avertissement: 'aucune cote disponible (ni consensus à la collecte, ni cote enregistrée)' };
  const profit = priced.reduce(
    (acc, { record, odds }) => acc + (record.outcome === record.favoriteLabel ? odds - 1 : -1),
    0
  );
  const fromConsensus = priced.filter(({ record }) =>
    (Number.isFinite(record.consensusOdds) && record.consensusOdds > 1)
    || (Number.isFinite(record.closingOdds) && record.closingOdds > 1)).length;
  return {
    staked,
    profitUnits: round(profit),
    roiPct: round((profit / staked) * 100),
    avertissement:
      'ROI indicatif uniquement : calculé sur le consensus médian des bookmakers au moment de la collecte (pas une cote de clôture réelle), à défaut sur la cote enregistrée lors de la collecte du match, pas sur une cote réellement obtenue au moment du pari. La marge des bookmakers est incluse dans ces cotes : un ROI négatif est l\u2019attente normale.',
    bases: { consensus: fromConsensus, enregistree: staked - fromConsensus },
    version: configurationVersion(o),
  };
}

/* ---------- Projections HTTP pour l'app (payload allégé) ----------
 * L'API complète reste la référence analytique ; l'interface ne lit qu'un
 * sous-ensemble. Ces projections évitent de télécharger et parser, à chaque
 * écran, des champs jamais affichés (calibration détaillée, intensité,
 * statut, avertissement ROI répété par cellule). L'IC95 et la marge moyenne
 * restent servis : l'interface les affiche avec chaque taux. Aucun calcul
 * n'est modifié.
 */

const APP_ROI_FIELDS = ['staked', 'profitUnits', 'roiPct'];
const APP_RECENT_FIELDS = ['depuis', 'fin', 'n', 'evaluable', 'hits', 'taux', 'brier', 'ic95'];

function appRoi(roi) {
  if (!roi || typeof roi !== 'object') return roi;
  const out = {};
  for (const key of APP_ROI_FIELDS) if (key in roi) out[key] = roi[key];
  return out;
}

function appRecent(recent) {
  if (!recent || typeof recent !== 'object') return recent;
  const out = {};
  for (const key of APP_RECENT_FIELDS) if (key in recent) out[key] = recent[key];
  return out;
}

function appMarketMetrics(metrics) {
  if (!metrics || typeof metrics !== 'object') return metrics;
  const out = {
    n: metrics.n,
    hits: metrics.hits,
    taux: metrics.taux,
    ic95: metrics.ic95,
    margeMoyennePct: metrics.margeMoyennePct ?? null,
    brier: metrics.brier,
    ...(Number.isFinite(metrics.brier_multiclasse) ? { brier_multiclasse: metrics.brier_multiclasse } : {}),
    ...(Number.isFinite(metrics.logloss) ? { logloss: metrics.logloss } : {}),
    ...(Number.isFinite(metrics.taux_shrink) ? { taux_shrink: metrics.taux_shrink } : {}),
    ...(Array.isArray(metrics.serie) ? { serie: metrics.serie } : {}),
    favorite: metrics.favorite,
    roi_indicatif: appRoi(metrics.roi_indicatif),
  };
  if (metrics.recent) out.recent = appRecent(metrics.recent);
  if (metrics.compte1x2) out.compte1x2 = { ...metrics.compte1x2 };
  return out;
}

/** Performance : seuls les champs lus par l'app (ROI, taux, Brier, effectifs). */
export function projectPerformanceForApp(payload = {}) {
  const parMarche = {};
  for (const [key, metrics] of Object.entries(payload.par_marche || {})) {
    parMarche[key] = appMarketMetrics(metrics);
  }
  const parLigue = {};
  for (const [key, metrics] of Object.entries(payload.par_ligue || {})) {
    parLigue[key] = appMarketMetrics(metrics);
  }
  const parZone = {};
  for (const [key, metrics] of Object.entries(payload.par_zone || {})) {
    parZone[key] = appMarketMetrics(metrics);
  }
  const cells = Array.isArray(payload.par_ligue_et_marche?.cells)
    ? payload.par_ligue_et_marche.cells.map((cell) => ({
        market: cell.market,
        league: cell.league,
        n: cell.n,
        hits: cell.hits,
        taux: cell.taux,
        ic95: cell.ic95,
        margeMoyennePct: cell.margeMoyennePct ?? null,
        brier: cell.brier,
        ...(Number.isFinite(cell.brier_multiclasse) ? { brier_multiclasse: cell.brier_multiclasse } : {}),
        ...(Number.isFinite(cell.logloss) ? { logloss: cell.logloss } : {}),
        ...(Number.isFinite(cell.taux_shrink) ? { taux_shrink: cell.taux_shrink } : {}),
        ...(Number.isFinite(cell.qValue) ? { qValue: cell.qValue, significant: cell.significant === true } : {}),
        ...(Array.isArray(cell.serie) ? { serie: cell.serie } : {}),
        favorite: cell.favorite,
        roi_indicatif: appRoi(cell.roi_indicatif),
      }))
    : [];
  return {
    ok: payload.ok,
    version: payload.version,
    n_observations: payload.n_observations,
    par_marche: parMarche,
    par_ligue: parLigue,
    par_zone: parZone,
    par_ligue_et_marche: {
      version: payload.par_ligue_et_marche?.version,
      minLeagueN: payload.par_ligue_et_marche?.minLeagueN,
      testsExplored: payload.par_ligue_et_marche?.testsExplored,
      cells,
    },
    roi_indicatif: appRoi(payload.roi_indicatif),
    avertissement: payload.avertissement,
  };
}

function appMarches(marches) {
  const out = {};
  for (const [key, metrics] of Object.entries(marches || {})) {
    if (!metrics || typeof metrics !== 'object') { out[key] = metrics; continue; }
    out[key] = {
      n: metrics.n,
      hits: metrics.hits,
      favorite: metrics.favorite,
      taux: metrics.taux,
      ic95: metrics.ic95,
      margeMoyennePct: metrics.margeMoyennePct ?? null,
      brier: metrics.brier,
      ...(Number.isFinite(metrics.brier_multiclasse) ? { brier_multiclasse: metrics.brier_multiclasse } : {}),
      ...(Number.isFinite(metrics.logloss) ? { logloss: metrics.logloss } : {}),
      ...(Number.isFinite(metrics.taux_shrink) ? { taux_shrink: metrics.taux_shrink } : {}),
      ...(Array.isArray(metrics.serie) ? { serie: metrics.serie } : {}),
      roi_indicatif: appRoi(metrics.roi_indicatif),
    };
  }
  return out;
}

function appConfigurationEntry(entry) {
  return {
    code: entry.code,
    n: entry.n,
    complete: entry.complete,
    blocsConnus: entry.blocsConnus,
    favori_confirmations: entry.favori_confirmations,
    ...(Array.isArray(entry.serie) ? { serie: entry.serie } : {}),
    taux: entry.taux,
    ic95: entry.ic95,
    joues: entry.joues,
    recent: appRecent(entry.recent),
    resultats_verifies: entry.resultats_verifies,
    roi_indicatif: appRoi(entry.roi_indicatif),
    roi_par_ligue: entry.roi_par_ligue,
    par_ligue_marche: entry.par_ligue_marche,
    intensites: entry.intensites,
    marches: appMarches(entry.marches),
    six_marches: entry.six_marches,
    couverture_marches: entry.couverture_marches,
  };
}

/** Configurations/marges : champs affichés uniquement, `marches` réduit. */
export function projectConfigurationsForApp(payload = {}) {
  return {
    ok: payload.ok,
    version: payload.version,
    catalogue: payload.catalogue,
    configurations: (Array.isArray(payload.configurations) ? payload.configurations : []).map(appConfigurationEntry),
    marges: (Array.isArray(payload.marges) ? payload.marges : []).map(appConfigurationEntry),
    filtres: payload.filtres,
  };
}
