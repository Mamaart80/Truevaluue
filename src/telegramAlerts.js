// Alertes Telegram — module reconstruit de zéro.
//
// Responsabilités (une seule porte d'entrée, petit contrat) :
//   - commandes bot : /start (lie le chat, n'active pas), /alertes (lie +
//     active), /stop (désabonne immédiatement) ;
//   - abonnements et règles par abonné, validés et bornés côté serveur ;
//   - envoi des nouveautés Observatoire par tick, filtrées par les suivis
//     synchronisés depuis la Mini App ;
//   - anti-spam : une fois par (abonné, fixture) — bucket du jour du
//     match — plafond quotidien,
//     heures calmes par fuseau, budget de tentatives par tick ;
//   - persistance dans le CalibrationStore (clé telegram_alerts_state),
//     flush par l'appelant (worker/server) avant retour HTTP.
//
// Invariants conservés :
//   - le chat_id ne vient QUE d'une commande reçue par le bot (msg.chat.id),
//     jamais du client Mini App ;
//   - aucun langage de promesse de gain (18+, analyse statistique) ;
//   - un échec 403/400 Telegram désactive l'abonné sans bloquer les autres ;
//   - la sauvegarde d'un tick ne réécrase jamais un /stop du webhook.
//
// Le format d'état persisté est inchangé : les abonnements existants
// survivent à la reconstruction.

export const ALERT_RULE_DEFAULTS = Object.freeze({
  dailyCap: 10,
  quietHours: false,
  observatoire: true,
  onlyFollowedObservatoire: false,
  followedObservatoire: [],
});

const STATE_KEY = 'telegram_alerts_state';
const MAX_FOLLOWS = 100;
const MAX_CANDIDATES = 100;
const FRESH_WINDOW_MS = 6 * 3_600_000;

const STR = {
  fr: {
    disclaimer: '18+ · Outil d’analyse statistique, aucun gain garanti.',
    stopHint: 'Répondez /stop pour couper les alertes.',
    labTitle: 'Observatoire',
    favorite: 'Favori',
    start: (d) => `Truevalue · ${d}\nUtilise /alertes pour activer les alertes, /stop pour les couper.`,
    activated: (r, d) => `Alertes activées : nouveautés Observatoire fortes, matchs à venir. Plafond ${r.dailyCap}/jour. ${d}`,
    test: 'Message test : vos alertes Truevalue fonctionnent.',
    deactivated: (d) => `Alertes désactivées immédiatement. ${d}`,
    menuTitle: '🔔 Truevalue · Alertes',
    welcome: 'Bienvenue ! Gérez vos alertes avec les boutons ci-dessous : activation, suivis, réglages.',
    statusOn: '✅ <b>Alertes activées</b> — nouveautés Observatoire',
    statusOff: '⏸️ <b>Alertes coupées</b>',
    capLine: (n) => `Plafond : ${n}/jour`,
    followsLine: (n) => `Suivis : ${n}`,
    lastAlertLine: (label) => `Dernière alerte : ${label}`,
    lastNone: 'aucune pour le moment',
    btnActivate: '✅ Activer les alertes',
    btnDeactivate: '⛔ Couper les alertes',
    btnFollows: (n) => `📋 Mes suivis (${n})`,
    btnSettings: '⚙️ Réglages',
    btnTest: '✉️ Message test',
    btnBackMenu: '⬅️ Menu',
    btnBackList: '⬅️ Mes suivis',
    btnRemove: '🗑 Retirer ce suivi',
    btnConfirmRemove: '✅ Oui, retirer',
    btnCancel: 'Annuler',
    btnOpenApp: '📱 Ouvrir la Mini App',
    followsTitle: '📋 <b>Mes suivis</b>',
    followsIntro: 'Touchez un suivi pour le détail.',
    followsEmpty: 'Aucun suivi pour le moment.\nCréez vos périmètres (configuration, marché, ligue, zone) dans la Mini App.',
    followTitle: '📋 <b>Suivi</b>',
    scopeConfig: 'Configuration',
    scopeMarket: 'Marché',
    scopeLeague: 'Ligue',
    scopeZone: 'Zone',
    intensityMin: 'Intensité minimale',
    intensityAll: 'Forte et +',
    intensityMid: 'Modérée et +',
    intensityLow: 'Faible et +',
    confirmRemoveQ: 'Retirer ce suivi ?',
    settingsTitle: '⚙️ <b>Réglages</b>',
    setOnly: 'Uniquement mes suivis',
    setObs: 'Nouveautés Observatoire',
    setQuiet: 'Heures calmes (22h–8h)',
    setCap: (n) => `Plafond quotidien : ${n}/jour`,
    toastEnabled: 'Alertes activées',
    toastDisabled: 'Alertes coupées',
    toastTestSent: 'Message test envoyé',
    toastRemoved: 'Suivi retiré',
    toastExpired: 'Bouton expiré — rouvrez le menu',
    toastNoChat: 'Chat inconnu ou alertes inactives',
    statsTitle: 'Statistiques',
    statsConfig: (taux, n, brier) => `Configuration : taux ${taux} % (${n === 1 ? '1 joué' : `${n} joués`}) · Brier ${brier}`,
    statsLeague: (taux, n) => `Ligue : taux ${taux} % (${n === 1 ? '1 joué' : `${n} joués`})`,
    statsMarketHist: (label, taux, n) => `Marché ${label} : taux ${taux} % (${n === 1 ? '1 joué' : `${n} joués`})`,
    bestMarket: (label, roi, staked) => `Meilleur marché (config) : ${label} ${roi} % (${staked} paris cotés)`,
    marketsLine: (parts) => `Marchés : ${parts}`,
    concordanceLine: (c, n, x) => `Concordance : ${c} convergence${c > 1 ? 's' : ''} · ${n} neutre${n > 1 ? 's' : ''} · ${x} contradiction${x > 1 ? 's' : ''}`,
    intensityLine: (label) => `Intensité : ${label}`,
    intensityWord: (v) => ({ faible: 'faible', moderee: 'modérée', forte: 'forte', extreme: 'extrême', equilibre: 'équilibrée' }[v] || String(v || '—')),
  },
  en: {
    disclaimer: '18+ · Statistical analysis tool, no guaranteed gains.',
    stopHint: 'Reply /stop to turn off alerts.',
    labTitle: 'Observatoire',
    favorite: 'Favourite',
    start: (d) => `Truevalue · ${d}\nUse /alertes to enable alerts, /stop to turn them off.`,
    activated: (r, d) => `Alerts enabled: strong Observatoire novelties, upcoming matches. Cap ${r.dailyCap}/day. ${d}`,
    test: 'Test message: your Truevalue alerts work.',
    deactivated: (d) => `Alerts turned off immediately. ${d}`,
    menuTitle: '🔔 Truevalue · Alerts',
    welcome: 'Welcome! Manage your alerts with the buttons below: activation, follows, settings.',
    statusOn: '✅ <b>Alerts enabled</b> — Observatoire news',
    statusOff: '⏸️ <b>Alerts off</b>',
    capLine: (n) => `Cap: ${n}/day`,
    followsLine: (n) => `Follows: ${n}`,
    lastAlertLine: (label) => `Last alert: ${label}`,
    lastNone: 'none yet',
    btnActivate: '✅ Enable alerts',
    btnDeactivate: '⛔ Turn alerts off',
    btnFollows: (n) => `📋 My follows (${n})`,
    btnSettings: '⚙️ Settings',
    btnTest: '✉️ Test message',
    btnBackMenu: '⬅️ Menu',
    btnBackList: '⬅️ My follows',
    btnRemove: '🗑 Remove this follow',
    btnConfirmRemove: '✅ Yes, remove',
    btnCancel: 'Cancel',
    btnOpenApp: '📱 Open the Mini App',
    followsTitle: '📋 <b>My follows</b>',
    followsIntro: 'Tap a follow for details.',
    followsEmpty: 'No follows yet.\nCreate your scopes (configuration, market, league, zone) in the Mini App.',
    followTitle: '📋 <b>Follow</b>',
    scopeConfig: 'Configuration',
    scopeMarket: 'Market',
    scopeLeague: 'League',
    scopeZone: 'Zone',
    intensityMin: 'Minimum intensity',
    intensityAll: 'Strong and +',
    intensityMid: 'Moderate and +',
    intensityLow: 'Weak and +',
    confirmRemoveQ: 'Remove this follow?',
    settingsTitle: '⚙️ <b>Settings</b>',
    setOnly: 'Only my follows',
    setObs: 'Observatoire news',
    setQuiet: 'Quiet hours (10pm–8am)',
    setCap: (n) => `Daily cap: ${n}/day`,
    toastEnabled: 'Alerts enabled',
    toastDisabled: 'Alerts off',
    toastTestSent: 'Test message sent',
    toastRemoved: 'Follow removed',
    toastExpired: 'Button expired — reopen the menu',
    toastNoChat: 'Unknown chat or alerts inactive',
    statsTitle: 'Statistics',
    statsConfig: (taux, n, brier) => `Configuration: ${taux}% rate (${n} played) · Brier ${brier}`,
    statsLeague: (taux, n) => `League: ${taux}% rate (${n} played)`,
    statsMarketHist: (label, taux, n) => `Market ${label}: ${taux}% rate (${n} played)`,
    bestMarket: (label, roi, staked) => `Best market (config): ${label} ${roi}% (${staked} bets)`,
    marketsLine: (parts) => `Markets: ${parts}`,
    concordanceLine: (c, n, x) => `Concordance: ${c} agreement${c === 1 ? '' : 's'} · ${n} neutral${n === 1 ? '' : 's'} · ${x} contradiction${x === 1 ? '' : 's'}`,
    intensityLine: (label) => `Intensity: ${label}`,
    intensityWord: (v) => ({ faible: 'weak', moderee: 'moderate', forte: 'strong', extreme: 'extreme', equilibre: 'balanced' }[v] || String(v || '—')),
  },
  es: {
    disclaimer: '18+ · Herramienta de análisis estadístico, sin ganancias garantizadas.',
    stopHint: 'Responda /stop para detener las alertas.',
    labTitle: 'Observatorio',
    favorite: 'Favorito',
    start: (d) => `Truevalue · ${d}\nUse /alertes para activar las alertas, /stop para detenerlas.`,
    activated: (r, d) => `Alertas activadas: novedades fuertes del Observatorio, partidos próximos. Límite ${r.dailyCap}/día. ${d}`,
    test: 'Mensaje de prueba: tus alertas de Truevalue funcionan.',
    deactivated: (d) => `Alertas desactivadas inmediatamente. ${d}`,
    menuTitle: '🔔 Truevalue · Alertas',
    welcome: '¡Bienvenido! Gestiona tus alertas con los botones: activación, seguimientos, ajustes.',
    statusOn: '✅ <b>Alertas activadas</b> — novedades del Observatorio',
    statusOff: '⏸️ <b>Alertas desactivadas</b>',
    capLine: (n) => `Límite: ${n}/día`,
    followsLine: (n) => `Seguimientos: ${n}`,
    lastAlertLine: (label) => `Última alerta: ${label}`,
    lastNone: 'ninguna por ahora',
    btnActivate: '✅ Activar alertas',
    btnDeactivate: '⛔ Desactivar alertas',
    btnFollows: (n) => `📋 Mis seguimientos (${n})`,
    btnSettings: '⚙️ Ajustes',
    btnTest: '✉️ Mensaje de prueba',
    btnBackMenu: '⬅️ Menú',
    btnBackList: '⬅️ Mis seguimientos',
    btnRemove: '🗑 Eliminar este seguimiento',
    btnConfirmRemove: '✅ Sí, eliminar',
    btnCancel: 'Cancelar',
    btnOpenApp: '📱 Abrir la Mini App',
    followsTitle: '📋 <b>Mis seguimientos</b>',
    followsIntro: 'Toca un seguimiento para ver el detalle.',
    followsEmpty: 'Aún no hay seguimientos.\nCrea tus ámbitos (configuración, mercado, liga, zona) en la Mini App.',
    followTitle: '📋 <b>Seguimiento</b>',
    scopeConfig: 'Configuración',
    scopeMarket: 'Mercado',
    scopeLeague: 'Liga',
    scopeZone: 'Zona',
    intensityMin: 'Intensidad mínima',
    intensityAll: 'Fuerte y +',
    intensityMid: 'Moderada y +',
    intensityLow: 'Débil y +',
    confirmRemoveQ: '¿Eliminar este seguimiento?',
    settingsTitle: '⚙️ <b>Ajustes</b>',
    setOnly: 'Solo mis seguimientos',
    setObs: 'Novedades del Observatorio',
    setQuiet: 'Horas tranquilas (22h–8h)',
    setCap: (n) => `Límite diario: ${n}/día`,
    toastEnabled: 'Alertas activadas',
    toastDisabled: 'Alertas desactivadas',
    toastTestSent: 'Mensaje de prueba enviado',
    toastRemoved: 'Seguimiento eliminado',
    toastExpired: 'Botón caducado — abre el menú',
    toastNoChat: 'Chat desconocido o alertas inactivas',
    statsTitle: 'Estadísticas',
    statsConfig: (taux, n, brier) => `Configuración: tasa ${taux} % (${n} jugados) · Brier ${brier}`,
    statsLeague: (taux, n) => `Liga: tasa ${taux} % (${n} jugados)`,
    statsMarketHist: (label, taux, n) => `Mercado ${label}: tasa ${taux} % (${n} jugados)`,
    bestMarket: (label, roi, staked) => `Mejor mercado (configuración): ${label} ${roi} % (${staked} apuestas)`,
    marketsLine: (parts) => `Mercados: ${parts}`,
    concordanceLine: (c, n, x) => `Concordancia: ${c} convergencia${c === 1 ? '' : 's'} · ${n} neutra${n === 1 ? '' : 's'} · ${x} contradicción${x === 1 ? '' : 'es'}`,
    intensityLine: (label) => `Intensidad: ${label}`,
    intensityWord: (v) => ({ faible: 'débil', moderee: 'moderada', forte: 'fuerte', extreme: 'extrema', equilibre: 'equilibrada' }[v] || String(v || '—')),
  },
  ru: {
    disclaimer: '18+ · Инструмент статистического анализа, без гарантии выигрыша.',
    stopHint: 'Ответьте /stop, чтобы отключить оповещения.',
    labTitle: 'Обсерватория',
    favorite: 'Фаворит',
    start: (d) => `Truevalue · ${d}\nИспользуйте /alertes, чтобы включить оповещения, /stop — чтобы отключить.`,
    activated: (r, d) => `Оповещения включены: сильные новинки Обсерватории, предстоящие матчи. Лимит ${r.dailyCap} в день. ${d}`,
    test: 'Тестовое сообщение: оповещения Truevalue работают.',
    deactivated: (d) => `Оповещения немедленно отключены. ${d}`,
    menuTitle: '🔔 Truevalue · Оповещения',
    welcome: 'Добро пожаловать! Управляйте оповещениями кнопками ниже: включение, подписки, настройки.',
    statusOn: '✅ <b>Оповещения включены</b> — новости Обсерватории',
    statusOff: '⏸️ <b>Оповещения выключены</b>',
    capLine: (n) => `Лимит: ${n}/день`,
    followsLine: (n) => `Подписки: ${n}`,
    lastAlertLine: (label) => `Последнее оповещение: ${label}`,
    lastNone: 'пока нет',
    btnActivate: '✅ Включить оповещения',
    btnDeactivate: '⛔ Выключить оповещения',
    btnFollows: (n) => `📋 Мои подписки (${n})`,
    btnSettings: '⚙️ Настройки',
    btnTest: '✉️ Тестовое сообщение',
    btnBackMenu: '⬅️ Меню',
    btnBackList: '⬅️ Мои подписки',
    btnRemove: '🗑 Убрать эту подписку',
    btnConfirmRemove: '✅ Да, убрать',
    btnCancel: 'Отмена',
    btnOpenApp: '📱 Открыть Mini App',
    followsTitle: '📋 <b>Мои подписки</b>',
    followsIntro: 'Нажмите подписку для деталей.',
    followsEmpty: 'Подписок пока нет.\nСоздайте свои области (конфигурация, рынок, лига, зона) в Mini App.',
    followTitle: '📋 <b>Подписка</b>',
    scopeConfig: 'Конфигурация',
    scopeMarket: 'Рынок',
    scopeLeague: 'Лига',
    scopeZone: 'Зона',
    intensityMin: 'Минимальная интенсивность',
    intensityAll: 'Сильная и +',
    intensityMid: 'Умеренная и +',
    intensityLow: 'Слабая и +',
    confirmRemoveQ: 'Убрать эту подписку?',
    settingsTitle: '⚙️ <b>Настройки</b>',
    setOnly: 'Только мои подписки',
    setObs: 'Новости Обсерватории',
    setQuiet: 'Тихие часы (22:00–08:00)',
    setCap: (n) => `Дневной лимит: ${n}/день`,
    toastEnabled: 'Оповещения включены',
    toastDisabled: 'Оповещения выключены',
    toastTestSent: 'Тестовое сообщение отправлено',
    toastRemoved: 'Подписка убрана',
    toastExpired: 'Кнопка устарела — откройте меню',
    toastNoChat: 'Чат неизвестен или оповещения выключены',
    statsTitle: 'Статистика',
    statsConfig: (taux, n, brier) => `Конфигурация: ${taux} % (сыграно: ${n}) · Brier ${brier}`,
    statsLeague: (taux, n) => `Лига: ${taux} % (сыграно: ${n})`,
    statsMarketHist: (label, taux, n) => `Рынок ${label}: ${taux} % (сыграно: ${n})`,
    bestMarket: (label, roi, staked) => `Лучший рынок (конфигурация): ${label} ${roi} % (${staked} ставок)`,
    marketsLine: (parts) => `Рынки: ${parts}`,
    concordanceLine: (c, n, x) => `Согласованность: конвергенций ${c} · нейтральных ${n} · противоречий ${x}`,
    intensityLine: (label) => `Интенсивность: ${label}`,
    intensityWord: (v) => ({ faible: 'слабая', moderee: 'умеренная', forte: 'сильная', extreme: 'экстремальная', equilibre: 'сбалансированная' }[v] || String(v || '—')),
  },
};

export function sanitizeLang(lang) {
  const l = String(lang || '').toLowerCase().slice(0, 2);
  return STR[l] ? l : null;
}

const numIn = (v, min, max) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

const strField = (v, max) => {
  const s = typeof v === 'string' ? v.trim().slice(0, max) : '';
  return s || null;
};

/**
 * Valide et borne les règles d'alerte reçues (client ou configuration).
 * Toute valeur hors bornes ou d'un mauvais type est ignorée au profit de
 * la base : un réglage client ne peut jamais désactiver le plafond
 * quotidien ni élargir les seuils au-delà des bornes.
 */
export function sanitizeRules(input, base = ALERT_RULE_DEFAULTS) {
  const out = { ...base };
  if (!input || typeof input !== 'object') return out;
  const cap = numIn(input.dailyCap, 0, 1000);
  if (cap !== null) out.dailyCap = Math.trunc(cap);
  if (typeof input.quietHours === 'boolean') out.quietHours = input.quietHours;
  if (typeof input.observatoire === 'boolean') out.observatoire = input.observatoire;
  if (typeof input.onlyFollowedObservatoire === 'boolean') out.onlyFollowedObservatoire = input.onlyFollowedObservatoire;
  if (Array.isArray(input.followedObservatoire)) {
    const list = [];
    for (const f of input.followedObservatoire) {
      if (!f || typeof f !== 'object') continue;
      const item = {
        cfg: strField(f.cfg, 40),
        mk: strField(f.mk, 60),
        lg: strField(f.lg, 120),
        zone: strField(f.zone, 60),
        min: ['all', 'mid', 'high', 'low'].includes(f.min) ? f.min : 'all',
      };
      if (item.cfg || item.mk || item.lg || item.zone) list.push(item);
      if (list.length >= MAX_FOLLOWS) break;
    }
    out.followedObservatoire = list;
  }
  return out;
}

function dateKey(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

// Jour calendaire dans le fuseau configuringé des heures calmes : le
// plafond quotidien se réinitialise à minuit heure locale, pas UTC.
function dayKeyInTz(nowMs, tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date(nowMs));
    const get = (type) => parts.find((p) => p.type === type)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return dateKey(nowMs);
  }
}

function esc(text) {
  return String(text ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

const INTENSITY_LEVEL = { equilibre: 0, faible: 1, moderee: 2, forte: 3, extreme: 4 };

const MARKET_LABELS = Object.freeze({
  '1x2': 'Résultat', btts: 'BTTS', 'half-time': 'Mi-temps',
  'over-under-1-5': 'Buts 1,5', 'over-under-2-5': 'Buts 2,5', 'over-under-3-5': 'Buts 3,5',
  'half-full-time': 'Mi-temps / fin',
  'correct-score': 'Score exact',
});
const LOCALES = Object.freeze({ fr: 'fr-FR', en: 'en-GB', es: 'es-ES', ru: 'ru-RU' });

const ALERT_MARKETS = ['1x2', 'btts', 'half-time', 'over-under-1-5', 'over-under-2-5', 'over-under-3-5', 'half-full-time', 'correct-score'];
const ALERT_MARKET_SHORT = Object.freeze({
  '1x2': '1X2', btts: 'BTTS', 'half-time': 'MT', 'over-under-1-5': '+1,5', 'over-under-2-5': '+2,5', 'over-under-3-5': '+3,5',
  'half-full-time': 'MT/FT',
  'correct-score': 'Score exact',
});

const alertScore = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));

function alertOutcomeLabel(marketKey, obs) {
  const r = obs?.results || {};
  const hs = alertScore(r.homeScore); const as = alertScore(r.awayScore);
  if (hs === null || as === null) return null;
  if (marketKey === '1x2') return hs > as ? '1' : hs < as ? '2' : 'X';
  if (marketKey === 'btts') return hs > 0 && as > 0 ? 'Oui' : 'Non';
  if (marketKey === 'half-time') {
    const hh = alertScore(r.homeHt); const ah = alertScore(r.awayHt);
    if (hh === null || ah === null) return null;
    return hh > ah ? '1' : hh < ah ? '2' : 'X';
  }
  if (marketKey === 'half-full-time') {
    const hh = alertScore(r.homeHt); const ah = alertScore(r.awayHt);
    if (hh === null || ah === null) return null;
    const ht = hh > ah ? '1' : hh < ah ? '2' : 'X';
    const ft = hs > as ? '1' : hs < as ? '2' : 'X';
    return `${ht}/${ft}`;
  }
  if (marketKey === 'correct-score') return `${hs}:${as}`;
  const threshold = marketKey === 'over-under-1-5' ? 1.5 : marketKey === 'over-under-2-5' ? 2.5 : 3.5;
  return hs + as > threshold ? 'Over' : 'Under';
}

function alertFavorite(sides) {
  let best = null;
  for (const s of sides || []) {
    if (Number.isFinite(s?.probPct) && (!best || s.probPct > best.probPct)) best = s;
  }
  return best;
}

// Agrégats historiques légers pour les messages d'alerte : taux de
// confirmation du favori par configuration et par ligue (1X2, comme les
// fiches), taux par marché, Brier du favori 1X2 et ROI simulé par
// marché de configuration (mise fixe 1 unité sur le favori quand sa
// cote est connue). Pur, un passage sur les observations jouées.
export function aggregateAlertStats(observations = []) {
  const byConfig = {};
  const byLeague = {};
  const byMarket = {};
  for (const obs of observations || []) {
    if (!obs) continue; // scores absents (null) : outcome null par marché, rien compté
    const code = obs.signature?.code || null;
    const league = obs.league || null;
    for (const mk of ALERT_MARKETS) {
      const fav = alertFavorite(obs.markets?.[mk]);
      if (!fav) continue;
      const outcome = alertOutcomeLabel(mk, obs);
      if (!outcome) continue;
      const hit = fav.label === outcome ? 1 : 0;
      const mAgg = byMarket[mk] || (byMarket[mk] = { n: 0, h: 0 });
      mAgg.n += 1; mAgg.h += hit;
      if (code) {
        const c = byConfig[code] || (byConfig[code] = { n: 0, h: 0, brierSum: 0, roiByMarket: {} });
        if (mk === '1x2') {
          const p = fav.probPct / 100;
          c.n += 1; c.h += hit; c.brierSum += (p - hit) * (p - hit);
        }
        const odds = Number(fav.consensusOdds ?? fav.odds?.[0]);
        if (Number.isFinite(odds) && odds > 1) {
          const r = c.roiByMarket[mk] || (c.roiByMarket[mk] = { staked: 0, profit: 0 });
          r.staked += 1; r.profit += hit ? odds - 1 : -1;
        }
      }
      if (league && mk === '1x2') {
        const p = fav.probPct / 100;
        const l = byLeague[league] || (byLeague[league] = { n: 0, h: 0, brierSum: 0 });
        l.n += 1; l.h += hit; l.brierSum += (p - hit) * (p - hit);
      }
    }
  }
  for (const agg of [...Object.values(byConfig), ...Object.values(byLeague)]) {
    agg.brierSum = Math.round((agg.brierSum || 0) * 10000) / 10000;
  }
  for (const c of Object.values(byConfig)) {
    for (const r of Object.values(c.roiByMarket || {})) r.profit = Math.round(r.profit * 100) / 100;
  }
  return { byConfig, byLeague, byMarket };
}

// Motif de signature d'un suivi : « * » est le seul joker (bloc libre
// d'une marge : tous les matchs, quel que soit ce bloc). Le « ? » reste
// exact (bloc non observé), pour ne pas élargir les suivis de
// configurations complètes existants.
export function signatureMatchesPattern(pattern, code) {
  const want = String(pattern || '').split('|').map((part) => part.trim());
  const have = String(code || '').split('|').map((part) => part.trim());
  if (!want.length || want.length !== have.length) return false;
  return want.every((part, idx) => part === '*' || part === have[idx]);
}

export class TelegramAlerts {
  constructor({ cfg = {}, calibration = null, sendMessage = null } = {}) {
    this.cfg = cfg;
    this.calibration = calibration;
    this.rules = sanitizeRules({ dailyCap: cfg.alertDailyCap });
    this.sendMessage = typeof sendMessage === 'function' ? sendMessage : null;
    this._queue = Promise.resolve();
  }

  // Sérialise les ticks entre eux : deux évaluations ne lisent/sauvent
  // jamais l'état en parallèle (doublons d'envoi).
  _exclusive(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.then(() => {}, () => {});
    return run;
  }

  // ---- État persisté ----

  _state() {
    try {
      const raw = this.calibration?.getSetting?.(STATE_KEY);
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (parsed && typeof parsed === 'object') {
        return {
          subs: parsed.subs || {},
          sent: parsed.sent || {},
          daily: parsed.daily || {},
          deferred: parsed.deferred || {},
          retryAfter: parsed.retryAfter || {},
          lastSent: parsed.lastSent || {},
          updates: Array.isArray(parsed.updates) ? parsed.updates : [],
        };
      }
    } catch {
      // État absent ou illisible = état vide, jamais une valeur inventée.
    }
    return { subs: {}, sent: {}, daily: {}, deferred: {}, retryAfter: {}, lastSent: {}, updates: [] };
  }

  _save(state) {
    return Boolean(this.calibration?.setSetting?.(STATE_KEY, JSON.stringify(state)));
  }

  // Purge les journaux des jours anciens (conserve aujourd'hui et hier),
  // les différés de plus de 24 h et les retryAfter expirés.
  _prune(state, nowMs) {
    const cutoff = this._dayKey(nowMs - 86_400_000);
    for (const day of Object.keys(state.sent)) {
      if (day < cutoff) delete state.sent[day];
    }
    for (const key of Object.keys(state.daily)) {
      const day = key.split('|').pop();
      if (day && day < cutoff) delete state.daily[key];
    }
    for (const userId of Object.keys(state.deferred || {})) {
      state.deferred[userId] = state.deferred[userId].filter((e) => nowMs - (e?.ts || 0) < 86_400_000);
      if (!state.deferred[userId].length) delete state.deferred[userId];
    }
    for (const userId of Object.keys(state.retryAfter || {})) {
      if (!(state.retryAfter[userId] > nowMs)) delete state.retryAfter[userId];
    }
    return state;
  }

  /**
   * Persiste les compteurs du tick sans écraser les abonnements modifiés
   * entre-temps par le webhook : on relit l'état frais et on y fusionne
   * sent/daily + les désactivations forcées (403), jamais les subs.
   */
  _persistTick(state, nowMs, deactivated = new Set()) {
    const fresh = this._prune(this._state(), nowMs);
    // Buckets `sent` indexés par jour DU MATCH (pas jour d'envoi) :
    // fusion union de tous les buckets touchés par ce tick.
    for (const [bucket, marks] of Object.entries(state.sent || {})) {
      fresh.sent[bucket] = { ...(fresh.sent[bucket] || {}), ...marks };
    }
    for (const [key, count] of Object.entries(state.daily)) {
      fresh.daily[key] = Math.max(fresh.daily[key] || 0, count);
    }
    // Différés heures calmes : union par (abonné, clé), jamais pour un
    // abonné supprimé entre-temps (webhook /stop).
    // Différés : l'état local fait foi pour les abonnés présents dans
    // state.deferred (une liste vide y signifie « tout a été envoyé »).
    for (const [userId, entries] of Object.entries(state.deferred || {})) {
      if (!fresh.subs[userId]) { delete fresh.deferred[userId]; continue; }
      const deduped = [...new Map((entries || []).filter((e) => e?.key).map((e) => [e.key, e])).values()];
      if (deduped.length) fresh.deferred[userId] = deduped; else delete fresh.deferred[userId];
    }
    for (const [userId, ts] of Object.entries(state.retryAfter || {})) {
      if (!fresh.subs[userId]) continue;
      fresh.retryAfter[userId] = Math.max(fresh.retryAfter[userId] || 0, ts);
    }
    for (const [userId, last] of Object.entries(state.lastSent || {})) {
      const prev = fresh.lastSent[userId];
      if (!prev || String(last?.at || '') > String(prev?.at || '')) fresh.lastSent[userId] = last;
    }
    for (const userId of deactivated) {
      if (fresh.subs[userId]) fresh.subs[userId].actif = false;
      if (state.subs[userId]) state.subs[userId].actif = false;
    }
    this._save(fresh);
    return fresh;
  }

  // ---- Abonnements et règles ----

  rulesFor(sub) {
    return sanitizeRules(sub?.rules, this.rules);
  }

  isQuiet(rules, nowMs = Date.now()) {
    if (!rules?.quietHours) return false;
    const tz = String(this.cfg.alertQuietTz || 'Europe/Paris');
    try {
      const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date(nowMs));
      const hour = Number(parts.find((p) => p.type === 'hour')?.value);
      return hour >= 22 || hour < 8;
    } catch {
      return false;
    }
  }

  getSubscription(userId) {
    const id = String(userId || '');
    return this._state().subs[id] || null;
  }

  _writeSub(id, mutate) {
    const state = this._state();
    const previous = state.subs[id];
    state.subs[id] = {
      created_at: previous?.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
      ...mutate(previous || {}),
    };
    this._save(state);
    return state.subs[id];
  }

  subscribe(userId, chatId = null, rules = {}, lang = null) {
    const id = String(userId || '');
    if (!id) return null;
    return this._writeSub(id, (prev) => ({
      actif: true,
      // Le chat_id ne vient que d'une commande bot ; un appelant sans
      // chat_id (Mini App) conserve celui déjà connu, sans en inventer.
      chat_id: chatId === null || chatId === undefined ? (prev.chat_id ?? null) : String(chatId),
      lang: sanitizeLang(lang) || prev.lang || null,
      rules: sanitizeRules(rules, sanitizeRules(prev.rules, this.rules)),
    }));
  }

  // Enregistre le chat d'un utilisateur qui a parlé au bot, sans activer
  // les alertes : la Mini App pourra ensuite activer en connaissance de cause.
  rememberChat(userId, chatId, lang = null) {
    const id = String(userId || '');
    if (!id || chatId === null || chatId === undefined) return null;
    return this._writeSub(id, (prev) => ({
      actif: Boolean(prev.actif),
      chat_id: String(chatId),
      lang: sanitizeLang(lang) || prev.lang || null,
      rules: sanitizeRules(prev.rules, this.rules),
    }));
  }

  // Met à jour les réglages sans changer l'activation ni le chat.
  updateRules(userId, rules = {}, lang = null) {
    const id = String(userId || '');
    if (!id) return null;
    return this._writeSub(id, (prev) => ({
      actif: Boolean(prev.actif),
      chat_id: prev.chat_id ?? null,
      lang: sanitizeLang(lang) || prev.lang || null,
      rules: sanitizeRules(rules, sanitizeRules(prev.rules, this.rules)),
    }));
  }

  unsubscribe(userId) {
    const id = String(userId || '');
    const state = this._state();
    const existed = Boolean(state.subs[id]?.actif);
    delete state.subs[id];
    this._save(state);
    return existed;
  }

  // Désactivation depuis la Mini App : conserve chat, langue et règles
  // (le périmètre synchronisé survit à un off/on). La suppression
  // immédiate reste réservée à /stop (unsubscribe).
  deactivate(userId) {
    const id = String(userId || '');
    if (!id) return null;
    return this._writeSub(id, (prev) => ({
      actif: false,
      chat_id: prev.chat_id ?? null,
      lang: prev.lang || null,
      rules: sanitizeRules(prev.rules, this.rules),
    }));
  }

  listActive() {
    return Object.entries(this._state().subs)
      .filter(([, s]) => s?.actif)
      .map(([telegram_user_id, s]) => ({ telegram_user_id, ...s }));
  }

  lastSentFor(userId) {
    return this._state().lastSent[String(userId || '')] || null;
  }

  // Message test demandé depuis la page Alertes : prouve la chaîne
  // complète (chat connu, bot, envoi) sans attendre une nouveauté.
  async sendTestMessage(userId) {
    const sub = this.getSubscription(userId);
    if (!sub?.actif || !sub.chat_id) return { ok: false, status: 0, reason: 'chat inconnu ou alertes inactives' };
    const t = this._str(sub);
    return this._deliver(sub.chat_id, this._withLink(`<b>${t.labTitle}</b> · ${t.test}\n${t.stopHint}\n${t.disclaimer}`));
  }

  // ---- Divers ----

  _dayKey(nowMs = Date.now()) {
    return dayKeyInTz(nowMs, String(this.cfg.alertQuietTz || 'Europe/Paris'));
  }

  // Seuls un blocage par l'utilisateur ou un chat disparu justifient une
  // désactivation permanente ; les autres 400 (message invalide, trop
  // long…) ne doivent pas couper l'abonnement.
  _isBlockedChat(res) {
    if (!res || res.ok) return false;
    if (res.status === 403) return true;
    if (res.status !== 400) return false;
    return /chat not found|bot was blocked|user is deactivated|chat_id|member not found|user not found/i.test(String(res.description || ''));
  }

  _str(sub) {
    return STR[sanitizeLang(sub?.lang) || 'fr'];
  }

  _botLink() {
    const u = String(this.cfg.telegramBotUsername || '').replace(/^@/, '').trim();
    return u ? `https://t.me/${u}` : null;
  }

  _withLink(text) {
    const link = this._botLink();
    return link ? `${text}\n${link}` : text;
  }

  // ---- Menu du chat (boutons inline) ----
  // Un seul message édité en place : accueil, liste des suivis, détail
  // d'un suivi (retrait en deux temps) et réglages. Les callback_data
  // restent courts (« tv:… ») ; chaque tap relit l'abonné frais, aucun
  // état de navigation n'est stocké.

  _appUrl() {
    const u = String(this.cfg.publicBaseUrl || '').replace(/\/+$/, '');
    return u && /^https:\/\//.test(u) ? u : null;
  }

  _cbBtn(text, data) { return { text, callback_data: data }; }

  _appBtn(t) {
    const url = this._appUrl();
    return url ? [{ text: t.btnOpenApp, web_app: { url } }] : null;
  }

  _menuScreen(userId, sub, { welcome = false } = {}) {
    const t = this._str(sub);
    if (!sub) {
      return {
        text: `<b>${t.menuTitle}</b>\n\n${t.welcome}\n${t.disclaimer}`,
        reply_markup: { inline_keyboard: [[this._cbBtn(t.btnActivate, 'tv:tog')]] },
      };
    }
    const rules = this.rulesFor(sub);
    const follows = rules.followedObservatoire || [];
    const last = this.lastSentFor(userId);
    let lastLabel = t.lastNone;
    if (last?.at) {
      try {
        lastLabel = new Intl.DateTimeFormat(LOCALES[sanitizeLang(sub.lang) || 'fr'], {
          timeZone: String(this.cfg.alertQuietTz || 'Europe/Paris'),
          day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
        }).format(new Date(last.at));
      } catch { lastLabel = String(last.at).slice(0, 10); }
    }
    const lines = [`<b>${t.menuTitle}</b>`, ''];
    if (welcome) lines.push(t.welcome, '');
    lines.push(
      sub.actif ? t.statusOn : t.statusOff,
      t.capLine(rules.dailyCap),
      t.followsLine(follows.length),
      t.lastAlertLine(lastLabel),
      t.disclaimer,
    );
    const keyboard = [
      [this._cbBtn(sub.actif ? t.btnDeactivate : t.btnActivate, 'tv:tog')],
      [this._cbBtn(t.btnFollows(follows.length), 'tv:follows'), this._cbBtn(t.btnSettings, 'tv:set')],
      [this._cbBtn(t.btnTest, 'tv:test')],
    ];
    // Retour direct dans la Mini App (un tap) quand son URL est connue.
    const appBtn = this._appBtn(t);
    if (appBtn) keyboard.push(appBtn);
    return {
      text: lines.join('\n'),
      reply_markup: { inline_keyboard: keyboard },
    };
  }

  _followLabel(f, t) {
    const parts = [];
    if (f.cfg) parts.push(`${t.scopeConfig} · ${f.cfg}`);
    if (f.mk) parts.push(`${t.scopeMarket} · ${MARKET_LABELS[f.mk] || f.mk}`);
    if (f.lg) parts.push(`${t.scopeLeague} · ${f.lg}`);
    if (f.zone) parts.push(`${t.scopeZone} · ${f.zone}`);
    const label = parts.join(' · ') || '—';
    return label.length > 64 ? `${label.slice(0, 63)}…` : label;
  }

  _intensityLabel(f, t) {
    return f.min === 'mid' ? t.intensityMid : f.min === 'low' ? t.intensityLow : t.intensityAll;
  }

  _followsScreen(sub) {
    const t = this._str(sub);
    const follows = this.rulesFor(sub).followedObservatoire || [];
    const rows = follows.map((f, i) => [this._cbBtn(this._followLabel(f, t), `tv:det:${i}`)]);
    const appBtn = this._appBtn(t);
    if (appBtn) rows.push(appBtn);
    rows.push([this._cbBtn(t.btnBackMenu, 'tv:home')]);
    return {
      text: follows.length ? `${t.followsTitle}\n${t.followsIntro}` : `${t.followsTitle}\n\n${t.followsEmpty}`,
      reply_markup: { inline_keyboard: rows },
    };
  }

  _followDetailScreen(sub, idx, { confirmRemove = false } = {}) {
    const t = this._str(sub);
    const f = (this.rulesFor(sub).followedObservatoire || [])[idx];
    if (!f) return this._followsScreen(sub);
    if (confirmRemove) {
      return {
        text: `${t.followTitle}\n\n${esc(t.confirmRemoveQ)}\n<b>${esc(this._followLabel(f, t))}</b>`,
        reply_markup: {
          inline_keyboard: [
            [this._cbBtn(t.btnConfirmRemove, `tv:rmok:${idx}`), this._cbBtn(t.btnCancel, `tv:det:${idx}`)],
          ],
        },
      };
    }
    const lines = [t.followTitle, ''];
    if (f.cfg) lines.push(`<b>${esc(t.scopeConfig)}</b> : ${esc(f.cfg)}`);
    if (f.mk) lines.push(`<b>${esc(t.scopeMarket)}</b> : ${esc(MARKET_LABELS[f.mk] || f.mk)}`);
    if (f.lg) lines.push(`<b>${esc(t.scopeLeague)}</b> : ${esc(f.lg)}`);
    if (f.zone) lines.push(`<b>${esc(t.scopeZone)}</b> : ${esc(f.zone)}`);
    lines.push(`<b>${esc(t.intensityMin)}</b> : ${esc(this._intensityLabel(f, t))}`);
    return {
      text: lines.join('\n'),
      reply_markup: {
        inline_keyboard: [
          [this._cbBtn(t.btnRemove, `tv:rm:${idx}`)],
          [this._cbBtn(t.btnBackList, 'tv:follows')],
        ],
      },
    };
  }

  _settingsScreen(sub) {
    const t = this._str(sub);
    const rules = this.rulesFor(sub);
    const mark = (on) => (on ? '✅' : '⬜');
    return {
      text: t.settingsTitle,
      reply_markup: {
        inline_keyboard: [
          [this._cbBtn(sub?.actif ? t.btnDeactivate : t.btnActivate, 'tv:tog')],
          [this._cbBtn(`${mark(rules.onlyFollowedObservatoire)} ${t.setOnly}`, 'tv:setonly')],
          [this._cbBtn(`${mark(rules.observatoire !== false)} ${t.setObs}`, 'tv:setobs')],
          [this._cbBtn(`${mark(rules.quietHours)} ${t.setQuiet}`, 'tv:setquiet')],
          [this._cbBtn(t.setCap(rules.dailyCap), 'tv:setcap')],
          [this._cbBtn(t.btnBackMenu, 'tv:home')],
        ],
      },
    };
  }

  // Notification ponctuelle à l'administrateur (santé de la collecte) :
  // jamais configurée par le client, jamais journalisée avec le chat_id.
  async notifyAdmin(text) {
    const chatId = this.cfg.telegramAdminChatId;
    if (!chatId) return { sent: false, reason: 'TELEGRAM_ADMIN_CHAT_ID non configuré' };
    return this._deliver(String(chatId), text);
  }

  // Message ponctuel à un utilisateur (rappel d'échéance Pro) : uniquement
  // si le bot connaît déjà son chat (commande reçue), sinon aucun envoi —
  // l'appelant bascule alors sur l'affichage in-app. Heures calmes de
  // l'abonné respectées : l'appelant retentera au tick suivant.
  async sendMessageToUser(userId, text) {
    const sub = this.getSubscription(userId);
    if (!sub?.chat_id) return { ok: false, reason: 'chat inconnu' };
    if (this.isQuiet(this.rulesFor(sub))) return { ok: false, reason: 'heures calmes' };
    return this._deliver(String(sub.chat_id), text);
  }

  // ---- Évaluation des nouveautés (tick) ----

  // Nouveauté = observation jamais signalée, signature complète,
  // Le seuil d'intensité est appliqué ensuite, par abonné et par suivi
  // (_labFollowsMatch) : sans périmètre suivi, il reste « forte/extrême »
  // comme avant ; un suivi peut l'abaisser (modérée/faible) pour son
  // seul périmètre.
  async evaluateLabAndSend(args = {}) {
    return this._exclusive(() => this._evaluateLab(args));
  }

  _labBaseEligible(obs, nowMs, { fresh = true } = {}) {
    // La complétude de signature n'est plus un pré-filtre du tick : elle
    // ne gate que le mode général (voir _labMatchedFollow). Un suivi de
    // ligue/marché/zone doit aussi recevoir les signatures partielles.
    // La fenêtre de fraîcheur (< 6 h depuis firstCapturedAt) ne gate que
    // le mode général ; un périmètre suivi reçoit aussi les matchs à
    // venir vus plus tôt, tant qu'ils ne sont pas joués (lot couverture).
    if (!obs) return false;
    const day = String(obs.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < dateKey(nowMs)) return false;
    if (Number.isFinite(obs.results?.homeScore)) return false;
    const firstSeen = Date.parse(obs.firstCapturedAt || '');
    if (!Number.isFinite(firstSeen)) return false;
    if (firstSeen > nowMs + 300_000) return false;
    return !fresh || nowMs - firstSeen <= FRESH_WINDOW_MS;
  }

  _labFresh(obs, nowMs) {
    const firstSeen = Date.parse(obs?.firstCapturedAt || '');
    return Number.isFinite(firstSeen) && nowMs - firstSeen <= FRESH_WINDOW_MS;
  }

  // Éligibilité historique (seuil d'intensité inclus) : conservée pour
  // les tests et tout appelant externe ; le tick utilise _labBaseEligible
  // puis le seuil propre à chaque suivi via _labFollowsMatch.
  _labEligible(obs, nowMs) {
    return this._labBaseEligible(obs, nowMs) && obs.signature?.complet === true && ['forte', 'extreme'].includes(obs.intensity);
  }

  // Retourne le suivi qui matche (pour construire le message dans son
  // contexte, ex. marché suivi), un objet vide en mode général, ou null.
  _labMatchedFollow(rules, obs, fresh = true) {
    if (!rules.onlyFollowedObservatoire) {
      // Mode général : nouveautés récentes uniquement (fenêtre 6 h).
      return fresh && obs.signature?.complet === true && ['forte', 'extreme'].includes(obs.intensity) ? {} : null;
    }
    const level = INTENSITY_LEVEL[obs.intensity] ?? 0;
    return (rules.followedObservatoire || []).find((f) => {
      if (f.cfg && !signatureMatchesPattern(f.cfg, obs.signature?.code)) return false;
      if (f.mk && !(obs.markets?.[f.mk] || []).length) return false;
      if (f.lg && obs.league !== f.lg) return false;
      if (f.zone && String(obs.league || '').split(':')[0].trim().toUpperCase() !== String(f.zone).toUpperCase()) return false;
      // 'all' et 'high' (ancien nom) = forte/extrême ; 'mid' = modérée et + ;
      // 'low' = faible et +. Sans périmètre suivi, le seuil reste forte/extrême.
      if (f.min === 'mid') return level >= 2;
      if (f.min === 'low') return level >= 1;
      return level >= 3;
    }) || null;
  }

  _labFollowsMatch(rules, obs, fresh = true) {
    return this._labMatchedFollow(rules, obs, fresh) !== null;
  }

  _labText(sub, obs, matched, stats = null) {
    const t = this._str(sub);
    const lang = sanitizeLang(sub?.lang) || 'fr';
    const marketKey = matched?.mk || '1x2';
    const sides = obs.markets?.[marketKey] || obs.markets?.['1x2'] || [];
    const fav = sides.reduce((best, s) => {
      return Number.isFinite(s?.probPct) && (!best || s.probPct > best.probPct) ? s : best;
    }, null);
    const favLine = marketKey !== '1x2'
      ? `${t.favorite} ${MARKET_LABELS[marketKey] || marketKey} : ${esc(fav?.label || '?')} ${fav ? Math.round(fav.probPct) : '—'} %`
      : `${t.favorite} ${esc(fav?.label || '?')} ${fav ? Math.round(fav.probPct) : '—'} %`;
    let dateLine = '';
    if (typeof obs.date === 'string' && /T\d{2}:/.test(obs.date)) {
      const d = new Date(obs.date);
      if (Number.isFinite(d.getTime())) {
        try {
          dateLine = `${new Intl.DateTimeFormat(LOCALES[lang], { timeZone: String(this.cfg.alertQuietTz || 'Europe/Paris'), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d)}\n`;
        } catch { dateLine = ''; }
      }
    }
    // Statistiques jointes : agrégats historiques (instantané fourni
    // par l'appelant, jamais inventés) + lecture du match lui-même
    // (favoris des huit marchés, concordance, intensité).
    const fmtNum = (v, dec) => {
      try { return new Intl.NumberFormat(LOCALES[lang], { minimumFractionDigits: dec, maximumFractionDigits: dec }).format(v); }
      catch { return String(v); }
    };
    const fmtPct = (v) => (v == null || !Number.isFinite(v) ? '—' : fmtNum(Math.round(v * 10) / 10, Number.isInteger(Math.round(v * 10) / 10) ? 0 : 1));
    const tauxOf = (agg) => (agg && agg.n > 0 ? (agg.h / agg.n) * 100 : null);
    const statLines = [];
    const code = obs.signature?.code || null;
    const cfgAgg = code && stats?.byConfig ? stats.byConfig[code] : null;
    if (cfgAgg && cfgAgg.n >= 1) {
      const brier = fmtNum((cfgAgg.brierSum || 0) / cfgAgg.n, 3);
      statLines.push(esc(t.statsConfig(fmtPct(tauxOf(cfgAgg)), cfgAgg.n, brier)));
      let best = null;
      for (const [mk, r] of Object.entries(cfgAgg.roiByMarket || {})) {
        if (!r || !(r.staked >= 10)) continue;
        const roiPct = (r.profit / r.staked) * 100;
        if (!best || roiPct > best.roiPct) best = { label: MARKET_LABELS[mk] || mk, roiPct, staked: r.staked };
      }
      if (best) statLines.push(esc(t.bestMarket(best.label, fmtPct(best.roiPct), best.staked)));
    }
    const lgAgg = obs.league && stats?.byLeague ? stats.byLeague[obs.league] : null;
    if (lgAgg && lgAgg.n >= 1) statLines.push(esc(t.statsLeague(fmtPct(tauxOf(lgAgg)), lgAgg.n)));
    const mkAgg = matched?.mk && stats?.byMarket ? stats.byMarket[matched.mk] : null;
    if (mkAgg && mkAgg.n >= 1) {
      statLines.push(esc(t.statsMarketHist(MARKET_LABELS[matched.mk] || matched.mk, fmtPct(tauxOf(mkAgg)), mkAgg.n)));
    }
    const parts = [];
    for (const mk of ALERT_MARKETS) {
      const f = alertFavorite(obs.markets?.[mk]);
      if (f) parts.push(`${ALERT_MARKET_SHORT[mk]} ${esc(f.label)}·${Math.round(f.probPct)}%`);
    }
    if (parts.length) statLines.push(esc(t.marketsLine(parts.join(' · '))));
    const conc = obs.concordance;
    if (conc && (conc.convergences || conc.neutrals || conc.contradictions)) {
      statLines.push(esc(t.concordanceLine(conc.convergences || 0, conc.neutrals || 0, conc.contradictions || 0)));
    }
    if (obs.intensity) statLines.push(esc(t.intensityLine(t.intensityWord(obs.intensity))));
    const statsBlock = statLines.length ? `<b>${esc(t.statsTitle)}</b>\n${statLines.join('\n')}\n` : '';
    return this._withLink(
      `<b>${t.labTitle}</b> · ${esc(obs.home)} – ${esc(obs.away)} · ${esc(obs.league)}\n` +
      `${dateLine}` +
      `${esc(code || '?')} · ${favLine}\n` +
      `${statsBlock}` +
      `${t.stopHint}\n${t.disclaimer}`
    );
  }

  // Bail d'exclusion inter-isolats : deux invocations du cron (même
  // sur des isolats différents, dont la copie `sent` est identique)
  // ne doivent pas envoyer la même nouveauté. Le premier tick pose un
  // bail horodaté (120 s) et le flushe immédiatement ; un tick qui le
  // trouve frais saute son tour (les candidates resteront éligibles
  // au tick suivant). Le bail est libéré en fin de tick ; s'il meurt
  // en cours de route, il expire seul. Sur Express (un seul process),
  // `_exclusive` suffit déjà — le bail y est sans effet visible car
  // libéré à chaque fin de tick.
  async _evaluateLab(args = {}) {
    const { nowMs = Date.now() } = args;
    const calibration = this.calibration;
    const leaseKey = 'alert_tick_lease';
    const leaseId = `${nowMs}:${Math.random().toString(36).slice(2, 10)}`;
    const flushNow = async () => {
      if (typeof calibration?.flush === 'function') {
        try { await calibration.flush(); } catch { /* le flush de fin de tick réessaiera */ }
      }
    };
    let leaseHeld = false;
    try {
      const raw = calibration?.getSetting?.(leaseKey);
      const current = raw ? JSON.parse(String(raw)) : null;
      if (current && Number(current.until) > nowMs && current.id !== leaseId) {
        return { envoyees: 0, raison: 'tick concurrent (bail)', deferred: 0 };
      }
      calibration?.setSetting?.(leaseKey, JSON.stringify({ id: leaseId, until: nowMs + 120_000 }));
      leaseHeld = true;
      await flushNow();
    } catch {
      leaseHeld = false; // magasin illisible : on évalue sans bail plutôt que rien envoyer
    }
    try {
      return await this._evaluateLabInner(args);
    } finally {
      if (leaseHeld) {
        try {
          calibration?.setSetting?.(leaseKey, JSON.stringify({ id: leaseId, until: 0 }));
          await flushNow();
        } catch { /* expiration naturelle dans 120 s */ }
      }
    }
  }

  async _evaluateLabInner({ observations = [], nowMs = Date.now(), maxAttempts = Infinity, stats = null } = {}) {
    // Budget de tentatives d'envoi pour ce tick (défaut : illimité). Le
    // Worker borne ce budget pour garder de la marge sous la limite de
    // subrequests par invocation ; le solde est repris au tick suivant,
    // l'état envoyé étant persisté après chaque envoi réussi.
    const cap = Number.isFinite(maxAttempts) ? Math.max(0, Math.trunc(maxAttempts)) : Infinity;
    const state = this._prune(this._state(), nowMs);
    const day = this._dayKey(nowMs); // jour d'envoi (plafond quotidien uniquement)
    // `sent` est indexé par jour DU MATCH : une fixture déjà alertée ne
    // repart pas le lendemain si la fraîcheur chevauche minuit.
    // Abonnement Pro requis pour recevoir les alertes quand les paiements
    // sont actifs : un abonné dont l'accès Pro a expiré ne reçoit plus rien.
    const proEligible = (uid) => (
      !this.cfg?.paymentsEnabled
      || Boolean(this.calibration?.getSubscription?.(uid)?.active)
    );
    const active = Object.entries(state.subs)
      .filter(([, s]) => s?.actif)
      .map(([telegram_user_id, s]) => ({ telegram_user_id, ...s }))
      .filter((s) => proEligible(s.telegram_user_id));
    if (active.length === 0) return { envoyees: 0, raison: 'aucun abonné' };
    const subById = new Map(active.map((s) => [s.telegram_user_id, s]));

    let envoyees = 0;
    let attempts = 0;
    const deactivated = new Set();
    const persist = () => { this._persistTick(state, nowMs, deactivated); };
    // Worker : rend les marques durables immédiatement (flush des
    // fichiers dirty). Sans cela, une invocation tuée avant le flush
    // final perd les marques et le tick suivant renvoie les mêmes
    // nouveautés. Express persiste déjà de façon synchrone : pas de
    // méthode flush, ce repli ne fait rien.
    const flushNow = async () => {
      if (typeof this.calibration?.flush === 'function') {
        try { await this.calibration.flush(); } catch { /* réessay au flush final */ }
      }
    };
    const sentMark = (bucket) => (state.sent[bucket] || (state.sent[bucket] = {}));
    const retrySoon = (userId) => (state.retryAfter[userId] || 0) > nowMs;
    const recordFailure = (sub, res) => {
      if (this._isBlockedChat(res)) {
        deactivated.add(sub.telegram_user_id);
        state.deferred[sub.telegram_user_id] = [];
        delete state.retryAfter[sub.telegram_user_id];
      } else {
        state.retryAfter[sub.telegram_user_id] = nowMs + 5 * 60_000;
      }
    };
    const recordSuccess = async (sub, key, bucket, dailyKey, count, fixtureId) => {
      sentMark(bucket)[key] = true;
      state.daily[dailyKey] = count + 1;
      state.lastSent[sub.telegram_user_id] = { at: new Date(nowMs).toISOString(), fixtureId: fixtureId ?? null };
      delete state.retryAfter[sub.telegram_user_id];
      envoyees += 1;
      persist();
      await flushNow();
    };

    // 1) Différés des heures calmes : rattrapés au premier tick hors
    //    heures calmes (expiration 24 h gérée par _prune), dans le
    //    plafond du jour courant. Un opt-out entre-temps les annule.
    for (const userId of Object.keys(state.deferred)) {
      const sub = subById.get(userId);
      if (!sub) { state.deferred[userId] = []; continue; }
      const rules = this.rulesFor(sub);
      if (rules.observatoire === false) { state.deferred[userId] = []; continue; }
      if (this.isQuiet(rules, nowMs) || retrySoon(userId)) continue;
      const entries = [...state.deferred[userId]];
      for (const entry of entries) {
        if (attempts >= cap) break;
        const entryBucket = entry.bucket || String(entry.key).split('::').pop() || day;
        if ((state.sent[entryBucket] || {})[entry.key]) {
          state.deferred[userId] = state.deferred[userId].filter((e) => e.key !== entry.key);
          continue;
        }
        const dailyKey = `${userId}|${day}`;
        const count = state.daily[dailyKey] || 0;
        if (count >= rules.dailyCap) break;
        attempts += 1;
        const res = await this._deliver(sub.chat_id, entry.text, { retries: false });
        if (!res.ok) { recordFailure(sub, res); break; }
        state.deferred[userId] = state.deferred[userId].filter((e) => e.key !== entry.key);
        await recordSuccess(sub, entry.key, entryBucket, dailyKey, count, entry.fixtureId ?? null);
      }
      // liste vide conservée dans l'état local : la persistance la traduit en suppression
      if (attempts >= cap) break;
    }

    // 2) Nouveautés du tick. L'éligibilité de base ne filtre plus la
    // fraîcheur (le mode général l'exige dans _labMatchedFollow, les
    // périmètres suivis non) ; déduplication intra-tick par identité
    // normalisée (fixture + jour UTC de l'instant + équipes) pour
    // absorber les enregistrements dupliqués d'un même match.
    const eligible = (observations || []).filter((o) => this._labBaseEligible(o, nowMs, { fresh: false }));
    eligible.sort((a, b) => String(a.firstCapturedAt).localeCompare(String(b.firstCapturedAt)));
    const seenObs = new Set();
    const candidates = [];
    for (const o of eligible) {
      const instant = Date.parse(o.date || '');
      const identity = `${o.fixtureId}|${Number.isFinite(instant) ? new Date(instant).toISOString().slice(0, 10) : String(o.date || '').slice(0, 10)}|${String(o.home || '').trim().toLowerCase()}|${String(o.away || '').trim().toLowerCase()}`;
      if (seenObs.has(identity)) continue;
      seenObs.add(identity);
      candidates.push(o);
    }
    const freshByObs = new Map(candidates.map((o) => [o, this._labFresh(o, nowMs)]));
    const bounded = candidates.slice(-MAX_CANDIDATES);

    for (const obs of bounded) {
      if (attempts >= cap) break;
      const bucket = String(obs.date || '').slice(0, 10);
      const signalKey = `observatoire::${obs.fixtureId}::${bucket}`;
      for (const sub of active) {
        if (attempts >= cap && !this.isQuiet(this.rulesFor(sub), nowMs)) break;
        const rules = this.rulesFor(sub);
        if (rules.observatoire === false) continue;
        const matched = this._labMatchedFollow(rules, obs, freshByObs.get(obs));
        if (!matched) continue;
        const key = `${sub.telegram_user_id}|${signalKey}`;
        if ((state.sent[bucket] || {})[key]) continue;
        if (retrySoon(sub.telegram_user_id)) continue;
        const text = this._labText(sub, obs, matched, stats);
        if (this.isQuiet(rules, nowMs)) {
          const list = state.deferred[sub.telegram_user_id] || (state.deferred[sub.telegram_user_id] = []);
          if (!list.some((e) => e.key === key)) list.push({ key, bucket, text, ts: nowMs, fixtureId: obs.fixtureId ?? null });
          continue;
        }
        const dailyKey = `${sub.telegram_user_id}|${day}`;
        const count = state.daily[dailyKey] || 0;
        if (count >= rules.dailyCap) continue;
        if (attempts >= cap) break;
        attempts += 1;
        const res = await this._deliver(sub.chat_id, text, { retries: false });
        if (!res.ok) { recordFailure(sub, res); continue; }
        await recordSuccess(sub, key, bucket, dailyKey, count, obs.fixtureId ?? null);
      }
    }
    persist();
    const deferredCount = Object.values(state.deferred).reduce((n, l) => n + l.length, 0);
    return { envoyees, compared: candidates.length, deferred: deferredCount };
  }

  // ---- Envoi bas niveau ----

  async _deliver(chatId, text, opts = {}) {
    const replyMarkup = opts.replyMarkup || null;
    if (this.sendMessage) {
      try {
        await this.sendMessage({ chat_id: chatId, text, parse_mode: 'HTML', ...(replyMarkup ? { reply_markup: replyMarkup } : {}) });
        return { ok: true, status: 200 };
      } catch (err) {
        console.error('Envoi Telegram impossible:', err?.message || err);
        return { ok: false, status: Number(err?.status) || 0, description: String(err?.description || err?.message || '') };
      }
    }
    const token = this.cfg.telegramBotToken;
    if (!token || !chatId) return { ok: false, status: 0 };
    // Le tick d'alertes passe retries:false : chaque tentative doit
    // coûter exactement 1 subrequest (budget de l'invocation Worker).
    // Un échec est repris au tick suivant via retryAfter, sans doublon
    // possible puisque `sent` n'est marqué que sur succès avéré.
    const maxFetch = opts.retries === false ? 1 : 2;
    for (let attempt = 0; attempt < maxFetch; attempt += 1) {
      try {
        const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', ...(replyMarkup ? { reply_markup: replyMarkup } : {}) }),
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) return { ok: true, status: res.status };
        const detail = (await res.text().catch(() => '')).slice(0, 200);
        if (res.status === 429 && attempt === 0) {
          const retryAfter = Number.parseFloat(res.headers?.get?.('retry-after') || '');
          const waitMs = Number.isFinite(retryAfter) ? Math.min(5000, retryAfter * 1000) : 1000;
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        console.error(`Envoi Telegram impossible: HTTP ${res.status} ${detail}`);
        let description = detail;
        try { description = JSON.parse(detail)?.description || detail; } catch { /* corps non-JSON : détail brut */ }
        return { ok: false, status: res.status, description: String(description || '') };
      } catch (err) {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        console.error('Envoi Telegram impossible:', err?.message || err);
        return { ok: false, status: 0 };
      }
    }
    return { ok: false, status: 0 };
  }

  // Édition d'un message du menu (navigation par boutons). Un échec
  // « message not modified » est bénin ; tout autre échec fait
  // retomber _showScreen sur l'envoi d'un nouveau message.
  async _editMessage(chatId, messageId, text, replyMarkup) {
    const payload = { chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML' };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    if (this.sendMessage) {
      try {
        await this.sendMessage({ method: 'editMessageText', ...payload });
        return { ok: true, status: 200 };
      } catch (err) {
        return { ok: false, status: Number(err?.status) || 0, description: String(err?.description || err?.message || '') };
      }
    }
    const token = this.cfg.telegramBotToken;
    if (!token || !chatId || !messageId) return { ok: false, status: 0 };
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/editMessageText`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) return { ok: true, status: res.status };
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      let description = detail;
      try { description = JSON.parse(detail)?.description || detail; } catch { /* corps non-JSON */ }
      return { ok: false, status: res.status, description: String(description || '') };
    } catch (err) {
      return { ok: false, status: 0, description: String(err?.message || err || '') };
    }
  }

  async _answerCallback(callbackId, text) {
    if (!callbackId) return;
    const payload = { callback_query_id: callbackId };
    if (text) payload.text = String(text).slice(0, 200);
    if (this.sendMessage) {
      try { await this.sendMessage({ method: 'answerCallbackQuery', ...payload }); } catch { /* best effort */ }
      return;
    }
    const token = this.cfg.telegramBotToken;
    if (!token) return;
    try {
      await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
    } catch { /* best effort : le spinner Telegram expire seul */ }
  }

  async _showScreen(chatId, messageId, screen) {
    if (messageId) {
      const res = await this._editMessage(chatId, messageId, screen.text, screen.reply_markup);
      if (res.ok || /not modified/i.test(String(res.description || ''))) return res;
    }
    return this._deliver(chatId, screen.text, { replyMarkup: screen.reply_markup });
  }

  // ---- Commandes du bot ----
  // Le webhook est déjà authentifié par secret partagé en amont.
  // Taps sur les boutons du menu. Même garde-fous que les commandes
  // texte : chat privé uniquement, déduplication par update_id, et
  // chaque action relit l'abonnement frais (aucun état stocké).
  async _handleCallback(update) {
    const cb = update.callback_query || {};
    const userId = String(cb.from?.id || '');
    const chatId = cb.message?.chat?.id ?? cb.from?.id ?? null;
    const messageId = cb.message?.message_id ?? null;
    const data = String(cb.data || '');
    const callbackId = cb.id || null;
    if (!userId || !data.startsWith('tv:')) {
      await this._answerCallback(callbackId, '');
      return { handled: false };
    }
    if (cb.message?.chat?.type && cb.message.chat.type !== 'private') {
      await this._answerCallback(callbackId, '');
      return { handled: true, ignored: 'chat non privé' };
    }
    const updateId = update.update_id;
    if (updateId != null) {
      const st = this._state();
      if (st.updates.includes(updateId)) {
        await this._answerCallback(callbackId, '');
        return { handled: true, duplicate: true };
      }
      st.updates = [...st.updates, updateId].slice(-200);
      this._save(st);
    }
    const [, action, param] = data.split(':');
    let sub = this.getSubscription(userId);
    const t = this._str(sub);
    const showMenu = async (toast) => {
      await this._answerCallback(callbackId, toast || '');
      await this._showScreen(chatId, messageId, this._menuScreen(userId, this.getSubscription(userId)));
    };
    const needSub = ['follows', 'det', 'rm', 'rmok', 'set', 'setonly', 'setobs', 'setquiet', 'setcap'].includes(action);
    if (needSub && !sub) {
      await showMenu(t.toastExpired);
      return { handled: true, action };
    }
    const followsOf = () => this.rulesFor(this.getSubscription(userId)).followedObservatoire || [];
    const idxOf = () => {
      const idx = Number.parseInt(param || '', 10);
      return Number.isInteger(idx) && idx >= 0 && idx < followsOf().length ? idx : -1;
    };
    switch (action) {
      case 'home': {
        await showMenu('');
        return { handled: true, action };
      }
      case 'tog': {
        let toast;
        if (sub?.actif) {
          this.deactivate(userId);
          toast = t.toastDisabled;
        } else {
          this.subscribe(userId, chatId, {}, cb.from?.language_code);
          toast = t.toastEnabled;
        }
        await showMenu(toast);
        return { handled: true, action };
      }
      case 'follows': {
        await this._answerCallback(callbackId, '');
        await this._showScreen(chatId, messageId, this._followsScreen(this.getSubscription(userId)));
        return { handled: true, action };
      }
      case 'det':
      case 'rm': {
        const idx = idxOf();
        if (idx < 0) {
          await this._answerCallback(callbackId, t.toastExpired);
          await this._showScreen(chatId, messageId, this._followsScreen(this.getSubscription(userId)));
          return { handled: true, action };
        }
        await this._answerCallback(callbackId, '');
        await this._showScreen(chatId, messageId, this._followDetailScreen(this.getSubscription(userId), idx, { confirmRemove: action === 'rm' }));
        return { handled: true, action };
      }
      case 'rmok': {
        const idx = idxOf();
        if (idx < 0) {
          await this._answerCallback(callbackId, t.toastExpired);
          await this._showScreen(chatId, messageId, this._followsScreen(this.getSubscription(userId)));
          return { handled: true, action };
        }
        const list = [...followsOf()];
        list.splice(idx, 1);
        this.updateRules(userId, { followedObservatoire: list });
        await this._answerCallback(callbackId, t.toastRemoved);
        await this._showScreen(chatId, messageId, this._followsScreen(this.getSubscription(userId)));
        return { handled: true, action };
      }
      case 'set': {
        await this._answerCallback(callbackId, '');
        await this._showScreen(chatId, messageId, this._settingsScreen(this.getSubscription(userId)));
        return { handled: true, action };
      }
      case 'setonly':
      case 'setobs':
      case 'setquiet':
      case 'setcap': {
        const cur = this.rulesFor(this.getSubscription(userId));
        if (action === 'setonly') this.updateRules(userId, { onlyFollowedObservatoire: !cur.onlyFollowedObservatoire });
        else if (action === 'setobs') this.updateRules(userId, { observatoire: cur.observatoire === false ? true : false });
        else if (action === 'setquiet') this.updateRules(userId, { quietHours: !cur.quietHours });
        else {
          const steps = [5, 10, 20, 50];
          const next = steps.find((s) => s > cur.dailyCap) ?? 5;
          this.updateRules(userId, { dailyCap: next });
        }
        await this._answerCallback(callbackId, '');
        await this._showScreen(chatId, messageId, this._settingsScreen(this.getSubscription(userId)));
        return { handled: true, action };
      }
      case 'test': {
        const res = await this.sendTestMessage(userId);
        await this._answerCallback(callbackId, res.ok ? t.toastTestSent : t.toastNoChat);
        return { handled: true, action };
      }
      default: {
        await showMenu(t.toastExpired);
        return { handled: true, action };
      }
    }
  }

  async handleUpdate(update = {}) {
    if (update.callback_query) return this._handleCallback(update);
    // edited_message ignoré : éditer un ancien message ne doit ni
    // activer ni désabonner qui que ce soit.
    const msg = update.message || {};
    const text = typeof msg.text === 'string' ? msg.text.trim() : '';
    const command = text.split(/\s/)[0]?.split('@')[0]?.toLocaleLowerCase('fr');
    if (!['/start', '/alertes', '/stop'].includes(command)) return { handled: false };
    const user = msg.from || {};
    const userId = String(user.id || '');
    if (!userId) return { handled: true, command, error: 'utilisateur inconnu' };
    // Conversations privées uniquement : un groupe ne devient jamais le
    // destinataire des alertes d'un de ses membres.
    if (msg.chat?.type && msg.chat.type !== 'private') return { handled: true, command, ignored: 'chat non privé' };
    // Déduplication des réessais Telegram (même update_id) : la fenêtre
    // persistée est bornée aux 200 derniers identifiants.
    const updateId = update.update_id;
    if (updateId != null) {
      const st = this._state();
      if (st.updates.includes(updateId)) return { handled: true, command, duplicate: true };
      st.updates = [...st.updates, updateId].slice(-200);
      this._save(st);
    }
    const chatId = msg.chat?.id ?? userId;
    const lang = sanitizeLang(user.language_code);

    if (command === '/start') {
      // Lien profond t.me/<bot>?start=alertes : lie le chat ET active les
      // alertes en un tap (même effet que /alertes), pour éviter de demander
      // à l'utilisateur de revenir puis d'activer une seconde fois.
      const startPayload = text.split(/\s+/).slice(1).join(' ').trim().toLowerCase();
      if (startPayload === 'alertes') {
        const sub = this.subscribe(userId, chatId, {}, lang);
        const screen = this._menuScreen(userId, sub);
        await this._deliver(chatId, screen.text, { replyMarkup: screen.reply_markup });
        return { handled: true, command: '/alertes' };
      }
      const sub = this.rememberChat(userId, chatId, lang);
      const screen = this._menuScreen(userId, sub, { welcome: true });
      await this._deliver(chatId, screen.text, { replyMarkup: screen.reply_markup });
      return { handled: true, command };
    }
    if (command === '/alertes') {
      const sub = this.subscribe(userId, chatId, {}, lang);
      const screen = this._menuScreen(userId, sub);
      await this._deliver(chatId, screen.text, { replyMarkup: screen.reply_markup });
      return { handled: true, command };
    }
    this.unsubscribe(userId);
    const tStop = STR[lang || 'fr'];
    await this._deliver(chatId, tStop.deactivated(tStop.disclaimer), {
      replyMarkup: { inline_keyboard: [[this._cbBtn(tStop.btnActivate, 'tv:tog')]] },
    });
    return { handled: true, command };
  }
}
