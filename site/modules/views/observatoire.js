// Observatoire des marchés (ex-Lab v2) : configurations, marchés, ligues et
// matchs. Aucune valeur absente n'est inventée : elle s'affiche « — ».
import { state } from '../state.js';
import { esc, FOOT, skeleton, errorState } from '../ui/format.js';
import { tc, pc, bc, pl, pg, ro, f3, isN, roiFrom, MIN_ROI_STAKED, RS, ROIN } from '../ui/metrics.js';
import { openSheet } from '../ui/sheet.js';
import { dateFmt } from '../i18n.js';
import { fbtn } from '../follows.js';
import { BLOCK_LABELS, goalsProfileLabel } from '../data.js';

const lab = () => state.data.lab || { CF: [], MKA: [], LG: [], matches: [], lgRows: [] };
// `Number.isFinite(+null)` vaut true : une valeur absente ne doit jamais
// s'afficher « 0 % ».
const pct = (x) => (isN(x) ? `${Math.round(x)}\u00a0%` : '—');
const mkt = (m) => m?.dl || m?.k || 'Marché';
// Les codes de production utilisent « | », la maquette utilisait « · ».
const lbl = (code) =>
  String(code || '')
    .split(/\s*[·|]\s*/)
    .map((p, i) => {
      const part = String(p).trim();
      return i === 3 ? goalsProfileLabel(part) : `${BLOCK_LABELS[i] || 'Marché'} ${part}`;
    })
    .join(' · ');

function stat3(x) {
  return `<div class="cmp c3"><div><span class="mu">Taux</span><b class="${tc(x.t)}">${pct(x.t)}</b></div><div><span class="mu">Précision</span><b style="color:${pc(x.br)}">${pl(x.br)}</b><span class="mu">Brier ${f3(x.br)}</span></div><div><span class="mu">ROI simulé</span><b class="${x.roi == null ? '' : x.roi >= 0 ? 'up' : 'dn'}">${ro(x.roi)}</b></div></div>`;
}

const roiRow = (x) =>
  `<span class="mu ${x.roi == null ? '' : x.roi >= 0 ? 'up' : 'dn'}">ROI ${ro(x.roi)}</span>`;

// Une ligne de match complète : score, mi-temps, favori, signature, marchés et
// contrôle du résultat. Le score affiché est celui de l'Observatoire, sans
// recoupement externe.
function matchRow(m) {
  const lg = lab().LG[m.li];
  const right = m.up
    ? `<span class="rt">${m.b == null ? '—' : `${m.b} / ${m.p ?? '—'} %`}<br><span class="mu">${esc(m.fav || '—')}</span></span>`
    : `<span class="rt">${esc(m.sc || '—')}${m.ht ? `<br><span class="mu">MT ${esc(m.ht)}</span>` : ''}<br><span class="pill ${m.res ? RS[m.res][1] : 'l'}">${m.res ? RS[m.res][0] : '—'}</span></span>`;
  return `<div class="row"><span class="tm">${esc(m.tm)}</span><span class="grow"><b>${esc(m.h)} – ${esc(m.a)}</b><span class="mu"><i class="dot" style="background:${lg?.[1] || '#8a909c'}"></i>${esc(m.lg)} · ${esc(m.cc)}</span><span class="mu">${m.marches == null ? '—' : `${m.marches} marchés`}${m.ver === true ? ' · vérifié' : ''}</span></span>${right}</div>`;
}

function matchGroups(list, limit) {
  const shown = limit ? list.slice(0, limit) : list;
  const groups = [];
  shown.forEach((m) => {
    const last = groups[groups.length - 1];
    if (last && last.d === m.d) last.r.push(m);
    else groups.push({ d: m.d, r: [m] });
  });
  if (!groups.length) return '<p class="mu">Aucun match pour ce filtre.</p>';
  return groups
    .map((g) => `<div class="dh"><span>${dateFmt(g.d, { weekday: 'long', day: 'numeric', month: 'long' })}</span><span>${g.r.length}</span></div><div class="gp">${g.r.map(matchRow).join('')}</div>`)
    .join('');
}

function cfgList() {
  const L = [...lab().CF].sort((a, b) => {
    if (state.so === 'br') return (a.br ?? 9) - (b.br ?? 9);
    if (state.so === 'roi') return (b.roi ?? -99) - (a.roi ?? -99);
    if (state.so === 'n') return (b.n ?? 0) - (a.n ?? 0);
    return (b.t ?? -1) - (a.t ?? -1);
  });
  return `<div class="chips"><span class="mu" style="align-self:center">Trier :</span>${[['t', 'Taux'], ['br', 'Précision'], ['roi', 'ROI'], ['n', 'Volume']].map((x) => `<button type="button" data-so="${x[0]}" class="${state.so === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div>
  ${L.length ? `<div class="card">${L.map((c, i) => `<button type="button" class="row" data-cfg="${esc(c.code)}"><span class="rk">${i + 1}</span><span class="grow"><b>${esc(c.code)}</b><span class="mu">${esc(lbl(c.code))}</span><span class="mu">${c.n} signaux · Précision ${pl(c.br)}</span><span class="mb"><i style="width:${pg(c.br)}%;background:${pc(c.br)}"></i></span></span><span class="rt ${tc(c.t)}">${pct(c.t)}<br>${roiRow(c)}</span></button>`).join('')}</div>` : '<p class="mu">Aucune configuration disponible.</p>'}`;
}

function mkList() {
  const L = [...lab().MKA].sort((a, b) => (b.t ?? -1) - (a.t ?? -1));
  return L.length
    ? `<div class="card">${L.map((m) => `<button type="button" class="row" data-mk="${esc(m.k)}"><span class="av" style="background:${bc(m.t)}">${esc(mkt(m)[0])}</span><span class="grow"><b>${esc(mkt(m))}</b><span class="mu">${m.n} signaux · Précision ${pl(m.br)}</span><span class="mb"><i style="width:${pg(m.br)}%;background:${pc(m.br)}"></i></span></span><span class="rt ${tc(m.t)}">${pct(m.t)}<br>${roiRow(m)}</span></button>`).join('')}</div>`
    : '<p class="mu">Aucun marché disponible.</p>';
}

function lgList() {
  const L = [...lab().lgRows].sort((a, b) => (b.t ?? -1) - (a.t ?? -1) || (b.n ?? 0) - (a.n ?? 0));
  return L.length
    ? `<div class="card">${L.map((x) => `<button type="button" class="row" data-lg="${x.i}"><span class="av" style="background:${x.col}">${esc(x.short)}</span><span class="grow"><b>${esc(x.name)}</b><span class="mu">${x.n ?? 0} signaux joués · ${(x.matchs || []).filter((m) => m.up).length} à venir · Précision ${pl(x.br)}</span><span class="mb"><i style="width:${pg(x.br)}%;background:${pc(x.br)}"></i></span></span><span class="rt ${tc(x.t)}">${pct(x.t)}<br>${roiRow(x)}</span></button>`).join('')}</div>`
    : '<p class="mu">Aucune ligue disponible.</p>';
}

// Vue « Matchs » : toutes les observations, avec filtres ligue / statut / date.
function matchView() {
  const lm = state.lm;
  let list = [...lab().matches];
  if (lm.lg !== 'all') list = list.filter((m) => String(m.li) === String(lm.lg));
  if (lm.when === 'up') list = list.filter((m) => m.up);
  if (lm.when === 'past') list = list.filter((m) => !m.up);
  if (lm.date !== 'all') list = list.filter((m) => String(m.tm) === String(lm.date));
  const asc = lm.when === 'up';
  list.sort((a, b) => (asc ? a.d - b.d : b.d - a.d) || a.li - b.li || String(a.tm).localeCompare(String(b.tm)));
  const dates = [...new Set(lab().matches.map((m) => String(m.tm)).filter(Boolean))].sort().reverse();
  return `<div class="seg">${[['all', 'Tous'], ['up', 'À venir'], ['past', 'Joués']]
    .map(([v, label]) => `<button type="button" data-lmw="${v}" class="${lm.when === v ? 'on' : ''}">${label}</button>`)
    .join('')}</div>
  <div class="chips lgc"><button type="button" data-lmlg="all" class="${lm.lg === 'all' ? 'on' : ''}">Toutes</button>${lab().LG.map((l, i) => `<button type="button" data-lmlg="${i}" class="${String(lm.lg) === String(i) ? 'on' : ''}"><i class="dot" style="background:${l[1]}"></i>${esc(l[0])}</button>`).join('')}</div>
  <div class="chips"><button type="button" data-lmdate="all" class="${lm.date === 'all' ? 'on' : ''}">Toutes les dates</button>${dates.slice(0, 24).map((d) => `<button type="button" data-lmdate="${esc(d)}" class="${lm.date === d ? 'on' : ''}">${esc(d)}</button>`).join('')}</div>
  ${matchGroups(list, lm.more ? 0 : 20)}
  ${!lm.more && list.length > 20 ? `<button type="button" class="cta s" data-lmmore="1">Afficher les ${list.length - 20} autres</button>` : ''}`;
}

export function renderObservatoire() {
  if (!state.data.lab) return skeleton() + FOOT;
  if (state.error?.lab) return errorState(state.error.lab);
  const best = [...lab().CF].sort((x, y) => (y.t ?? -1) - (x.t ?? -1))[0];
  const bestT = best?.t;
  const up = lab().matches.filter((m) => m.up).length;
  return `${best ? `<div class="hero"><div class="mu">Meilleure configuration</div><div class="big">${Number.isFinite(bestT) ? Math.round(bestT) : '—'}<small> %</small></div><div class="mu">${esc(best.code)} · ${best.n} signaux</div></div>` : ''}
  <div class="seg"><button type="button" data-seg="cfg" class="${state.lseg === 'cfg' ? 'on' : ''}">Configurations</button><button type="button" data-seg="mk" class="${state.lseg === 'mk' ? 'on' : ''}">Marchés</button><button type="button" data-seg="lg" class="${state.lseg === 'lg' ? 'on' : ''}">Ligues</button><button type="button" data-seg="ma" class="${state.lseg === 'ma' ? 'on' : ''}">Matchs · ${lab().matches.length}</button></div>
  ${state.lseg === 'cfg' ? cfgList() : state.lseg === 'mk' ? mkList() : state.lseg === 'lg' ? lgList() : matchView()}
  <p class="mu" style="padding:0 6px 8px">Précision : plus la jauge est pleine, plus les probabilités étaient justes (Brier dans le détail). ROI : simulation à mise fixe sur le passé, instable sur petit échantillon.</p>
  <p class="mu" style="padding:0 6px 8px">ROI affiché à partir de 10 signaux cotés. À défaut de cote de clôture, le calcul utilise la cote enregistrée lors de la collecte du match.${up ? ` ${up} matchs à venir.` : ''}</p>${lab().roiGlobal == null ? `<p class="warn">${esc(lab().roiAvertissement || 'ROI indisponible : aucune cote disponible.')}</p>` : ''}${FOOT}`;
}

function mkPart(c) {
  return `<b>Performance par marché</b>${(c.mk || []).map((m) => `<div class="row" style="display:block"><div style="display:flex;justify-content:space-between"><span>${esc(mkt(m))}</span><b class="${tc(m.t)}">${pct(m.t)}</b></div><span class="mb"><i style="width:${pg(m.br)}%;background:${pc(m.br)}"></i></span><span class="mu">${m.n} signaux · Précision ${pl(m.br)} (Brier ${f3(m.br)}) · ROI ${ro(m.roi)}</span>${m.n < 15 ? '<div class="warn">Échantillon faible : à interpréter avec prudence.</div>' : ''}</div>`).join('') || '<p class="mu">Aucune donnée par marché.</p>'}`;
}

function lgPart(c) {
  const rows = lab().lgRows.map((l) => {
    const own = (l.matchs || []).filter((m) => m.cc === c.code);
    const played = own.filter((m) => !m.up);
    const v = played.filter((m) => m.res === 'c' || m.res === 'i');
    const ok = v.filter((m) => m.res === 'c').length;
    const scored = v.filter((m) => m.b != null);
    return {
      ...l,
      n: played.length,
      t: v.length ? Math.round((ok / v.length) * 100) : null,
      br: scored.length ? Math.round((scored.reduce((s, m) => s + (m.b / 100 - (m.res === 'c' ? 1 : 0)) ** 2, 0) / scored.length) * 1000) / 1000 : null,
      // ROI de la configuration dans cette ligue, pas le ROI global. Le seuil
      // porte sur les paris cotés renvoyés par le serveur (`staked`).
      roi: roiFrom(c.roiLigue?.[l.name], MIN_ROI_STAKED),
    };
  }).filter((x) => x.n > 0).sort((a, b) => (b.t ?? -1) - (a.t ?? -1));
  return `<b>Performance par ligue</b>${rows.map((x) => `<button type="button" class="row" data-cst="ma" data-cl="${x.i}" data-cw="past"><span class="dot" style="background:${x.col};width:12px;height:12px"></span><span class="grow"><b>${esc(x.name)}</b><span class="mu">${x.n} matchs joués · Précision ${pl(x.br)}</span></span><span class="rt ${tc(x.t)}">${pct(x.t)}<br>${roiRow(x)}</span></button>`).join('') || '<p class="mu">Aucune ligue pour cette configuration.</p>'}<p class="mu">Touchez une ligue pour voir ses matchs.</p>`;
}

function maPart(c) {
  const s = state.cs;
  const all = lab().matches.filter((m) => m.cc === c.code);
  const up = all.filter((m) => m.up);
  const pa = all.filter((m) => !m.up);
  const fu = s.when === 'up';
  const f = (fu ? up : pa).filter((m) => s.lg === 'all' || m.li === s.lg).sort((a, b) => (fu ? a.d - b.d : b.d - a.d) || a.li - b.li || String(a.tm).localeCompare(String(b.tm)));
  return `<div class="seg"><button type="button" data-cw="up" class="${fu ? 'on' : ''}">À venir · ${up.length}</button><button type="button" data-cw="past" class="${fu ? '' : 'on'}">Joués · ${pa.length}</button></div>
  <div class="chips lgc"><button type="button" data-cl="all" class="${s.lg === 'all' ? 'on' : ''}">Toutes</button>${lab().LG.map((l, i) => `<button type="button" data-cl="${i}" class="${s.lg === i ? 'on' : ''}"><i class="dot" style="background:${l[1]}"></i>${esc(l[0])}</button>`).join('')}</div>
  ${matchGroups(f, s.more ? 0 : 10)}
  ${!fu && !s.more && f.length > 10 ? `<button type="button" class="cta s" data-cmore="1">Afficher les ${f.length - 10} autres</button>` : ''}`;
}

export function cfgSheet(code, opts = {}) {
  state.cs = state.cs?.code === code ? state.cs : { code, tab: opts.tab || 'mk', when: 'up', lg: opts.lg ?? 'all', more: false };
  const s = state.cs;
  const c = lab().CF.find((x) => x.code === code);
  if (!c) return '<h2>Configuration introuvable</h2>';
  const followLg = s.tab === 'ma' && s.lg !== 'all' ? s.lg : null;
  return `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px"><div style="min-width:0"><div class="mu">Configuration</div><h2 style="margin:2px 0 4px;overflow-wrap:anywhere">${esc(c.code)}</h2><div class="mu">${esc(lbl(c.code))}</div></div>${fbtn(c.code, null, followLg)}</div>
  ${stat3(c)}<div class="seg">${[['mk', 'Marchés'], ['lg', 'Ligues'], ['ma', 'Matchs']].map((t) => `<button type="button" data-cst="${t[0]}" class="${s.tab === t[0] ? 'on' : ''}">${t[1]}</button>`).join('')}</div>
  ${s.tab === 'mk' ? mkPart(c) : s.tab === 'lg' ? lgPart(c) : maPart(c)}${s.tab === 'ma' ? '' : ROIN}`;
}

function statsOf(list) {
  const played = list.filter((m) => !m.up);
  const v = played.filter((m) => m.res === 'c' || m.res === 'i');
  const ok = v.filter((m) => m.res === 'c').length;
  const scored = v.filter((m) => m.b != null);
  return {
    n: played.length,
    t: v.length ? Math.round((ok / v.length) * 100) : null,
    br: scored.length ? Math.round((scored.reduce((s, m) => s + (m.b / 100 - (m.res === 'c' ? 1 : 0)) ** 2, 0) / scored.length) * 1000) / 1000 : null,
  };
}

export function lgSheet(i) {
  const row = lab().lgRows.find((x) => x.i === i);
  const fallback = lab().LG[i];
  if (!row && !fallback) return '<h2>Ligue introuvable</h2>';
  const name = row?.name || fallback?.[0] || '—';
  const all = lab().matches.filter((m) => m.li === i);
  const stats = row || statsOf(all);
  const ordered = [...all].sort((a, b) => (b.d - a.d) || a.li - b.li || String(a.tm).localeCompare(String(b.tm)));
  const best = lab().CF.map((c) => {
    const own = all.filter((m) => m.cc === c.code);
    const s = statsOf(own);
    return { code: c.code, n: s.n, t: s.t };
  }).filter((x) => x.n > 0).sort((a, b) => (b.t ?? -1) - (a.t ?? -1)).slice(0, 8);
  return `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px"><div style="min-width:0"><div class="mu">Ligue</div><h2 style="margin:2px 0 4px">${esc(name)}</h2><div class="mu">${stats.n ?? 0} signaux joués · ${all.filter((m) => m.up).length} à venir</div></div>${fbtn(null, null, i)}</div>
  ${stat3(stats)}${ROIN}<b>Matchs de cette ligue</b>${matchGroups(ordered, 20)}${ordered.length > 20 ? `<p class="mu">${ordered.length - 20} matchs supplémentaires visibles dans l’onglet Matchs.</p>` : ''}
  <b style="display:block;margin-top:10px">Meilleures configurations dans cette ligue</b>${best.map((x, k) => `<button type="button" class="row" data-cfg="${esc(x.code)}" data-cft="ma" data-cfw="past" data-cfl="${i}"><span class="rk">${k + 1}</span><span class="grow"><b>${esc(x.code)}</b><span class="mu">${x.n} match${x.n > 1 ? 's' : ''} joué${x.n > 1 ? 's' : ''} · ${pct(x.t)}</span></span></button>`).join('') || '<p class="mu">Pas encore de match joué dans cette ligue.</p>'}`;
}

export function mkSheet(k) {
  const m = lab().MKA.find((x) => x.k === k || x.dl === k);
  if (!m) return '<h2>Marché introuvable</h2>';
  const L = lab().CF.map((c) => {
    const found = (c.mk || []).find((x) => x.k === m.k);
    return found ? { code: c.code, ...found } : null;
  }).filter(Boolean).sort((a, b) => (b.t ?? -1) - (a.t ?? -1));
  return `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px"><div><div class="mu">Marché</div><h2 style="margin:2px 0 4px">${esc(mkt(m))}</h2></div>${fbtn(null, m.k, null)}</div>
  ${stat3(m)}${ROIN}<b>Configurations classées sur ce marché</b>${L.map((x, i) => `<button type="button" class="row" data-cfg="${esc(x.code)}"><span class="rk">${i + 1}</span><span class="grow"><b>${esc(x.code)}</b><span class="mu">${x.n} signaux · Précision ${pl(x.br)}</span><span class="mb"><i style="width:${pg(x.br)}%;background:${pc(x.br)}"></i></span></span><span class="rt ${tc(x.t)}">${pct(x.t)}<br>${roiRow(x)}</span></button>`).join('') || '<p class="mu">Aucune configuration pour ce marché.</p>'}`;
}

export function openLabDetail(ref) {
  const [kind, value] = String(ref).split('|');
  const html = kind === 'cfg' ? cfgSheet(value) : kind === 'mk' ? mkSheet(value) : lgSheet(Number(value));
  openSheet(html, { label: 'Détail Observatoire' });
}
