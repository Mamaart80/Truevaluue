// Suivis : filtres de l'Observatoire (cfg | mk | lg) et suivis de matchs, avec carte de
// réglages (changelog, entrées 006/007/010). Stockage local, synchronisé au
// serveur (state.syncAlertFollows, branché dans app.js) pour filtrer les
// alertes Telegram réellement envoyées.

import { state, saveFollows, saveMatchFollows } from './state.js';
import { openCard, closeCard } from './ui/sheet.js';
import { toast } from './ui/toast.js';
import { esc, fd, sg } from './ui/format.js';
import { tc, ro, roiFrom } from './ui/metrics.js';

const lab = () => state.cache.lab || { CF: [], MKA: [], LG: [], matches: [] };
const ecarts = () => state.cache.ec?.matches || [];

export const fk = (c, m, l) => `${c ?? '*'}|${m ?? '*'}|${l ?? '*'}`;
export const isF = (k) => state.fw.some((f) => f.k === k);
export const bellIcon = (mode) =>
  mode === 'all'
    ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/></svg>'
    : mode === 'none'
      ? '<svg viewBox="0 0 24 24" fill="none"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/><path d="M4 4l16 16"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/></svg>';
const heartIcon = (on) =>
  `<svg viewBox="0 0 24 24" fill="${on ? 'currentColor' : 'none'}"><path d="M12 21l-8-8a5 5 0 0 1 8-6 5 5 0 0 1 8 6z"/></svg>`;

export function fbtn(c, m, l) {
  const k = fk(c, m, l);
  const f = state.fw.find((x) => x.k === k);
  return `<button type="button" class="fb ${f ? 'on' : ''}" data-fc="${esc(k)}">${f ? bellIcon(f.mode) + 'Suivi ▾' : heartIcon(false) + 'Suivre'}</button>`;
}

export function ftitle(f) {
  const lg = f.lg != null ? lab().LG[f.lg]?.[0] || null : null;
  const mk = f.mk ? (lab().MKA || []).find((m) => m.k === f.mk)?.dl || f.mk : null;
  return [f.cfg, mk, lg].filter(Boolean).join(' · ');
}

export function ftype(f) {
  if (f.cfg) return f.mk ? 'Marché d’une configuration' : f.lg != null ? 'Configuration dans une ligue' : 'Configuration';
  if (f.mk) return f.lg != null ? 'Marché d’une ligue' : 'Marché';
  return 'Ligue';
}

export function fm(f) {
  const { CF, matches } = lab();
  return CF.filter((c) => !f.cfg || c.code === f.cfg)
    .flatMap((c) => matches.filter((m) => m.cc === c.code))
    .filter((m) => (f.lg == null || m.li === f.lg) && (!f.mk || m.k === f.mk));
}

export function stats(list) {
  const played = list.filter((m) => !m.up);
  const v = played.filter((m) => m.res === 'c' || m.res === 'i');
  const ok = v.filter((m) => m.res === 'c').length;
  const scored = v.filter((m) => m.b != null);
  const brier = scored.length
    ? Math.round((scored.reduce((s, m) => s + (m.b / 100 - (m.res === 'c' ? 1 : 0)) ** 2, 0) / scored.length) * 1000) / 1000
    : null;
  return {
    n: played.length,
    t: v.length ? Math.round((ok / v.length) * 100) : null,
    br: brier,
  };
}

// ROI du périmètre suivi (configuration / marché / ligue), jamais le global.
export function roiFor(f) {
  const lab = state.cache.lab || {};
  if (f.cfg) {
    const c = (lab.CF || []).find((x) => x.code === f.cfg);
    if (!c) return null;
    if (f.mk) return (c.mk || []).find((m) => m.k === f.mk)?.roi ?? null;
    if (f.lg != null) return roiFrom(c.roiLigue?.[(lab.LG?.[f.lg] || [])[0]]);
    return c.roi ?? null;
  }
  if (f.mk) return (lab.MKA || []).find((m) => m.k === f.mk)?.roi ?? null;
  if (f.lg != null) return (lab.lgRows || []).find((x) => x.i === f.lg)?.roi ?? null;
  return null;
}

export function openCardFc(c, m, l) {
  const k = fk(c, m, l);
  const f = state.fw.find((x) => x.k === k);
  state.fd = f
    ? { old: f.k, cfg: f.cfg, mk: f.mk, lg: f.lg, mode: f.mode, ev: { ...f.ev }, min: f.min }
    : { old: null, cfg: c ?? null, mk: m ?? null, lg: l ?? null, mode: 'all', ev: { up: true, res: true, rem: false }, min: 'all' };
  drawCard();
}

export function drawCard() {
  const d = state.fd;
  const title = ftitle(d) || 'Choisissez ce que vous voulez suivre';
  const n = fm(d).filter((m) => m.up).length;
  const ok = d.cfg != null || d.mk != null || d.lg != null;
  const opt = (v, label, cur) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(label)}</option>`;
  const sel = (id, label, options) => `<label class="fl"><span>${label}</span><select data-fsel="${id}">${options}</select></label>`;
  const modes = [['all', 'Toutes'], ['custom', 'Perso'], ['none', 'Aucune']];
  const html = `<div style="display:flex;justify-content:space-between;align-items:center"><h2 style="margin:0">${d.old ? 'Modifier le suivi' : 'Suivre'}</h2><button type="button" class="ib2" data-fclose="1" aria-label="Fermer">✕</button></div>
  <div class="mu" style="margin:2px 0 8px;overflow-wrap:anywhere">${esc(title)}</div>
  <div class="gp">${sel('cfg', 'Configuration', opt('', 'Toutes', d.cfg) + lab().CF.map((c) => opt(c.code, c.code, d.cfg)).join(''))}${sel('mk', 'Marché', opt('', 'Tous', d.mk) + lab().MKA.map((m) => opt(m.k, m.dl || m.k, d.mk)).join(''))}${sel('lg', 'Ligue', opt('', 'Toutes', d.lg) + lab().LG.map((l, i) => opt(i, l[0], d.lg)).join(''))}</div>
  <p class="mu" style="margin:8px 4px 14px">${ok ? `${n} match${n > 1 ? 'es' : ''} à venir concerné${n > 1 ? 's' : ''}` : 'Choisissez au moins un critère.'}</p>
  <b>Notifications</b>
  <div class="seg md" style="margin-top:8px">${modes.map((x) => `<button type="button" data-fm="${x[0]}" class="${d.mode === x[0] ? 'on' : ''}">${bellIcon(x[0])}${x[1]}</button>`).join('')}</div>
  ${d.mode === 'custom' ? `<div class="gp">${[['up', 'Nouveau match à venir'], ['res', 'Résultat du match'], ['rem', 'Rappel 1 h avant']].map((x) => `<button type="button" class="tg" style="width:100%" data-fe="${x[0]}"><span>${x[1]}</span><span class="sw ${d.ev[x[0]] ? 'on' : ''}"></span></button>`).join('')}</div><div class="chips" style="margin-top:10px"><span class="mu" style="align-self:center">Niveau :</span>${[['all', 'Tous'], ['mid', 'Moyen +'], ['high', 'Fort']].map((x) => `<button type="button" data-fn="${x[0]}" class="${d.min === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div>` : `<p class="mu" style="margin:8px 4px">${d.mode === 'all' ? 'Toutes les alertes de ce suivi (10 par jour maximum, tous suivis confondus).' : 'Le suivi reste dans Mes suivis, sans alerte.'}</p>`}
  <button type="button" class="cta ${ok ? '' : 'dis'}" data-fsave="1">${d.old ? 'Enregistrer' : 'Suivre'}</button>${d.old ? '<button type="button" class="cta s" style="color:var(--dn)" data-fdel="1">Ne plus suivre</button>' : ''}`;
  openCard(html);
}

export function saveF() {
  const d = state.fd;
  if (d.cfg == null && d.mk == null && d.lg == null) return;
  const k = fk(d.cfg, d.mk, d.lg);
  state.fw = state.fw.filter((x) => x.k !== d.old && x.k !== k);
  state.fw.push({ k, cfg: d.cfg, mk: d.mk, lg: d.lg, mode: d.mode, ev: d.ev, min: d.min });
  saveFollows();
  state.syncAlertFollows?.();
  closeCard();
  toast(d.old ? 'Suivi mis à jour.' : 'Suivi ajouté.');
  state.re?.();
  state.rerender?.();
}

export function delF() {
  state.fw = state.fw.filter((x) => x.k !== state.fd.old);
  saveFollows();
  state.syncAlertFollows?.();
  closeCard();
  toast('Vous ne suivez plus ceci.');
  state.re?.();
  state.rerender?.();
}

const mrow = (m) => `<div class="row"><span class="tm">${esc(m.tm)}</span><span class="grow"><b>${esc(m.h)} – ${esc(m.a)}</b><span class="mu"><i class="dot" style="background:${lab().LG[m.li]?.[1] || '#8a909c'}"></i>${esc(m.lg)} · ${esc(m.k)}</span><span class="mu">${esc(m.cc)}</span></span><span class="rt">${m.b == null ? '—' : sg(m.b - (m.p ?? 0))}<br><span class="mu">${m.b == null ? '—' : `${m.b} / ${m.p ?? '—'} %`}</span></span></div>`;

export function fwSheet() {
  state.re = fwSheet;
  const F = state.fw;
  if (!F.length) {
    const best = [...lab().CF].sort((a, b) => (b.t ?? -1) - (a.t ?? -1))[0]?.code || '';
    return `<h2 style="margin:0 0 6px">Mes suivis</h2><p class="mu">Suivez une configuration, un marché, une ligue ou une combinaison (par exemple le marché Buts en Ligue 1). Leurs prochains matchs apparaissent ici.</p><b>Pour commencer</b><div class="chips" style="margin-top:8px"><button type="button" data-fc="*|*|0">Ligue 1</button><button type="button" data-fc="*|Buts 2,5|*">Buts 2,5</button><button type="button" data-fc="*|Buts 2,5|0">Buts 2,5 · Ligue 1</button><button type="button" data-fc="${esc(best)}|*|*">Meilleure configuration</button></div>`;
  }
  const s = state.fs;
  const seen = new Set();
  const U = F.flatMap(fm)
    .filter((m) => m.up && !seen.has(m.fixtureId || `${m.h}|${m.a}|${m.d}`) && seen.add(m.fixtureId || `${m.h}|${m.a}|${m.d}`))
    .sort((a, b) => a.d - b.d || a.li - b.li || String(a.tm).localeCompare(String(b.tm)))
    .slice(0, 14);
  const groups = [];
  U.forEach((m) => {
    const last = groups[groups.length - 1];
    if (last && last.d === m.d) last.r.push(m);
    else groups.push({ d: m.d, r: [m] });
  });
  const body =
    s === 'up'
      ? groups.length
        ? groups.map((g) => `<div class="dh"><span>${fd(g.d)}</span><span>${g.r.length}</span></div><div class="gp">${g.r.map(mrow).join('')}</div>`).join('')
        : '<p class="mu">Aucun match à venir pour vos suivis.</p>'
      : `<div class="gp">${F.map((f) => {
          const ms = fm(f);
          const st = stats(ms);
          const roi = roiFor(f);
          const up = ms.filter((m) => m.up).length;
          return `<div class="row"><button type="button" class="grow" style="text-align:left" data-fo="${esc(f.k)}"><b>${esc(ftitle(f))}</b><span class="mu">${esc(ftype(f))} · ${st.n} joués · ${up} à venir</span></button><span class="rt ${tc(st.t)}">${st.t == null ? '—' : `${st.t} %`}<br><span class="mu ${roi == null ? '' : roi >= 0 ? 'up' : 'dn'}">ROI ${ro(roi)}</span></span><button type="button" class="ib2 on" data-fc="${esc(f.k)}" aria-label="Modifier le suivi">${bellIcon(f.mode)}</button></div>`;
        }).join('')}</div><p class="mu" style="margin-top:10px">Touchez la cloche pour régler les notifications d’un suivi.</p>`;
  return `<h2 style="margin:0 0 10px">Mes suivis</h2><div class="seg"><button type="button" data-fs="up" class="${s === 'up' ? 'on' : ''}">Prochains matchs</button><button type="button" data-fs="list" class="${s === 'list' ? 'on' : ''}">Suivis · ${F.length}</button></div>${body}`;
}

export function openMF(rawId) {
  const id = String(rawId);
  const f = state.mf.find((x) => x.id === id);
  state.md = f
    ? { id, old: true, mk: [...f.mk], mode: f.mode, ev: { ...f.ev }, th: f.th }
    : { id, old: false, mk: [], mode: 'all', ev: { th: true, nw: true, rem: true, res: false }, th: 2 };
  drawMF();
}

export function drawMF() {
  const d = state.md;
  const m = ecarts().find((x) => x.id === d.id);
  if (!m) return;
  const modes = [['all', 'Toutes'], ['custom', 'Perso'], ['none', 'Aucune']];
  const events = [
    ['th', 'Valeur nette au-dessus du seuil'],
    ['nw', m.pm ? 'Nouveau marché disponible' : 'Correspondance Polymarket trouvée'],
    ['rem', 'Rappel 1 h avant le match'],
    ['res', 'Résultat du signal'],
  ];
  const html = `<div style="display:flex;justify-content:space-between;align-items:center"><h2 style="margin:0">${d.old ? 'Modifier le suivi' : 'Suivre ce match'}</h2><button type="button" class="ib2" data-fclose="1" aria-label="Fermer">✕</button></div>
  <div class="mu" style="margin:2px 0 12px">${esc(m.h)} – ${esc(m.a)} · ${esc(m.lg)} · ${esc(m.t)}</div>
  <b>Marchés suivis</b><div class="chips" style="margin:8px 0 14px"><button type="button" data-mfk="" class="${d.mk.length ? '' : 'on'}">Tous</button>${m.mk.map((x) => `<button type="button" data-mfk="${esc(x.k)}" class="${d.mk.includes(x.k) ? 'on' : ''}">${esc(x.k)}${x.p == null ? ' · Betfair seul' : ''}</button>`).join('')}</div>
  <b>Notifications</b>
  <div class="seg md" style="margin-top:8px">${modes.map((x) => `<button type="button" data-mfm="${x[0]}" class="${d.mode === x[0] ? 'on' : ''}">${bellIcon(x[0])}${x[1]}</button>`).join('')}</div>
  ${d.mode === 'custom' ? `<div class="gp">${events.map((x) => `<button type="button" class="tg" style="width:100%" data-mfe="${x[0]}"><span>${x[1]}</span><span class="sw ${d.ev[x[0]] ? 'on' : ''}"></span></button>`).join('')}</div>${d.ev.th ? `<div class="chips" style="margin-top:10px"><span class="mu" style="align-self:center">Seuil :</span>${[2, 4, 6].map((x) => `<button type="button" data-mft="${x}" class="${d.th === x ? 'on' : ''}">${x} pts</button>`).join('')}</div>` : ''}` : `<p class="mu" style="margin:8px 4px">${d.mode === 'all' ? 'Écart, nouveaux marchés et résultat. 10 alertes par jour maximum.' : 'Le match reste dans vos matchs suivis, sans alerte.'}</p>`}
  <button type="button" class="cta" data-mfs="1">${d.old ? 'Enregistrer' : 'Suivre'}</button>${d.old ? '<button type="button" class="cta s" style="color:var(--dn)" data-mfd="1">Ne plus suivre</button>' : ''}`;
  openCard(html);
}

export function saveMF() {
  const d = state.md;
  state.mf = state.mf.filter((x) => x.id !== d.id);
  state.mf.push({ id: d.id, mk: d.mk, mode: d.mode, ev: d.ev, th: d.th });
  saveMatchFollows();
  state.syncAlertFollows?.();
  closeCard();
  toast(d.old ? 'Suivi mis à jour.' : 'Match suivi.');
  state.re?.();
  state.rerender?.();
}

export function delMF() {
  state.mf = state.mf.filter((x) => x.id !== state.md.id);
  saveMatchFollows();
  state.syncAlertFollows?.();
  closeCard();
  toast('Vous ne suivez plus ce match.');
  state.re?.();
  state.rerender?.();
}

export function mfSheet() {
  state.re = mfSheet;
  const F = state.mf.map((f) => ({ f, m: ecarts().find((x) => x.id === f.id) })).filter((x) => x.m);
  if (!F.length) {
    const suggestions = ecarts().filter((m) => m.tier === 1).slice(0, 3);
    return `<h2 style="margin:0 0 6px">Matchs suivis</h2><p class="mu">Suivez un match pour choisir ses marchés et être prévenu quand son écart évolue ou avant le coup d’envoi.</p>${suggestions.length ? `<b>Suggestions</b><div class="chips" style="margin-top:8px">${suggestions.map((m) => `<button type="button" data-mf="${esc(m.id)}">${esc(m.h)} – ${esc(m.a)}</button>`).join('')}</div>` : ''}`;
  }
  return `<h2 style="margin:0 0 10px">Matchs suivis · ${F.length}</h2><div class="gp">${F.map((x) => `<div class="row"><button type="button" class="grow" style="text-align:left" data-id="${esc(x.m.id)}"><b>${esc(x.m.h)} – ${esc(x.m.a)}</b><span class="mu">${esc(x.m.t)} · ${x.f.mk.length ? esc(x.f.mk.join(' · ')) : 'Tous les marchés'}</span></button><span class="rt">${x.m.n == null ? '—' : sg(x.m.n)}</span><button type="button" class="ib2 on" data-mf="${esc(x.m.id)}" aria-label="Modifier le suivi">${bellIcon(x.f.mode)}</button></div>`).join('')}</div>`;
}
