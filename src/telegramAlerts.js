// Alertes Telegram : écarts nets Betfair × Polymarket ET nouveautés
// Observatoire (nouvelles signatures complètes fortes), règle par abonné
// validée, anti-spam par abonné et par jour, commandes /start /alertes /stop.
// Aucun langage de promesse de gain. Les abonnements vivent dans
// SubscriptionStore via CalibrationStore (persistance avant chaque envoi).
//
// Le chat_id d'un abonné ne vient QUE d'une commande reçue par le bot
// (msg.chat.id) : jamais du client (Mini App), qui ne peut pas le connaître
// de façon fiable et ne doit pas pouvoir le forger.

import { parseKickoff } from './enrich.js';

export const ALERT_RULE_DEFAULTS = Object.freeze({
  netMinPp: 4,
  pmMinLiquidityUsd: 5000,
  maxAgeS: 600,
  dailyCap: 10,
  quietHours: false,
  observatoire: true,
  onlyFollowedMatches: false,
  onlyFollowedObservatoire: false,
  followedMatches: [],
  followedObservatoire: [],
});

const STATE_KEY = 'telegram_alerts_state';

const STR = {
  fr: {
    disclaimer: '18+ · Outil d’analyse statistique, aucun gain garanti. Non affilié à Betfair ni Polymarket.',
    netEdge: 'Écart net',
    netValue: 'Valeur nette',
    liquidity: 'liquidité',
    stopHint: 'Répondez /stop pour couper les alertes.',
    labTitle: 'Observatoire',
    favorite: 'Favori',
    start: (d) => `Truevalue · ${d}\nUtilise /alertes pour activer les alertes, /stop pour les couper.`,
    activated: (r, d) => `Alertes activées : valeur nette ≥ ${r.netMinPp} pts, liquidité Polymarket ≥ $${r.pmMinLiquidityUsd}, données fraîches et avant coup d’envoi. Plafond ${r.dailyCap}/jour. ${d}`,
    deactivated: (d) => `Alertes désactivées immédiatement. ${d}`,
  },
  en: {
    disclaimer: '18+ · Statistical analysis tool, no guaranteed gains. Not affiliated with Betfair or Polymarket.',
    netEdge: 'Net edge',
    netValue: 'Net edge',
    liquidity: 'liquidity',
    stopHint: 'Reply /stop to turn off alerts.',
    labTitle: 'Observatoire',
    favorite: 'Favourite',
    start: (d) => `Truevalue · ${d}\nUse /alertes to enable alerts, /stop to turn them off.`,
    activated: (r, d) => `Alerts enabled: net edge ≥ ${r.netMinPp} pts, Polymarket liquidity ≥ $${r.pmMinLiquidityUsd}, fresh data before kickoff. Cap ${r.dailyCap}/day. ${d}`,
    deactivated: (d) => `Alerts turned off immediately. ${d}`,
  },
  es: {
    disclaimer: '18+ · Herramienta de análisis estadístico, sin ganancias garantizadas. No afiliado a Betfair ni Polymarket.',
    netEdge: 'Ventaja neta',
    netValue: 'Valor neto',
    liquidity: 'liquidez',
    stopHint: 'Responda /stop para detener las alertas.',
    labTitle: 'Observatorio',
    favorite: 'Favorito',
    start: (d) => `Truevalue · ${d}\nUse /alertes para activar las alertas, /stop para detenerlas.`,
    activated: (r, d) => `Alertas activadas: valor neto ≥ ${r.netMinPp} pts, liquidez Polymarket ≥ $${r.pmMinLiquidityUsd}, datos actuales y antes del inicio. Límite ${r.dailyCap}/día. ${d}`,
    deactivated: (d) => `Alertas desactivadas inmediatamente. ${d}`,
  },
  ru: {
    disclaimer: '18+ · Инструмент статистического анализа, без гарантии выигрыша. Не аффилирован с Betfair и Polymarket.',
    netEdge: 'Чистый перевес',
    netValue: 'Чистая ценность',
    liquidity: 'ликвидность',
    stopHint: 'Ответьте /stop, чтобы отключить оповещения.',
    labTitle: 'Обсерватория',
    favorite: 'Фаворит',
    start: (d) => `Truevalue · ${d}\nИспользуйте /alertes, чтобы включить оповещения, /stop — чтобы отключить.`,
    activated: (r, d) => `Оповещения включены: чистая ценность ≥ ${r.netMinPp} п., ликвидность Polymarket ≥ $${r.pmMinLiquidityUsd}, свежие данные до начала матча. Лимит ${r.dailyCap} в день. ${d}`,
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

/**
 * Valide et borne les règles d'alerte reçues (client ou configuration).
 * Toute valeur hors bornes ou d'un mauvais type est ignorée au profit de
 * la base : un réglage client ne peut jamais désactiver le plafond
 * quotidien ni élargir les seuils au-delà des bornes.
 */
export function sanitizeRules(input, base = ALERT_RULE_DEFAULTS) {
  const out = { ...base };
  if (!input || typeof input !== 'object') return out;
  const net = numIn(input.netMinPp, 0, 50);
  if (net !== null) out.netMinPp = net;
  const liq = numIn(input.pmMinLiquidityUsd, 0, 1_000_000_000);
  if (liq !== null) out.pmMinLiquidityUsd = liq;
  const age = numIn(input.maxAgeS, 30, 86_400);
  if (age !== null) out.maxAgeS = age;
  const cap = numIn(input.dailyCap, 0, 1000);
  if (cap !== null) out.dailyCap = Math.trunc(cap);
  if (typeof input.quietHours === 'boolean') out.quietHours = input.quietHours;
  if (typeof input.observatoire === 'boolean') out.observatoire = input.observatoire;
  if (typeof input.onlyFollowedMatches === 'boolean') out.onlyFollowedMatches = input.onlyFollowedMatches;
  if (typeof input.onlyFollowedObservatoire === 'boolean') out.onlyFollowedObservatoire = input.onlyFollowedObservatoire;
  if (Array.isArray(input.followedMatches)) {
    const seen = new Set();
    const list = [];
    for (const f of input.followedMatches) {
      if (!f || typeof f !== 'object') continue;
      const key = String(f.key ?? '').trim().slice(0, 160);
      if (!key || seen.has(key.toLowerCase())) continue;
      seen.add(key.toLowerCase());
      list.push({ key, th: numIn(f.th, 0, 50) ?? 0 });
      if (list.length >= 200) break;
    }
    out.followedMatches = list;
  }
  if (Array.isArray(input.followedObservatoire)) {
    const list = [];
    for (const f of input.followedObservatoire) {
      if (!f || typeof f !== 'object') continue;
      const str = (v, max) => {
        const s = typeof v === 'string' ? v.trim().slice(0, max) : '';
        return s || null;
      };
      const item = {
        cfg: str(f.cfg, 40),
        mk: str(f.mk, 60),
        lg: str(f.lg, 120),
        min: ['all', 'mid', 'high'].includes(f.min) ? f.min : 'all',
      };
      if (item.cfg || item.mk || item.lg) list.push(item);
      if (list.length >= 100) break;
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

export class TelegramAlerts {
  constructor({ cfg = {}, calibration = null, sendMessage = null } = {}) {
    this.cfg = cfg;
    this.calibration = calibration;
    this.rules = sanitizeRules({
      netMinPp: cfg.alertNetMinPp,
      pmMinLiquidityUsd: cfg.alertPmMinLiquidityUsd,
      maxAgeS: cfg.alertMaxAgeS,
      dailyCap: cfg.alertDailyCap,
    });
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

  _state() {
    try {
      const raw = this.calibration?.getSetting?.(STATE_KEY);
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (parsed && typeof parsed === 'object') {
        return { subs: parsed.subs || {}, sent: parsed.sent || {}, daily: parsed.daily || {} };
      }
    } catch {
      // État absent = état vide, jamais une valeur inventée.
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

  subscribe(userId, chatId = null, rules = {}, lang = null) {
    const id = String(userId || '');
    if (!id) return null;
    const state = this._state();
    const previous = state.subs[id];
    state.subs[id] = {
      actif: true,
      // Le chat_id ne vient que d'une commande bot ; un appelant sans
      // chat_id (Mini App) conserve celui déjà connu, sans en inventer.
      chat_id: chatId === null || chatId === undefined ? (previous?.chat_id ?? null) : String(chatId),
      lang: sanitizeLang(lang) || previous?.lang || null,
      created_at: previous?.created_at || new Date().toISOString(),
      rules: sanitizeRules(rules, sanitizeRules(previous?.rules, this.rules)),
      updated_at: new Date().toISOString(),
    };
    this._save(state);
    return state.subs[id];
  }

  // Enregistre le chat d'un utilisateur qui a parlé au bot, sans activer
  // les alertes : la Mini App pourra ensuite activer en connaissance de cause.
  rememberChat(userId, chatId, lang = null) {
    const id = String(userId || '');
    if (!id || chatId === null || chatId === undefined) return null;
    const state = this._state();
    const previous = state.subs[id];
    state.subs[id] = {
      actif: Boolean(previous?.actif),
      chat_id: String(chatId),
      lang: sanitizeLang(lang) || previous?.lang || null,
      created_at: previous?.created_at || new Date().toISOString(),
      rules: sanitizeRules(previous?.rules, this.rules),
      updated_at: new Date().toISOString(),
    };
    this._save(state);
    return state.subs[id];
  }

  // Met à jour les réglages sans changer l'activation ni le chat.
  updateRules(userId, rules = {}, lang = null) {
    const id = String(userId || '');
    if (!id) return null;
    const state = this._state();
    const previous = state.subs[id];
    state.subs[id] = {
      actif: Boolean(previous?.actif),
      chat_id: previous?.chat_id ?? null,
      lang: sanitizeLang(lang) || previous?.lang || null,
      created_at: previous?.created_at || new Date().toISOString(),
      rules: sanitizeRules(rules, sanitizeRules(previous?.rules, this.rules)),
      updated_at: new Date().toISOString(),
    };
    this._save(state);
    return state.subs[id];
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
      .map(([userId, s]) => ({ telegram_user_id: userId, ...s }));
  }

  followsMatchCard(rules, card) {
    if (!rules.onlyFollowedMatches) return true;
    const key = String(card.fixture_key || '').toLowerCase();
    const follow = (rules.followedMatches || []).find((f) => f.key.toLowerCase() === key);
    if (!follow) return false;
    return Number.isFinite(card.valeur_nette_pts) ? card.valeur_nette_pts >= follow.th : false;
  }

  // Règle de déclenchement écarts : seuils (par abonné si fournis), fraîcheur
  // des deux sources, coup d'envoi futur, source alimentant l'écart non en panne.
  isEligible(card, sourcesStatus = null, nowMs = Date.now(), rules = this.rules) {
    if (!card || card.type !== 'net') return false;
    const r = sanitizeRules(rules, this.rules);
    const net = card.valeur_nette_pts;
    const liq = card.liquidite_polymarket_usd;
    if (!Number.isFinite(net) || !Number.isFinite(liq)) return false;
    if (net < r.netMinPp || liq < r.pmMinLiquidityUsd) return false;
    if (!this.followsMatchCard(r, card)) return false;
    const kickoff = parseKickoff(card.match?.kickoff);
    // Kickoff illisible : on ne peut pas prouver que le match n'a pas
    // commencé — pas d'alerte (plutôt manquer que spammer un match en cours).
    if (!kickoff || kickoff.getTime() <= nowMs) return false;
    const ages = [
      card.fraicheur?.betfair_age_s ?? null,
      card.fraicheur?.polymarket_age_s ?? null,
    ].filter((v) => v !== null);
    if (ages.length < 2) return false;
    if (ages.some((age) => age > r.maxAgeS)) return false;
    if (sourcesStatus) {
      const down = (sourcesStatus.sources || []).some(
        (s) => ['betfair', 'polymarket'].includes(s.nom) && s.etat === 'panne'
      );
      if (down) return false;
    }
    return true;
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

  async evaluateAndSend(args = {}) {
    return this._exclusive(() => this._evaluateEcarts(args));
  }

  async _evaluateEcarts({ ecarts = [], sourcesStatus = null, nowMs = Date.now() } = {}) {
    const state = this._prune(this._state(), nowMs);
    const day = dateKey(nowMs);
    const sent = state.sent[day] || {};
    const active = Object.entries(state.subs)
      .filter(([, s]) => s?.actif)
      .map(([telegram_user_id, s]) => ({ telegram_user_id, ...s }));
    if (active.length === 0) return { envoyees: 0, raison: 'aucun abonné' };
    let envoyees = 0;
    const deactivated = new Set();

    for (const card of ecarts) {
      if (!this.isEligible(card, sourcesStatus, nowMs, this.rules)) continue;
      const matchKey = card.fixture_key || [card.match?.home, card.match?.away, card.match?.kickoff].filter(Boolean).join('-');
      const signalKey = `${matchKey}::${card.marche || ''}::${card.issue || ''}`.toLocaleLowerCase('fr');
      for (const sub of active) {
        const rules = this.rulesFor(sub);
        if (this.isQuiet(rules, nowMs)) continue;
        if (!this.isEligible(card, sourcesStatus, nowMs, rules)) continue;
        // Anti-spam PAR ABONNÉ : un destinataire ne doit pas priver les autres.
        const key = `${sub.telegram_user_id}|${signalKey}`;
        if (sent[key]) continue;
        const dailyKey = `${sub.telegram_user_id}|${day}`;
        const count = state.daily[dailyKey] || 0;
        if (count >= rules.dailyCap) continue;
        const t = this._str(sub);
        const text = this._withLink(
          `<b>${t.netEdge}</b> · ${esc(card.match?.home)} – ${esc(card.match?.away)} · ${esc(card.marche)}\n` +
          `${esc(card.issue)} : Betfair ${card.betfair_pct ?? '—'} % · Polymarket ${card.polymarket_pct ?? '—'} %\n` +
          `${t.netValue} ${card.valeur_nette_pts} pts · ${t.liquidity} $${Math.round(card.liquidite_polymarket_usd)}\n` +
          `${t.stopHint}\n${t.disclaimer}`
        );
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
    return { envoyees, compared: ecarts.length };
  }

  // Alertes Observatoire : nouveauté = observation jamais signalée, signature
  // complète, intensité forte/extrême, match pas terminé, découverte récente.
  // Les observations anciennes ou simplement rafraîchies ne déclenchent rien.
  async evaluateLabAndSend(args = {}) {
    return this._exclusive(() => this._evaluateLab(args));
  }

  _labEligible(obs, nowMs) {
    if (!obs || obs.signature?.complet !== true) return false;
    if (!['forte', 'extreme'].includes(obs.intensity)) return false;
    const day = String(obs.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < dateKey(nowMs)) return false;
    if (Number.isFinite(obs.results?.homeScore)) return false;
    const firstSeen = Date.parse(obs.firstCapturedAt || '');
    if (!Number.isFinite(firstSeen)) return false;
    return nowMs - firstSeen <= 6 * 3_600_000 && firstSeen <= nowMs + 300_000;
  }

  _labFollowsMatch(rules, obs) {
    if (!rules.onlyFollowedObservatoire) return true;
    const level = { equilibre: 0, faible: 1, moderee: 2, forte: 3, extreme: 4 }[obs.intensity] ?? 0;
    return (rules.followedObservatoire || []).some((f) => {
      if (f.cfg && obs.signature?.code !== f.cfg) return false;
      if (f.mk && !(obs.markets?.[f.mk] || []).length) return false;
      if (f.lg && obs.league !== f.lg) return false;
      if (f.min === 'high') return level >= 3;
      if (f.min === 'mid') return level >= 1;
      return true;
    });
  }

  async _evaluateLab({ observations = [], nowMs = Date.now() } = {}) {
    const state = this._prune(this._state(), nowMs);
    const day = dateKey(nowMs);
    const sent = state.sent[day] || {};
    const active = Object.entries(state.subs)
      .filter(([, s]) => s?.actif)
      .map(([telegram_user_id, s]) => ({ telegram_user_id, ...s }));
    if (active.length === 0) return { envoyees: 0, raison: 'aucun abonné' };

    const candidates = (observations || [])
      .filter((o) => this._labEligible(o, nowMs))
      .sort((a, b) => String(a.firstCapturedAt).localeCompare(String(b.firstCapturedAt)))
      .slice(-100);

    let envoyees = 0;
    const deactivated = new Set();
    for (const obs of candidates) {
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

  // Commandes du bot. Le webhook est déjà authentifié par secret partagé.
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
      const t = STR[lang || 'fr'];
      await this._deliver(chatId, t.start(t.disclaimer));
      return { handled: true, command };
    }
    if (command === '/alertes') {
      const sub = this.subscribe(userId, chatId, {}, lang);
      const r = this.rulesFor(sub);
      const t = this._str(sub);
      await this._deliver(chatId, t.activated(r, t.disclaimer));
      return { handled: true, command };
    }
    this.unsubscribe(userId);
    const t = STR[lang || 'fr'];
    await this._deliver(chatId, t.deactivated(t.disclaimer));
    return { handled: true, command };
  }
}
