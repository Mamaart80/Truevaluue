// Santé de la collecte : décide quelles alertes admin partirent, une fois
// par épisode, sans spam. Fonction pure : l'état d'entrée/sortie est JSON
// (persisté côté serveur dans les réglages), les envois se font à l'appelant.

export const OUTAGE_THRESHOLD_MS = 2 * 3600_000;

function fmtDuration(ms) {
  const h = Math.round((ms / 3600_000) * 10) / 10;
  return `${String(h).replace('.', ',')} h`;
}

function fmtUntil(iso) {
  const d = new Date(iso || '');
  return Number.isFinite(d.getTime())
    ? d.toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
    : 'bientôt';
}

/**
 * @param {object} input
 * @param {object|null} input.status statut source ({active, blocked, blockedUntil, lastStatus})
 * @param {object|null} input.run issue du passage ({attempted, success, disabled})
 * @param {number} input.nowMs horloge (injectée pour les tests)
 * @param {object|null} input.state état persisté de l'épisode précédent
 * @returns {{alerts: Array<{kind: string, text: string}>, state: object}}
 */
export function evaluateCollectionHealth({ status = null, run = null, nowMs = Date.now(), state = null } = {}) {
  const s = state && typeof state === 'object' ? { ...state } : {};
  const alerts = [];

  const disabled = status ? status.active === false : Boolean(run?.disabled);
  if (disabled) {
    if (!s.disabledAlerted) {
      alerts.push({
        kind: 'disabled',
        text: 'Collecte désactivée (configuration) : aucune donnée nouvelle n’est collectée. Vérifiez la configuration de la source sur le serveur.',
      });
      s.disabledAlerted = true;
    }
  } else if (s.disabledAlerted) {
    s.disabledAlerted = false;
  }

  const blocked = Boolean(status?.blocked);
  const blockedKey = blocked ? String(status.blockedUntil || 'blocked') : null;
  if (blocked && s.blockedKey !== blockedKey) {
    alerts.push({
      kind: 'blocked',
      text: `Collecte interrompue (blocage anti-abus${status.lastStatus ? `, statut ${status.lastStatus}` : ''}) — reprise prévue ${fmtUntil(status.blockedUntil)}. Aucune donnée nouvelle pendant ce délai.`,
    });
    s.blockedKey = blockedKey;
    s.blockedAlerted = true;
  }

  if (run?.success) {
    if (s.outageAlerted || s.blockedAlerted) {
      alerts.push({ kind: 'recovered', text: 'Collecte rétablie : les données fraîches repartent.' });
    }
    s.failingSince = null;
    s.outageAlerted = false;
    s.blockedAlerted = false;
    s.blockedKey = null;
    s.lastSuccessAt = new Date(nowMs).toISOString();
  } else if (run?.attempted) {
    if (!s.failingSince) s.failingSince = new Date(nowMs).toISOString();
    const since = Date.parse(s.failingSince);
    if (Number.isFinite(since) && nowMs - since >= OUTAGE_THRESHOLD_MS && !s.outageAlerted) {
      alerts.push({
        kind: 'outage',
        text: `Aucune donnée collectée depuis ${fmtDuration(nowMs - since)} : la source semble en panne ou inaccessible. Vérifiez le panneau admin de Mon espace.`,
      });
      s.outageAlerted = true;
    }
  }

  return { alerts, state: s };
}

// Annule la marque « alertée » d'un type d'alerte dont l'envoi a échoué :
// l'état ne doit être persisté qu'après livraison, sinon un échec
// transitoire Telegram perd l'alerte pour tout l'épisode.
export function revertUndeliveredAlert(state, kind) {
  const s = state && typeof state === 'object' ? { ...state } : {};
  if (kind === 'disabled') s.disabledAlerted = false;
  else if (kind === 'blocked') { s.blockedKey = null; s.blockedAlerted = false; }
  else if (kind === 'outage') s.outageAlerted = false;
  else if (kind === 'recovered') { s.outageAlerted = true; s.blockedAlerted = true; }
  return s;
}
