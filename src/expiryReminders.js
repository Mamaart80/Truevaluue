// Rappels d'échéance Pro (voir GLOSSARY.md) : J-3, J-1 avant la date
// payée, J-1 avant la fin de la période de grâce. Le canal Telegram est
// utilisé quand le bot connaît le chat de l'abonné ; sinon aucun envoi
// (la bannière in-app, dérivée des mêmes dates, reste affichée).
// Chaque fenêtre n'est marquée envoyée qu'après un envoi réussi, avec
// une clé propre à l'échéance : renouveler (nouvelle expires_at) rouvre
// les fenêtres, un tick pendant les heures calmes retente plus tard.

import { DAY_MS, PRO_GRACE_MS } from './nowpayments.js';

const DAY_FMT = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' });

function fmtDate(ms) {
  try {
    return DAY_FMT.format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

// Fenêtre due à `now` pour un abonnement, ou null. Une seule fenêtre à
// la fois : la plus urgente (un tick qui n'a rien envoyé pendant J-3 ne
// rattrape pas J-3 en plus de J-1).
export function dueExpiryWindow(subscription, now = Date.now()) {
  if (!subscription || subscription.status !== 'active') return null;
  const expiry = Date.parse(subscription.expires_at || '');
  if (!Number.isFinite(expiry)) return null;
  if (now >= expiry - DAY_MS && now < expiry) return 'j1';
  if (now >= expiry - 3 * DAY_MS && now < expiry) return 'j3';
  if (now >= expiry + 2 * DAY_MS && now < expiry + PRO_GRACE_MS) return 'grace-j1';
  return null;
}

export function expiryReminderText(windowKey, subscription) {
  const expiry = Date.parse(subscription?.expires_at || '');
  if (!Number.isFinite(expiry)) return '';
  const expiryDate = fmtDate(expiry);
  if (windowKey === 'grace-j1') {
    return `Votre accès Pro se termine demain (${fmtDate(expiry + PRO_GRACE_MS)}), après la période de grâce. Renouvelez votre abonnement pour conserver vos suivis et vos alertes.`;
  }
  if (windowKey === 'j1') {
    return `Votre accès Pro expire demain (${expiryDate}). Renouvelez-le avant cette date pour conserver vos suivis et vos alertes, sans interruption (grâce de 3 jours incluse).`;
  }
  return `Votre accès Pro expire le ${expiryDate} (dans 3 jours). Renouvelez-le avant cette date pour conserver vos suivis et vos alertes, sans interruption (grâce de 3 jours incluse).`;
}

// sendToUser(userId, text) -> {ok, reason?} : Telegram si chat connu
// (raison 'chat inconnu' = canal in-app seul), sinon reporté sans marque
// (heures calmes, échec d'envoi) pour retenter au tick suivant.
// getMarker/claimMarker : réglages persistés (claimSettingOnce).
export async function sendDueExpiryReminders({
  subscriptions = [],
  now = Date.now(),
  getMarker = () => null,
  claimMarker = () => false,
  sendToUser = async () => ({ ok: false, reason: 'chat inconnu' }),
} = {}) {
  const results = [];
  for (const subscription of subscriptions || []) {
    const userId = String(subscription?.telegram_user_id || subscription?.telegramUserId || '');
    const windowKey = dueExpiryWindow(subscription, now);
    if (!userId || !windowKey) continue;
    const marker = `expiry_reminder:${userId}:${subscription.expires_at}:${windowKey}`;
    if (getMarker(marker)) {
      results.push({ userId, window: windowKey, action: 'deja_envoye' });
      continue;
    }
    const res = await sendToUser(userId, expiryReminderText(windowKey, subscription)).catch(() => ({ ok: false, reason: 'erreur_envoi' }));
    if (res?.ok) {
      claimMarker(marker, new Date(now).toISOString());
      results.push({ userId, window: windowKey, action: 'telegram' });
    } else if (res?.reason === 'chat inconnu') {
      results.push({ userId, window: windowKey, action: 'in_app', reason: res.reason });
    } else {
      results.push({ userId, window: windowKey, action: 'reporte', reason: res?.reason || 'erreur_envoi' });
    }
  }
  return results;
}
