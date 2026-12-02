import { state } from '../state.js';
import { esc, f1, sg, int, sourceBanner, FOOT, skeleton, errorState } from '../ui/format.js';
import { lvl, col, ini, f3, pl, pc, RS, ROIN } from '../ui/metrics.js';
import { lgInfo } from '../data.js';
import { renderResultats } from './resultats.js';

export function ecartRow(m) {
  const [label, cls] = lvl(m.n);
  const li = lgInfo(m.lg);
  const followed = state.mf.some((f) => f.id === m.id);
  const markets = m.mk.length > 1 ? `${m.mk.length} marchés` : m.i || 'Marché';
  return `<button type="button" class="row" data-id="${esc(m.id)}"><span class="av" style="background:${li.col}">${esc(ini(m.lg || m.h))}</span><span class="grow"><b>${esc(m.h)} – ${esc(m.a)}</b><span class="mu">${followed ? '♥ ' : ''}${esc(markets)} · ${esc(m.t)}</span></span><span class="rt ${m.n >= 0 ? 'up' : 'dn'}">${m.n == null ? '—' : sg(m.n)}<br><span class="pill ${cls}">${label}</span></span></button>`;
}

function tiers(M) {
  const L = M.filter((m) => state.lv === 'all' || (m.n != null && lvl(m.n)[1] === state.lv));
  return [
    { a: 'Prioritaires', b: 'Plusieurs marchés + Polymarket', r: L.filter((m) => m.tier === 1) },
    { a: 'Plusieurs marchés', b: 'Sans Polymarket', r: L.filter((m) => m.tier === 2) },
    { a: 'Autres écarts', b: 'Un seul marché', r: L.filter((m) => m.tier === 3) },
  ]
    .map((x) => ({ ...x, r: x.r.sort((u, v) => (v.n ?? -99) - (u.n ?? -99) || v.liq - u.liq) }))
    .filter((x) => x.r.length);
}

function heatmap(HM, avg) {
  if (!HM.length) return '';
  return `<div class="card"><div class="ct"><b>Carte des écarts</b>${avg === null ? '' : `<span class="mu">Moyenne ${sg(avg)}</span>`}</div><div class="heat">${HM.map((m) => {
    const sp = m.liq > 30000 ? 'span 3' : m.liq > 10000 ? 'span 2' : 'span 1';
    return `<button type="button" data-id="${esc(m.id)}" style="background:${col(m.n)};grid-column:${sp};grid-row:${m.liq > 30000 ? 'span 2' : 'span 1'}">${esc(ini(m.h))}<span>${m.n == null ? '—' : f1(m.n)}</span></button>`;
  }).join('')}</div></div><p class="mu" style="padding:0 6px 10px">La taille montre la liquidité, la couleur la valeur nette.</p>`;
}

function bilanView() {
  const data = state.data.bi;
  if (!data) return skeleton() + FOOT;
  const { st, F, avertissement } = data;
  if (state.error?.bi) return errorState(state.error.bi);
  const R = [
    ['Confirmés', st.ok, '#2fa05a'],
    ['Infirmés', st.bad, '#d6423a'],
    ['Remboursés', st.rf, '#8a909c'],
  ];
  const pcnt = (x) => (st.d ? Math.round((x / st.d) * 100) : 0);
  const sh = state.emore ? F : F.slice(0, 8);
  return `<div class="chips">${[['7', '7 jours'], ['30', '30 jours'], ['all', 'Tout']].map((x) => `<button type="button" data-per="${x[0]}" class="${state.per === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div>
  ${sourceBanner(state.data.sources)}
  <div class="card"><div class="ct"><b>Répartition</b><span class="mu">${st.t == null ? '—' : `${st.t}\u00a0%`} confirmés</span></div>${R.map((x) => `<div style="display:flex;justify-content:space-between"><span>${x[0]}</span><b>${x[1]} · ${pcnt(x[1])}\u00a0%</b></div><div class="bar"><i style="width:${pcnt(x[1])}%;background:${x[2]}"></i></div>`).join('')}</div>
  <div class="card"><div class="ct"><b>Qui était le plus juste ?</b></div><div class="cmp" style="margin:0"><div><span class="mu">Betfair</span><b style="color:${pc(st.bb)}">${pl(st.bb)}</b><span class="mu">Brier ${f3(st.bb)}</span></div><div><span class="mu">Polymarket</span><b style="color:${pc(st.bp)}">${pl(st.bp)}</b><span class="mu">Brier ${f3(st.bp)}</span></div></div>${st.precision_warning ? `<div class="warn">${esc(st.precision_warning)}</div>` : ''}</div>
  <div class="card"><div class="ct"><b>ROI simulé</b></div><div class="cmp" style="margin:0 0 8px"><div><span class="mu">Résultat</span><b class="${st.roi >= 0 ? 'up' : 'dn'}">${st.roi == null ? '—' : `${st.roi > 0 ? '+' : ''}${f1(st.roi)} u`}</b></div><div><span class="mu">Signaux évalués</span><b>${st.roi_n ?? st.d}</b></div></div>${ROIN}${avertissement ? `<p class="mu">${esc(avertissement)}</p>` : ''}</div>
  <div class="card"><div class="ct"><b>Signaux clôturés</b><span class="mu">${F.length}</span></div>${F.length ? `${sh.map(hrow).join('')}${!state.emore && F.length > 8 ? `<button type="button" class="cta s" data-emore="1">Afficher les ${F.length - 8} autres</button>` : ''}` : '<p class="mu">Aucun signal clôturé sur cette période.</p>'}</div>
  ${state.per !== 'all' ? '<p class="mu" style="padding:0 6px">Les statistiques globales couvrent tous les signaux ; la liste est filtrée par période.</p>' : ''}${FOOT}`;
}

function hrow(m) {
  const li = lgInfo(m.lg);
  return `<button type="button" class="row" data-id="${esc(m.id)}" data-from="bi"><span class="av" style="background:${li.col}">${esc(ini(m.h))}</span><span class="grow"><b>${esc(m.h)} – ${esc(m.a)}</b><span class="mu">${esc(m.t)} · ${esc(m.i)}</span></span><span class="rt">${esc(m.sc)}<br>${m.res ? `<span class="pill ${RS[m.res][1]}">${RS[m.res][0]}</span>` : '<span class="mu">—</span>'}</span></button>`;
}

function ecartsView() {
  const data = state.data.ec;
  if (!data) return skeleton() + FOOT;
  if (state.error?.ec) return errorState(state.error.ec);
  const M = data.matches || [];
  const avs = M.filter((m) => m.n != null);
  const avg = avs.length ? avs.reduce((s, m) => s + m.n, 0) / avs.length : null;
  const groups = tiers(M);
  const HM = M.filter((m) => m.n != null && m.pm);
  return `<div class="chips">${[['all', 'Tous'], ['f', 'Fort'], ['m', 'Moyen'], ['l', 'Faible']].map((x) => `<button type="button" data-lv="${x[0]}" class="${state.lv === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div>
  ${sourceBanner(state.data.sources)}
  ${groups.length ? groups.map((x) => `<div class="dh"><b style="color:var(--tx)">${x.a}</b><span>${x.b}</span></div><div class="card" style="padding:4px 14px">${x.r.map(ecartRow).join('')}</div>`).join('') : '<p class="mu">Aucun écart pour ce filtre.</p>'}
  ${heatmap(HM, avg)}${FOOT}`;
}

export function renderEcarts() {
  const live = (state.data.rs?.items || []).some((m) => m.st === 'live');
  const seg = `<div class="seg"><button type="button" data-es="en" class="${state.eseg === 'en' ? 'on' : ''}">Écarts · ${state.data.ec?.matches?.length ?? 0}</button><button type="button" data-es="rs" class="${state.eseg === 'rs' ? 'on' : ''}">Résultats${live ? '<i class="dot" style="background:var(--dn);margin:0 0 1px 6px"></i>' : ''}</button><button type="button" data-es="bi" class="${state.eseg === 'bi' ? 'on' : ''}">Bilan</button></div>`;
  const body = state.eseg === 'rs' ? renderResultats() : state.eseg === 'bi' ? bilanView() : ecartsView();
  return seg + body;
}

export function renderDetail(m) {
  const tierLabel = ['', 'Prioritaire', 'Plusieurs marchés', 'Un seul marché'][m.tier] || '';
  const followed = state.mf.some((f) => f.id === m.id);
  const btn = m.res
    ? ''
    : `<button type="button" class="fb ${followed ? 'on' : ''}" data-mf="${esc(m.id)}">${followed ? 'Suivi ▾' : 'Suivre'}</button>`;
  return `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px"><div style="min-width:0"><div class="mu">${esc(m.lg)} · ${esc(m.t)}</div><h2 style="margin:2px 0 4px">${esc(m.h)} – ${esc(m.a)}</h2></div>${btn}</div>
  ${tierLabel ? `<span class="pill ${['', 'f', 'm', 'l'][m.tier] || 'l'}">${tierLabel}</span>` : ''}
  <div style="margin-top:10px"><b>Marchés</b>${(m.mk || []).map((k) => {
    const [l, c] = lvl(k.n);
    return `<div class="row" style="display:block"><div style="display:flex;justify-content:space-between;align-items:center"><b>${esc(k.k)}</b><span>${k.n == null ? '' : `<b class="${k.n >= 0 ? 'up' : 'dn'}">${sg(k.n)}</b> `}<span class="pill ${c}">${l}</span></span></div><span class="mu">Betfair ${k.b == null ? '—' : `${f1(k.b)}\u00a0%`}${k.p != null ? ` · Polymarket ${f1(k.p)}\u00a0% · spread ${k.sp == null ? '—' : f1(k.sp)} pts` : ' · pas de correspondance Polymarket'}</span></div>`;
  }).join('') || '<p class="mu">Aucun marché disponible.</p>'}</div>
  <div class="row"><span class="grow">Liquidité</span><b>${int(m.liq)} ${'$'}${m.liq < 5000 ? ' · limitée' : ''}</b></div>
  ${m.st === 'live' ? `<div class="row"><span class="grow">En direct</span><b>${esc(m.sc)} · ${esc(m.min)}</b></div>` : ''}
  ${m.src ? `<div class="row"><span class="grow">Source du score</span><b>${esc(m.src)}</b></div>` : ''}
  ${m.res ? `<div class="row"><span class="grow">Résultat</span><b>${esc(m.sc)}</b><span class="pill ${RS[m.res][1]}">${RS[m.res][0]}</span></div>` : ''}${FOOT}`;
}
