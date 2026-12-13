// Alertes Telegram — module reconstruit de zéro.
//
// Responsabilités (une seule porte d'entrée, petit contrat) :
//   - commandes bot : /start (lie le chat, n'active pas), /alertes (lie +
//     active), /stop (désabonne immédiatement) ;
//   - abonnements et règles par abonné, validés et bornés côté serveur ;
//   - envoi des nouveautés Observatoire par tick, filtrées par les suivis
//     synchronisés depuis la Mini App ;
//   - anti-spam : une fois par (abonné, fixture, jour), plafond quotidien,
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
});
const LOCALES = Object.freeze({ fr: 'fr-FR', en: 'en-GB', es: 'es-ES', ru: 'ru-RU' });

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
  constructor({ cfg = {}, calibration = null, sendMessage = null, isProUser = null } = {}) {
    this.cfg = cfg;
    this.calibration = calibration;
    this.rules = sanitizeRules({ dailyCap: cfg.alertDailyCap });
    this.sendMessage = typeof sendMessage === 'function' ? sendMessage : null;
    // Gate Pro (quand les paiements sont actifs) : fonction injectée par
    // l'appelant qui connaît le magasin d'abonnements.
    this.isProUser = typeof isProUser === 'function' ? isProUser : null;
    this._queue = Promise.resolve();
  }

  _proAllowed(userId) {
    if (!this.cfg.paymentsEnabled || !this.isProUser) return true;
    try { return Boolean(this.isProUser(userId)); } catch { return false; }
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
  _persistTick(state, nowMs, day, deactivated = new Set()) {
    const fresh = this._prune(this._state(), nowMs);
    fresh.sent[day] = { ...(fresh.sent[day] || {}), ...(state.sent[day] || {}) };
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

  // Notification ponctuelle à l'administrateur (santé de la collecte) :
  // jamais configurée par le client, jamais journalisée avec le chat_id.
  async notifyAdmin(text) {
    const chatId = this.cfg.telegramAdminChatId;
    if (!chatId) return { sent: false, reason: 'TELEGRAM_ADMIN_CHAT_ID non configuré' };
    return this._deliver(String(chatId), text);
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

  _labBaseEligible(obs, nowMs) {
    // La complétude de signature n'est plus un pré-filtre du tick : elle
    // ne gate que le mode général (voir _labMatchedFollow). Un suivi de
    // ligue/marché/zone doit aussi recevoir les signatures partielles.
    if (!obs) return false;
    const day = String(obs.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < dateKey(nowMs)) return false;
    if (Number.isFinite(obs.results?.homeScore)) return false;
    const firstSeen = Date.parse(obs.firstCapturedAt || '');
    if (!Number.isFinite(firstSeen)) return false;
    return nowMs - firstSeen <= FRESH_WINDOW_MS && firstSeen <= nowMs + 300_000;
  }

  // Éligibilité historique (seuil d'intensité inclus) : conservée pour
  // les tests et tout appelant externe ; le tick utilise _labBaseEligible
  // puis le seuil propre à chaque suivi via _labFollowsMatch.
  _labEligible(obs, nowMs) {
    return this._labBaseEligible(obs, nowMs) && obs.signature?.complet === true && ['forte', 'extreme'].includes(obs.intensity);
  }

  // Retourne le suivi qui matche (pour construire le message dans son
  // contexte, ex. marché suivi), un objet vide en mode général, ou null.
  _labMatchedFollow(rules, obs) {
    if (!rules.onlyFollowedObservatoire) {
      return obs.signature?.complet === true && ['forte', 'extreme'].includes(obs.intensity) ? {} : null;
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

  _labFollowsMatch(rules, obs) {
    return this._labMatchedFollow(rules, obs) !== null;
  }

  _labText(sub, obs, matched) {
    const t = this._str(sub);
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
        const lang = sanitizeLang(sub?.lang) || 'fr';
        try {
          dateLine = `${new Intl.DateTimeFormat(LOCALES[lang], { timeZone: String(this.cfg.alertQuietTz || 'Europe/Paris'), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d)}\n`;
        } catch { dateLine = ''; }
      }
    }
    return this._withLink(
      `<b>${t.labTitle}</b> · ${esc(obs.home)} – ${esc(obs.away)} · ${esc(obs.league)}\n` +
      `${dateLine}` +
      `${esc(obs.signature?.code || '?')} · ${favLine}\n` +
      `${t.stopHint}\n${t.disclaimer}`
    );
  }

  async _evaluateLab({ observations = [], nowMs = Date.now(), maxAttempts = Infinity } = {}) {
    // Budget de tentatives d'envoi pour ce tick (défaut : illimité). Le
    // Worker borne ce budget pour garder de la marge sous la limite de
    // subrequests par invocation ; le solde est repris au tick suivant,
    // l'état envoyé étant persisté après chaque envoi réussi.
    const cap = Number.isFinite(maxAttempts) ? Math.max(0, Math.trunc(maxAttempts)) : Infinity;
    const state = this._prune(this._state(), nowMs);
    const day = this._dayKey(nowMs);
    const sent = state.sent[day] || {};
    const active = Object.entries(state.subs)
      .filter(([, s]) => s?.actif)
      .map(([telegram_user_id, s]) => ({ telegram_user_id, ...s }));
    if (active.length === 0) return { envoyees: 0, raison: 'aucun abonné' };
    const subById = new Map(active.map((s) => [s.telegram_user_id, s]));

    let envoyees = 0;
    let attempts = 0;
    const deactivated = new Set();
    const persist = () => {
      state.sent[day] = sent;
      this._persistTick(state, nowMs, day, deactivated);
    };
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
    const recordSuccess = (sub, key, dailyKey, count, fixtureId) => {
      sent[key] = true;
      state.daily[dailyKey] = count + 1;
      state.lastSent[sub.telegram_user_id] = { at: new Date(nowMs).toISOString(), fixtureId: fixtureId ?? null };
      delete state.retryAfter[sub.telegram_user_id];
      envoyees += 1;
      persist();
    };

    // 1) Différés des heures calmes : rattrapés au premier tick hors
    //    heures calmes (expiration 24 h gérée par _prune), dans le
    //    plafond du jour courant. Un opt-out entre-temps les annule.
    for (const userId of Object.keys(state.deferred)) {
      const sub = subById.get(userId);
      if (!sub) { state.deferred[userId] = []; continue; }
      const rules = this.rulesFor(sub);
      if (rules.observatoire === false || !this._proAllowed(userId)) { state.deferred[userId] = []; continue; }
      if (this.isQuiet(rules, nowMs) || retrySoon(userId)) continue;
      const entries = [...state.deferred[userId]];
      for (const entry of entries) {
        if (attempts >= cap) break;
        if (sent[entry.key]) {
          state.deferred[userId] = state.deferred[userId].filter((e) => e.key !== entry.key);
          continue;
        }
        const dailyKey = `${userId}|${day}`;
        const count = state.daily[dailyKey] || 0;
        if (count >= rules.dailyCap) break;
        attempts += 1;
        const res = await this._deliver(sub.chat_id, entry.text);
        if (!res.ok) { recordFailure(sub, res); break; }
        state.deferred[userId] = state.deferred[userId].filter((e) => e.key !== entry.key);
        recordSuccess(sub, entry.key, dailyKey, count, entry.fixtureId ?? null);
      }
      // liste vide conservée dans l'état local : la persistance la traduit en suppression
      if (attempts >= cap) break;
    }

    // 2) Nouveautés du tick.
    const candidates = (observations || [])
      .filter((o) => this._labBaseEligible(o, nowMs))
      .sort((a, b) => String(a.firstCapturedAt).localeCompare(String(b.firstCapturedAt)))
      .slice(-MAX_CANDIDATES);

    for (const obs of candidates) {
      if (attempts >= cap) break;
      const signalKey = `observatoire::${obs.fixtureId}::${String(obs.date || '').slice(0, 10)}`;
      for (const sub of active) {
        if (attempts >= cap && !this.isQuiet(this.rulesFor(sub), nowMs)) break;
        const rules = this.rulesFor(sub);
        if (rules.observatoire === false) continue;
        if (!this._proAllowed(sub.telegram_user_id)) continue;
        const matched = this._labMatchedFollow(rules, obs);
        if (!matched) continue;
        const key = `${sub.telegram_user_id}|${signalKey}`;
        if (sent[key]) continue;
        if (retrySoon(sub.telegram_user_id)) continue;
        const text = this._labText(sub, obs, matched);
        if (this.isQuiet(rules, nowMs)) {
          const list = state.deferred[sub.telegram_user_id] || (state.deferred[sub.telegram_user_id] = []);
          if (!list.some((e) => e.key === key)) list.push({ key, text, ts: nowMs, fixtureId: obs.fixtureId ?? null });
          continue;
        }
        const dailyKey = `${sub.telegram_user_id}|${day}`;
        const count = state.daily[dailyKey] || 0;
        if (count >= rules.dailyCap) continue;
        if (attempts >= cap) break;
        attempts += 1;
        const res = await this._deliver(sub.chat_id, text);
        if (!res.ok) { recordFailure(sub, res); continue; }
        recordSuccess(sub, key, dailyKey, count, obs.fixtureId ?? null);
      }
    }
    persist();
    const deferredCount = Object.values(state.deferred).reduce((n, l) => n + l.length, 0);
    return { envoyees, compared: candidates.length, deferred: deferredCount };
  }

  // ---- Envoi bas niveau ----

  async _deliver(chatId, text) {
    if (this.sendMessage) {
      try {
        await this.sendMessage({ chat_id: chatId, text, parse_mode: 'HTML' });
        return { ok: true, status: 200 };
      } catch (err) {
        console.error('Envoi Telegram impossible:', err?.message || err);
        return { ok: false, status: Number(err?.status) || 0, description: String(err?.description || err?.message || '') };
      }
    }
    const token = this.cfg.telegramBotToken;
    if (!token || !chatId) return { ok: false, status: 0 };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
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

  // ---- Commandes du bot ----
  // Le webhook est déjà authentifié par secret partagé en amont.
  async handleUpdate(update = {}) {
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
      this.rememberChat(userId, chatId, lang);
      await this._deliver(chatId, STR[lang || 'fr'].start(STR[lang || 'fr'].disclaimer));
      return { handled: true, command };
    }
    if (command === '/alertes') {
      const sub = this.subscribe(userId, chatId, {}, lang);
      const t = this._str(sub);
      await this._deliver(chatId, t.activated(this.rulesFor(sub), t.disclaimer));
      return { handled: true, command };
    }
    this.unsubscribe(userId);
    await this._deliver(chatId, STR[lang || 'fr'].deactivated(STR[lang || 'fr'].disclaimer));
    return { handled: true, command };
  }
}
