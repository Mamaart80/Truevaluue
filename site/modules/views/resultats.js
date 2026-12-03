import { state } from '../state.js';
import { esc, f1, sg } from '../ui/format.js';
import { dateFmt } from '../i18n.js';
import { lvl, RS } from '../ui/metrics.js';
import { lgInfo } from '../data.js';

const norm = (v) =>
  String(v || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

export function isFollowedResult(m) {
  const ids = new Set(state.mf.map((f) => f.id));
  return (state.cache.ec?.matches || []).some(
    (e) => ids.has(e.id) && norm(e.h) === norm(m.h) && norm(e.a) === norm(m.a)
  );
}

function row(m) {
  const live = m.st === 'live';
  const li = lgInfo(m.lg);
  return `<button type="button" class="row" data-id="${esc(m.id)}" data-from="rs"><span class="tm" style="${live ? 'color:var(--dn);font-weight:700' : ''}">${live ? esc(m.min || 'En jeu') : 'FT'}</span><span class="grow"><b>${esc(m.h)} – ${esc(m.a)}</b><span class="mu"><i class="dot" style="background:${li.col}"></i>${esc(m.lg)}${isFollowedResult(m) ? ' · ♥' : ''}</span></span><span class="rt">${esc(m.sc)}<br><span class="pill ${live ? 'm' : m.res ? RS[m.res][1] : 'l'}">${live ? 'En jeu' : m.res ? RS[m.res][0] : '—'}</span></span></button>`;
}

export function renderResultats() {
  const all = state.data.rs?.items || [];
  const rf = state.rf;
  const gb = state.rg;
  const liveCount = all.filter((m) => m.st === 'live').length;
  const L = all.filter(
    (m) => rf === 'all' || (rf === 'live' && m.st === 'live') || (rf === 'fw' && isFollowedResult(m))
  );
  const sig = (m) => (m.st === 'live' ? 'En jeu' : m.res ? RS[m.res][0] : 'Résultat');
  const byDate = (x, y) => y.d - x.d;
  const G = [];
  if (gb === 'd') {
    L.sort((x, y) => (y.st === 'live') - (x.st === 'live') || y.d - x.d).forEach((m) => {
      const k = m.st === 'live' ? 'live' : m.t || String(m.d);
      const last = G[G.length - 1];
      if (last && last.k === k) last.r.push(m);
      else G.push({ k, label: k === 'live' ? '● En direct' : dateFmt(m.d, { weekday: 'long', day: 'numeric', month: 'long' }), r: [m], live: k === 'live' });
    });
  } else {
    const key = gb === 'l' ? (m) => m.lg : gb === 'm' ? (m) => m.k || '—' : sig;
    const ord = gb === 'l' ? [...new Set(L.map((m) => m.lg))].sort((a, b) => String(a).localeCompare(String(b), 'fr')) : gb === 'm' ? [...new Set(L.map((m) => m.k || '—'))] : ['En jeu', 'Confirmé', 'Infirmé', 'Remboursé', 'Résultat'];
    ord.forEach((k) => {
      const r = L.filter((m) => key(m) === k).sort(byDate);
      if (r.length) G.push({ k, label: k, r });
    });
  }
  G.forEach((g) => {
    // Seuls les résultats de signal réellement évalués comptent : les lignes
    // ESPN sans résultat de signal ne doivent pas tirer le taux vers 0 %.
    const v = g.r.filter((m) => m.res === 'c' || m.res === 'i');
    const ok = v.filter((m) => m.res === 'c').length;
    g.sub = gb !== 'd' && gb !== 's' && v.length ? `${Math.round((ok / v.length) * 100)}\u00a0% confirmés · ${g.r.length}` : `${g.r.length}`;
  });
  const lim = gb === 'd' ? 99 : 5;
  const body = G.length
    ? G.map((g) => {
        const shown = state.rx[g.k] || g.r.length <= lim + 1 ? g.r : g.r.slice(0, lim);
        return `<div class="dh"><b style="color:${g.live || g.k === 'En jeu' ? 'var(--dn)' : 'var(--tx)'}">${esc(g.label)}</b><span>${g.sub}</span></div><div class="card" style="padding:4px 14px">${shown.map(row).join('')}${shown.length < g.r.length ? `<button type="button" class="cta s" style="margin:6px 0 10px" data-rx="${esc(g.k)}">Voir les ${g.r.length - shown.length} autres</button>` : ''}</div>`;
      }).join('')
    : `<p class="mu">${rf === 'fw' ? 'Aucun résultat pour vos matchs suivis. Suivez un match depuis l’onglet Écarts.' : 'Aucun résultat disponible pour le moment.'}</p>`;
  return `${state.error?.rs ? `<div class="bn down" role="alert">${esc(state.error.rs)}</div>` : ''}
  <div class="chips lgc"><span class="mu" style="align-self:center">Trier :</span>${[['d', 'Date'], ['l', 'Ligue'], ['m', 'Marché'], ['s', 'Signal']].map((x) => `<button type="button" data-rg="${x[0]}" class="${gb === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div>
  <div class="chips lgc">${[['all', 'Tous'], ['live', `Direct · ${liveCount}`], ['fw', '♥ Suivis']].map((x) => `<button type="button" data-rf="${x[0]}" class="${rf === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div>
  ${body}<p class="foot">Scores : ESPN, à défaut la source de données de l’Observatoire.</p>`;
}

export function renderResultDetail(m) {
  const [label, cls] = lvl(m.n);
  const live = m.st === 'live';
  return `<div class="mu">${esc(m.lg)} · ${esc(m.src)}</div><h2 style="margin:2px 0 4px">${esc(m.h)} – ${esc(m.a)}</h2>
  ${live ? `<div class="row"><span class="grow">En direct</span><b style="color:var(--dn)">${esc(m.sc)} · ${esc(m.min || '—')}</b></div>` : `<div class="row"><span class="grow">Score final</span><b>${esc(m.sc)}</b></div>`}
  ${m.res ? `<div class="row"><span class="grow">Résultat du signal</span><span class="pill ${RS[m.res][1]}">${RS[m.res][0]}</span></div>` : '<p class="mu">Résultat du signal non disponible pour cette source.</p>'}
  ${m.k ? `<div class="row"><span class="grow">${esc(m.k)}</span><b class="${m.n >= 0 ? 'up' : 'dn'}">${m.n == null ? '—' : sg(m.n)}</b></div>` : ''}
  ${m.b != null || m.p != null ? `<div class="mu">Betfair ${f1(m.b)} % · Polymarket ${f1(m.p)} %</div>` : ''}
  <div class="row"><span class="grow">Source du score</span><b>${esc(m.src)}</b></div>
  <span class="pill ${cls}">${label}</span>`;
}
