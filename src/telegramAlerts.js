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
    deactivated: (d) => `Alertes désactivées immédiatement. ${d}`,
  },
  en: {
    disclaimer: '18+ · Statistical analysis tool, no guaranteed gains.',
    stopHint: 'Reply /stop to turn off alerts.',
    labTitle: 'Observatoire',
    favorite: 'Favourite',
    start: (d) => `Truevalue · ${d}\nUse /alertes to enable alerts, /stop to turn them off.`,
    activated: (r, d) => `Alerts enabled: strong Observatoire novelties, upcoming matches. Cap ${r.dailyCap}/day. ${d}`,
    deactivated: (d) => `Alerts turned off immediately. ${d}`,
  },
  es: {
    disclaimer: '18+ · Herramienta de análisis estadístico, sin ganancias garantizadas.',
    stopHint: 'Responda /stop para detener las alertas.',
    labTitle: 'Observatorio',
    favorite: 'Favorito',
    start: (d) => `Truevalue · ${d}\nUse /alertes para activar las alertas, /stop para detenerlas.`,
    activated: (r, d) => `Alertas activadas: novedades fuertes del Observatorio, partidos próximos. Límite ${r.dailyCap}/día. ${d}`,
    deactivated: (d) => `Alertas desactivadas inmediatamente. ${d}`,
  },
  ru: {
    disclaimer: '18+ · Инструмент статистического анализа, без гарантии выигрыша.',
    stopHint: 'Ответьте /stop, чтобы отключить оповещения.',
    labTitle: 'Обсерватория',
    favorite: 'Фаворит',
    start: (d) => `Truevalue · ${d}\nИспользуйте /alertes, чтобы включить оповещения, /stop — чтобы отключить.`,
    activated: (r, d) => `Оповещения включены: сильные новинки Обсерватории, предстоящие матчи. Лимит ${r.dailyCap} в день. ${d}`,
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

function esc(text) {
  return String(text ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

const INTENSITY_LEVEL = { equilibre: 0, faible: 1, moderee: 2, forte: 3, extreme: 4 };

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
        return { subs: parsed.subs || {}, sent: parsed.sent || {}, daily: parsed.daily || {} };
      }
    } catch {
      // État absent ou illisible = état vide, jamais une valeur inventée.
    }
    return { subs: {}, sent: {}, daily: {} };
  }

  _save(state) {
    return Boolean(this.calibration?.setSetting?.(STATE_KEY, JSON.stringify(state)));
  }

  // Purge les journaux des jours anciens (conserve aujourd'hui et hier).
  _prune(state, nowMs) {
    const cutoff = dateKey(nowMs - 86_400_000);
    for (const day of Object.keys(state.sent)) {
      if (day < cutoff) delete state.sent[day];
    }
    for (const key of Object.keys(state.daily)) {
      const day = key.split('|').pop();
      if (day && day < cutoff) delete state.daily[key];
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

  listActive() {
    return Object.entries(this._state().subs)
      .filter(([, s]) => s?.actif)
      .map(([telegram_user_id, s]) => ({ telegram_user_id, ...s }));
  }

  // ---- Divers ----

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
    if (!obs || obs.signature?.complet !== true) return false;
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
    return this._labBaseEligible(obs, nowMs) && ['forte', 'extreme'].includes(obs.intensity);
  }

  _labFollowsMatch(rules, obs) {
    if (!rules.onlyFollowedObservatoire) return ['forte', 'extreme'].includes(obs.intensity);
    const level = INTENSITY_LEVEL[obs.intensity] ?? 0;
    return (rules.followedObservatoire || []).some((f) => {
      if (f.cfg && obs.signature?.code !== f.cfg) return false;
      if (f.mk && !(obs.markets?.[f.mk] || []).length) return false;
      if (f.lg && obs.league !== f.lg) return false;
      if (f.zone && String(obs.league || '').split(':')[0].trim().toUpperCase() !== String(f.zone).toUpperCase()) return false;
      // 'all' et 'high' (ancien nom) = forte/extrême ; 'mid' = modérée et + ;
      // 'low' = faible et +. Sans périmètre suivi, le seuil reste forte/extrême.
      if (f.min === 'mid') return level >= 2;
      if (f.min === 'low') return level >= 1;
      return level >= 3;
    });
  }

  async _evaluateLab({ observations = [], nowMs = Date.now(), maxAttempts = Infinity } = {}) {
    // Budget de tentatives d'envoi pour ce tick (défaut : illimité). Le
    // Worker borne ce budget pour garder de la marge sous la limite de
    // subrequests par invocation ; le solde est repris au tick suivant,
    // l'état envoyé étant persisté en fin de passe réussie.
    const cap = Number.isFinite(maxAttempts) ? Math.max(0, Math.trunc(maxAttempts)) : Infinity;
    const state = this._prune(this._state(), nowMs);
    const day = dateKey(nowMs);
    const sent = state.sent[day] || {};
    const active = Object.entries(state.subs)
      .filter(([, s]) => s?.actif)
      .map(([telegram_user_id, s]) => ({ telegram_user_id, ...s }));
    if (active.length === 0) return { envoyees: 0, raison: 'aucun abonné' };

    const candidates = (observations || [])
      .filter((o) => this._labBaseEligible(o, nowMs))
      .sort((a, b) => String(a.firstCapturedAt).localeCompare(String(b.firstCapturedAt)))
      .slice(-MAX_CANDIDATES);

    let envoyees = 0;
    let attempts = 0;
    const deactivated = new Set();
    for (const obs of candidates) {
      if (attempts >= cap) break;
      const signalKey = `observatoire::${obs.fixtureId}::${String(obs.date || '').slice(0, 10)}`;
      const sides = obs.markets?.['1x2'] || [];
      const fav = sides.reduce((best, s) => {
        return Number.isFinite(s?.probPct) && (!best || s.probPct > best.probPct) ? s : best;
      }, null);
      for (const sub of active) {
        const rules = this.rulesFor(sub);
        if (rules.observatoire === false) continue;
        if (this.isQuiet(rules, nowMs)) continue;
        if (!this._labFollowsMatch(rules, obs)) continue;
        const key = `${sub.telegram_user_id}|${signalKey}`;
        if (sent[key]) continue;
        const dailyKey = `${sub.telegram_user_id}|${day}`;
        const count = state.daily[dailyKey] || 0;
        if (count >= rules.dailyCap) continue;
        const t = this._str(sub);
        const text = this._withLink(
          `<b>${t.labTitle}</b> · ${esc(obs.home)} – ${esc(obs.away)} · ${esc(obs.league)}\n` +
          `${esc(obs.signature?.code || '?')} · ${t.favorite} ${esc(fav?.label || '?')} ${fav ? Math.round(fav.probPct) : '—'} %\n` +
          `${t.stopHint}\n${t.disclaimer}`
        );
        if (attempts >= cap) break;
        attempts += 1;
        const res = await this._deliver(sub.chat_id, text);
        if (!res.ok) {
          if (res.status === 403 || res.status === 400) deactivated.add(sub.telegram_user_id);
          continue;
        }
        sent[key] = true;
        state.daily[dailyKey] = count + 1;
        envoyees += 1;
      }
    }
    state.sent[day] = sent;
    this._persistTick(state, nowMs, day, deactivated);
    return { envoyees, compared: candidates.length };
  }

  // ---- Envoi bas niveau ----

  async _deliver(chatId, text) {
    if (this.sendMessage) {
      try {
        await this.sendMessage({ chat_id: chatId, text, parse_mode: 'HTML' });
        return { ok: true, status: 200 };
      } catch (err) {
        console.error('Envoi Telegram impossible:', err?.message || err);
        return { ok: false, status: Number(err?.status) || 0 };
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
        return { ok: false, status: res.status };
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
    const msg = update.message || update.edited_message || {};
    const text = typeof msg.text === 'string' ? msg.text.trim() : '';
    const command = text.split(/\s/)[0]?.split('@')[0]?.toLocaleLowerCase('fr');
    if (!['/start', '/alertes', '/stop'].includes(command)) return { handled: false };
    const user = msg.from || {};
    const userId = String(user.id || '');
    if (!userId) return { handled: true, command, error: 'utilisateur inconnu' };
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
