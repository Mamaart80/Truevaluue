// Compteurs d'usage agrégés, côté serveur uniquement (aucun tiers,
// aucun identifiant nouveau : des totaux et des paquets journaliers).
// Objectif JTBD : distinguer le Big Hire (première authentification)
// du Little Hire (retours, suivis configurés, alertes délivrées)
// sans instrumenter le navigateur anonyme.

export const USAGE_COUNTERS_KEY = 'usage_counters';
const RETENTION_DAYS = 90;

function dayKey(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function dayMinus(nowMs, days) {
  return new Date(nowMs - days * 86_400_000).toISOString().slice(0, 10);
}

export function parseUsageCounters(raw) {
  const empty = { total: {}, days: {} };
  if (typeof raw !== 'string' || !raw.trim()) return empty;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return empty;
    const cleanCounts = (o) => {
      const out = {};
      if (o && typeof o === 'object') {
        for (const [k, v] of Object.entries(o)) {
          const n = Number(v);
          if (k && Number.isFinite(n) && n > 0) out[k] = n;
        }
      }
      return out;
    };
    const days = {};
    if (parsed.days && typeof parsed.days === 'object') {
      for (const [d, counts] of Object.entries(parsed.days)) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(d)) days[d] = cleanCounts(counts);
      }
    }
    return { total: cleanCounts(parsed.total), days };
  } catch {
    return empty;
  }
}

// Retourne un nouvel objet compteurs (l'entrée, objet ou JSON, n'est pas mutée).
export function bumpUsageCounters(raw, event, { nowMs = Date.now(), by = 1 } = {}) {
  const counters = typeof raw === 'string' || raw == null ? parseUsageCounters(raw) : parseUsageCounters(JSON.stringify(raw));
  const name = typeof event === 'string' ? event.trim().slice(0, 40) : '';
  const amount = Number.isFinite(by) && by > 0 ? Math.trunc(by) : 0;
  if (!name || !amount) return counters;
  counters.total[name] = (counters.total[name] || 0) + amount;
  const today = dayKey(nowMs);
  counters.days[today] = counters.days[today] || {};
  counters.days[today][name] = (counters.days[today][name] || 0) + amount;
  const cutoff = dayMinus(nowMs, RETENTION_DAYS);
  for (const d of Object.keys(counters.days)) {
    if (d < cutoff) delete counters.days[d];
  }
  return counters;
}

export function serializeUsageCounters(counters) {
  return JSON.stringify(parseUsageCounters(JSON.stringify(counters || {})));
}

// Résumé public (aucun identifiant, uniquement des totaux agrégés) pour
// afficher une preuve d'usage réelle : ouvertures Telegram et alertes
// envoyées. Jamais de chiffre inventé : zéro reste zéro.
export function publicUsageSummary(raw) {
  const total = parseUsageCounters(raw).total;
  return {
    telegram_opens: Number(total.auth_ok) || 0,
    alerts_sent: Number(total.alert_sent) || 0,
  };
}

// Lecture-modification-écriture sur un magasin settings (CalibrationStore
// côté Express, MiniSettings côté Worker — même interface get/setSetting).
// Best-effort : un compteur ne doit jamais casser le handler métier.
export function bumpUsageSetting(store, event, opts = {}) {
  try {
    if (!store?.getSetting || !store?.setSetting) return;
    const next = bumpUsageCounters(store.getSetting(USAGE_COUNTERS_KEY), event, opts);
    store.setSetting(USAGE_COUNTERS_KEY, serializeUsageCounters(next));
  } catch {
    // Compteur perdu plutôt qu'une erreur propagée.
  }
}
