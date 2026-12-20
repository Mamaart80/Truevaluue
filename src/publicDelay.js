// Accès public aux données Observable : un visiteur sans abonnement Pro
// voit les observations dont le coup d'envoi date d'au moins 48 h. Les
// données plus récentes, les matchs à venir et les alertes restent réservés
// aux abonnés Pro (et à l'admin). Aucune valeur n'est inventée : une
// observation sans date lisible n'est jamais visible publiquement.

export const PUBLIC_DELAY_HOURS = 48;
export const PUBLIC_DELAY_MS = PUBLIC_DELAY_HOURS * 3600_000;

// Coup d'envoi d'une observation en ms epoch. Une date seule (sans heure)
// reste prudente : le match est compté à la fin du jour UTC, comme pour
// matchPhase().
export function observationStart(obs) {
  const raw = String(obs?.date || '');
  if (!raw) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return Date.parse(`${raw}T23:59:59.999Z`);
  return Date.parse(raw);
}

// Date limite (inclusive) : tout match commencé avant cette limite est
// visible publiquement.
export function publicCutoff(now = Date.now()) {
  return new Date(now - PUBLIC_DELAY_MS);
}

export function isPubliclyVisible(obs, now = Date.now()) {
  const start = observationStart(obs);
  return Number.isFinite(start) && start <= now - PUBLIC_DELAY_MS;
}

export function delayedMeta(now = Date.now(), extra = {}) {
  return {
    actif: true,
    heures: PUBLIC_DELAY_HOURS,
    visible_jusqua: publicCutoff(now).toISOString(),
    ...extra,
  };
}
