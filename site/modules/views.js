// Écrans de la nouvelle interface : Accueil (résultats en avant),
// Configurations, Marchés, Ligues, Matchs, Suivis et Réglages.
// Chaque détail est une page (#/...), accessible par le bouton retour.

import { state, isFollowing } from './state.js';
import {
  esc, fmtPct, fmt1, fmtInt, fmtBrier, fmtRoi, roiFrom, precisionLabel, precisionColor,
  precisionBar, signatureLabel, marketLabel, goalMarketLabel,
  evaluableStats, dayLabel, timeLabel, followMatches, followRoi, followTitle, leagueStyle,
  buildExplorerRows, decodeSignature,
} from './core.js';

const FOOT = 'Outil d’analyse statistique · Réservé aux 18+ · Aucun gain garanti · Informations indicatives, pas un conseil en paris.';
const enc = encodeURIComponent;

export const configHref = (code) => `#/configuration/${enc(code)}`;
export const marketHref = (key) => `#/marche/${enc(key)}`;
export const leagueHref = (name) => `#/ligue/${enc(name)}`;
export const zoneHref = (name) => `#/zone/${enc(name)}`;
const zoneOfLeague = (name) => {
  const n = String(name || '').trim();
  const i = n.indexOf(':');
  return i > 0 ? n.slice(0, i).trim() : n;
};
export const matchHref = (id) => `#/match/${enc(id)}`;

function pageHead(title, sub = '', backHref = null, backLabel = 'Retour') {
  return `<div class="page-head">
    ${backHref ? `<a class="back-link" href="${backHref}">← ${esc(backLabel)}</a>` : ''}
    <h1 tabindex="-1">${esc(title)}</h1>
    ${sub ? `<p class="page-sub">${esc(sub)}</p>` : ''}
  </div>`;
}

const meter = (br) =>
  `<span class="meter" aria-hidden="true"><i style="width:${precisionBar(br)}%;background:${precisionColor(br)}"></i></span>`;

const tauxClass = (t) => (!isNumSafe(t) ? '' : t >= 60 ? 'good' : t >= 52 ? '' : 'bad');
const isNumSafe = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(+v);

function sampleBadge(joues) {
  if (!isNumSafe(joues)) return '';
  if (joues === 0) return '<span class="badge muted">Aucun match joué</span>';
  if (joues < 30) return `<span class="badge warn">Petit échantillon (${joues} joués)</span>`;
  return '';
}

function roiHtml(roi) {
  if (roi == null) return '<span class="muted">ROI —</span>';
  return `<span class="${roi >= 0 ? 'good' : 'bad'}">ROI ${fmtRoi(roi)}</span>`;
}

function followButton({ cfg = null, mk = null, lg = null }, label) {
  const on = isFollowing(cfg, mk, lg);
  const attrs = [
    cfg ? `data-cfg="${esc(cfg)}"` : '',
    mk ? `data-mk="${esc(mk)}"` : '',
    lg ? `data-lg="${esc(lg)}"` : '',
  ].join(' ');
  const text = label || (on ? '✓ Suivi' : 'Suivre');
  return `<button type="button" class="btn ${on ? 'btn-on' : ''}" data-action="follow" ${attrs} aria-pressed="${on}">${esc(text)}</button>`;
}

export function loadingHtml() {
  return `${pageHead('Observatoire des marchés', 'Chargement des données…')}
    <div class="skeleton" aria-hidden="true"></div><div class="skeleton" aria-hidden="true"></div><div class="skeleton" aria-hidden="true"></div>
    <p class="foot">${FOOT}</p>`;
}

export function errorHtml(message) {
  return `${pageHead('Données indisponibles')}
    <div class="alert alert-bad" role="alert">${esc(message || 'Erreur réseau.')}</div>
    <button type="button" class="btn btn-primary" data-action="refresh">Réessayer</button>
    <p class="foot">${FOOT}</p>`;
}

export function notFoundHtml(what = 'Cet élément') {
  return `${pageHead('Introuvable', `${what} n’existe plus dans les données chargées ou n’a jamais été observé.`)}
    <p><a class="btn" href="#/">Retour à l’accueil</a></p><p class="foot">${FOOT}</p>`;
}

/* ---------- Lignes de matchs ---------- */

function matchRow(m) {
  const st = leagueStyle(m.league);
  const right = m.up
    ? `<span class="mrow-metric"><span class="muted">Favori</span><b>${esc(m.favLabel || '—')}</b><span class="muted">${m.favProb == null ? '' : `${fmt1(m.favProb)}\u00a0%`}</span></span>`
    : `<span class="mrow-metric"><b class="score">${esc(m.score || '—')}</b>${
        m.res === 'c' ? '<span class="badge good">Confirmé</span>'
        : m.res === 'i' ? '<span class="badge bad">Infirmé</span>'
        : '<span class="badge muted">Non évaluable</span>'
      }</span>`;
  return `<a class="mrow" href="${matchHref(m.id)}">
    <span class="mrow-time">${esc(timeLabel(m.at))}</span>
    <span class="mrow-main">
      <b>${esc(m.home)} – ${esc(m.away)}</b>
      <span class="muted"><i class="dot" style="background:${st.color}"></i>${esc(m.league)}${m.ht ? ` · MT ${esc(m.ht)}` : ''}</span>
      <span class="muted">${m.signature ? esc(m.signature) : 'Signature —'} · ${m.marketsCount ?? '—'} marchés</span>
    </span>${right}
  </a>`;
}

function matchGroups(list) {
  if (!list.length) return '<p class="empty">Aucun match pour ce filtre.</p>';
  const groups = [];
  for (const m of list) {
    const last = groups[groups.length - 1];
    if (last && last.day === m.day) last.rows.push(m);
    else groups.push({ day: m.day, at: m.at, rows: [m] });
  }
  return groups
    .map((g) => `<section class="day-group"><h2 class="day-title"><span>${esc(dayLabel(g.at) || g.day)}</span><span class="muted">${g.rows.length}</span></h2><div class="card-list">${g.rows.map(matchRow).join('')}</div></section>`)
    .join('');
}

/* ---------- Accueil : les bons résultats d'abord ---------- */


/* ---- Fraîcheur des données (publique, générique) ----
 * Aucune mention de la source ni de mécanique de collecte pour les
 * utilisateurs : état binaire + dernière observation. Le détail complet
 * (statut HTTP, compteurs, blocage) reste réservé à l'API admin.
 * En régime normal : ligne discrète ; en incident : bandeau visible. */
function dataFreshness(data) {
  const st = data?.overview?.source || {};
  const blocked = Boolean(st.blocked);
  const active = st.active !== false;
  const lastStatus = Number.isFinite(st.lastStatus) ? st.lastStatus : null;
  const incident = blocked || !active || (lastStatus !== null && lastStatus >= 400);
  const label = blocked || !active ? 'Données temporairement indisponibles'
    : incident ? 'Données temporairement en retard'
    : 'Données à jour';
  const periode = data?.overview?.periode || {};
  return { incident, label, latest: periode.max || '—' };
}

function fmtQ(q) {
  if (!Number.isFinite(q)) return 'q = —';
  return q < 0.001 ? 'q < 0,001' : `q = ${String(Math.round(q * 1000) / 1000).replace('.', ',')}`;
}

function renderMotifsSection(data) {
  const motifs = (data.patterns?.motifs || []).filter((m) => m.significant);
  const tested = data.patterns?.testsExplored;
  return `<section class="section">
    <div class="section-head"><h2><span class="old-num">02</span>Motifs statistiquement solides</h2></div>
    <p class="section-sub">Configurations dont le taux de confirmation s’écarte du reste des matchs au-delà du hasard (comparaisons multiples corrigées, FDR). Minimum 100 matchs évaluables par configuration${data.patterns?.referenceTauxPct != null ? ` · taux de référence ${fmtPct(data.patterns.referenceTauxPct)}` : ''}.</p>
    ${motifs.length
      ? `<div class="card-list">${motifs.slice(0, 5).map((m) => {
          const c = data.configurations.find((x) => x.code === m.code);
          return `<a class="grow-row" href="${configHref(m.code)}">
            <span class="grow"><b>${esc(c?.label || signatureLabel(m.code))}</b><span class="muted mono">${esc(m.code)}</span><span class="muted">${m.n} joués · ${m.hits} confirmations</span></span>
            <span class="mrow-metric"><b class="${tauxClass(m.taux)}">${fmtPct(m.taux)}</b><span class="badge good">${fmtQ(m.qValue)}</span></span>
          </a>`;
        }).join('')}</div>`
      : `<p class="empty">Aucun motif significatif pour l’instant${tested ? ` (${tested} configuration${tested > 1 ? 's ont' : ' a'} passé le seuil de 100 joués et été testée${tested > 1 ? 's' : ''}, sans écart établi au-delà du hasard)` : ' : aucune configuration n’a encore 100 matchs joués évaluables'}.</p>`}
  </section>`;
}

function oldListHtml(items, rowHtml) {
  if (!items.length) return '<p class="empty">Aucun élément pour le moment.</p>';
  return `<div class="old-card">${items.map((it, i) => rowHtml(it, i)).join('')}</div>`;
}

function signatureBlocksHtml(code) {
  const cls = (part) => {
    if (part === '?') return 'k-unknown';
    if (part === '1') return 'k-home';
    if (part === 'X') return 'k-draw';
    if (part === '2') return 'k-away';
    if (part === 'Oui') return 'k-yes';
    if (part === 'Non') return 'k-no';
    return `k-${String(part).toLowerCase()}`;
  };
  const titles = ['Résultat', 'BTTS', 'Mi-temps', 'Buts'];
  const parts = String(code || '').split('|').map((x) => x.trim());
  return `<span class="sig-blocks" role="img" aria-label="Signature : ${esc(decodeSignature(code).join(', '))}">${parts.map((part, i) => `<span class="sig-block ${cls(part)}" title="${titles[i]} : ${esc(part)}">${esc(part)}</span>`).join('')}</span>`;
}

export function renderHome(data) {
  const ov = data.overview || {};
  const seg = state.oldSeg || 'cfg';
  const pool = data.configurations.filter((c) => c.taux != null && c.joues >= 20);
  const ranked = [...(pool.length ? pool : data.configurations.filter((c) => c.taux != null))]
    .sort((a, b) => b.taux - a.taux || b.joues - a.joues);
  const best = ranked[0];
  const fresh = dataFreshness(data);
  const alertsBlocked = state.follows.length > 0 && state.alertsInfo && (!state.alertsInfo.actif || state.alertsInfo.chat_id_connu === false);
  const alertsHint = alertsBlocked
    ? `<p class="note">Vos alertes sont désactivées — <a href="#/espace">activez-les dans Profil</a> pour recevoir les nouveautés de vos suivis.</p>`
    : '';
  let listHtml = '';
  if (seg === 'mk') {
    listHtml = oldListHtml(data.markets, (m) => `<button type="button" class="old-row" data-action="old-open" data-kind="mk" data-value="${esc(m.key)}">
      <span class="old-av">${esc(m.short[0] || 'M')}</span>
      <span class="old-grow"><b>${esc(m.label)}</b><span class="old-mu">${m.n} signaux · Précision ${precisionLabel(m.brier)}</span>${meter(m.brier)}</span>
      <span class="old-rt ${tauxClass(m.taux)}">${fmtPct(m.taux)}<br>${roiHtml(m.roi)}</span></button>`);
  } else if (seg === 'lg') {
    const leagues = [...data.leagues].filter((l) => l.stats?.evaluable > 0).sort((a, b) => (b.stats.taux ?? -1) - (a.stats.taux ?? -1));
    listHtml = oldListHtml(leagues, (l) => `<button type="button" class="old-row" data-action="old-open" data-kind="lg" data-value="${esc(l.name)}">
      <span class="old-av" style="background:${l.color}">${esc(l.short)}</span>
      <span class="old-grow"><b>${esc(l.name)}</b><span class="old-mu">${l.stats.evaluable} joués · ${l.upcoming} à venir · Précision ${precisionLabel(l.stats.brier)}</span>${meter(l.stats.brier)}</span>
      <span class="old-rt ${tauxClass(l.stats.taux)}">${fmtPct(l.stats.taux)}<br>${roiHtml(l.roi)}</span></button>`);
  } else if (seg === 'ma') {
    const matches = [...data.matches].sort((a, b) => b.at - a.at).slice(0, 60);
    listHtml = matchGroups(matches);
  } else {
    listHtml = oldListHtml(ranked, (c, i) => `<button type="button" class="old-row" data-action="old-open" data-kind="cfg" data-value="${esc(c.code)}">
      <span class="old-rk">${i + 1}</span>
      <span class="old-grow"><span class="sig-blocks-row">${signatureBlocksHtml(c.code)}<b class="mono">${esc(c.code)}</b></span><span class="old-mu">${c.joues} joués · Précision ${precisionLabel(c.brier)}${c.recent?.evaluable ? ` · récent 30 j : ${fmtPct(c.recent.taux)} (${c.recent.evaluable})` : ''}</span>${meter(c.brier)}</span>
      <span class="old-rt ${tauxClass(c.taux)}">${fmtPct(c.taux)}<br>${roiHtml(c.roi)}</span></button>`);
  }
  return `  ${pageHead('Observatoire des marchés', 'Ce qui a fonctionné, ce qui n’a pas fonctionné — sur des résultats réels et vérifiés. Aucun gain garanti.')}
  ${fresh.incident ? `<p class="alert alert-warn"><b>${esc(fresh.label)}.</b> Les chiffres ci-dessous peuvent être en retard — la collecte reprendra automatiquement.</p>` : `<p class="note">Données à jour · dernière observation ${esc(fresh.latest)}</p>`}
  ${alertsHint}
  <div class="thread">
  ${best ? `<div class="old-hero old-hero-flex">
      <span class="old-donut-wrap"><svg class="old-donut" viewBox="0 0 84 84" aria-hidden="true"><circle class="donut-bg" cx="42" cy="42" r="34"/><circle class="donut-val" cx="42" cy="42" r="34" stroke-dasharray="213.6" stroke-dashoffset="${(213.6 * (1 - (best.taux || 0) / 100)).toFixed(1)}"/></svg><span class="old-donut-pct">${fmtPct(best.taux)}</span></span>
      <div>
        <div class="old-eyebrow">01 · Meilleure configuration</div>
        <p class="old-hero-sentence">Sur ${best.joues} matchs joués, le favori s’est imposé ${best.favori_confirmations ?? '—'} fois. ${esc(best.code)} · ${best.n} observés.</p>
      </div>
    </div>` : ''}
  ${renderMotifsSection(data)}
  <p class="old-eyebrow">03 · Explorer les preuves</p>
  <div class="old-seg" role="tablist" aria-label="Sections de l'Observatoire">
    ${[['cfg', 'Configs'], ['mk', 'Marchés'], ['lg', 'Ligues'], ['ma', 'Matchs']].map(([v, l]) => `<button type="button" role="tab" aria-selected="${seg === v}" class="${seg === v ? 'on' : ''}" data-action="old-seg" data-value="${v}">${l}</button>`).join('')}
  </div>
  <p class="old-mu" style="padding:0 6px 8px">Précision : plus la jauge est pleine, plus les probabilités étaient justes (Brier dans le détail). ROI : simulation à mise fixe sur le passé, instable sur petit échantillon.</p>
  ${ov.observations ? `<p class="old-mu" style="padding:0 6px 8px">${fmtInt(ov.observations)} matchs observés · ${fmtInt(data.totalEvaluable?.evaluable ?? 0)} joués évaluables.</p>` : ''}
  ${listHtml}
  </div>
  <p class="foot">${FOOT}</p>`;
}

export function oldSheetHtml(data, kind, value) {
  const facts = (pairs) => `<dl class="facts">${pairs.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
  if (kind === 'zone') {
    const z = (data.zones || []).find((x) => x.name === value);
    if (!z) return '<p class="empty">Zone introuvable.</p>';
    return `<h2>${esc(z.name)}</h2><p class="old-mu">${z.n} signaux (tous marchés)</p>
      ${facts([['Taux', fmtPct(z.taux)], ['Précision', `${precisionLabel(z.brier)} (Brier ${fmtBrier(z.brier)})`], ['ROI simulé', roiHtml(z.roi)]])}
      <p><button type="button" class="btn btn-primary" data-action="old-open-full" data-href="${esc(zoneHref(z.name))}">Ouvrir la fiche complète</button></p>`;
  }
  if (kind === 'cell') {
    const [mk, lg] = String(value).split('||');
    const cell = (data.cells || []).find((x) => x.market === mk && x.league === lg);
    if (!cell) return '<p class="empty">Cellule marché × ligue introuvable.</p>';
    return `<h2>${esc(marketLabel(mk))} · ${esc(lg)}</h2><p class="old-mu">${cell.n} signaux évaluables</p>
      ${facts([['Taux', fmtPct(cell.taux)], ['Précision', `${precisionLabel(cell.brier)} (Brier ${fmtBrier(cell.brier)})`]])}
      <p><button type="button" class="btn btn-primary" data-action="old-open-full" data-href="${esc(marketHref(mk))}">Voir le marché</button>
      <button type="button" class="btn" data-action="old-open-full" data-href="${esc(leagueHref(lg))}">Voir la ligue</button></p>`;
  }
  if (kind === 'mk') {
    const m = data.markets.find((x) => x.key === value);
    if (!m) return '<p class="empty">Marché introuvable.</p>';
    return `<h2>${esc(m.label)}</h2><p class="old-mu">${m.n} signaux évaluables</p>
      ${facts([['Taux', fmtPct(m.taux)], ['Précision', `${precisionLabel(m.brier)} (Brier ${fmtBrier(m.brier)})`], ['ROI simulé', roiHtml(m.roi)], ['Favori le plus fréquent', esc(m.favorite || '—')]])}
      <p><button type="button" class="btn btn-primary" data-action="old-open-full" data-href="${esc(marketHref(m.key))}">Ouvrir la fiche complète</button></p>`;
  }
  if (kind === 'lg') {
    const l = data.leagues.find((x) => x.name === value);
    if (!l) return '<p class="empty">Ligue introuvable.</p>';
    return `<h2>${esc(l.name)}</h2><p class="old-mu">${l.stats.evaluable} joués évaluables · ${l.upcoming} à venir</p>
      ${facts([['Taux', fmtPct(l.stats.taux)], ['Précision', `${precisionLabel(l.stats.brier)} (Brier ${fmtBrier(l.stats.brier)})`], ['ROI simulé', roiHtml(l.roi)]])}
      <p><button type="button" class="btn btn-primary" data-action="old-open-full" data-href="${esc(leagueHref(l.name))}">Ouvrir la fiche complète</button></p>`;
  }
  if (kind === 'cfglg') {
    const [code, lg] = String(value).split('||');
    const c = data.configurations.find((x) => x.code === code) || (data.marges || []).find((x) => x.code === code);
    const per = c?.par_ligue_marche?.[lg];
    if (!c || !per) return '<p class="empty">Détail par marché indisponible pour cette ligue.</p>';
    const rows = Object.entries(per).map(([mk, m]) => `<div class="row-between"><span>${esc(marketLabel(mk))}</span><span><b class="${tauxClass(m.taux)}">${fmtPct(m.taux)}</b> · ${m.n} signaux · ${roiHtml(roiFrom(m.roi_indicatif))}</span></div>`).join('');
    return `<h2>${esc(c.label)}</h2><p class="old-mu">${esc(lg)} — par marché</p>${rows}
      <p><button type="button" class="btn btn-primary" data-action="old-open-full" data-href="${esc(configHref(c.code))}">Voir la configuration</button>
      <button type="button" class="btn" data-action="old-open-full" data-href="${esc(leagueHref(lg))}">Voir la ligue</button></p>`;
  }
  if (kind === 'zonemk') {
    const [zone, mk] = String(value).split('||');
    const cells = (data.cells || []).filter((x) => x.market === mk && zoneOfLeague(x.league) === zone);
    const n = cells.reduce((a, x) => a + (x.n || 0), 0);
    const hits = cells.reduce((a, x) => a + (x.hits || 0), 0);
    const brier = n ? Math.round((cells.reduce((a, x) => a + (Number.isFinite(x.brier) ? x.brier * x.n : 0), 0) / n) * 1000) / 1000 : null;
    if (!n) return '<p class="empty">Aucun signal pour ce couple zone × marché.</p>';
    return `<h2>${esc(zone)} · ${esc(marketLabel(mk))}</h2><p class="old-mu">${n} signaux (tous marchés)</p>
      ${facts([['Taux', fmtPct(Math.round((hits / n) * 1000) / 10)], ['Précision', `${precisionLabel(brier)} (Brier ${fmtBrier(brier)})`]])}
      <p><button type="button" class="btn btn-primary" data-action="old-open-full" data-href="${esc(zoneHref(zone))}">Voir la zone</button>
      <button type="button" class="btn" data-action="old-open-full" data-href="${esc(marketHref(mk))}">Voir le marché</button></p>`;
  }
  const c = data.configurations.find((x) => x.code === value) || (data.marges || []).find((x) => x.code === value);
  if (!c) return '<p class="empty">Configuration introuvable.</p>';
  return `<h2>${esc(c.label)}</h2><p class="mono muted">${esc(c.code)}</p>
    ${facts([['Taux de confirmation', fmtPct(c.taux)], ['Précision', `${precisionLabel(c.brier)} (Brier ${fmtBrier(c.brier)})`], ['ROI simulé', c.roi == null ? '—' : fmtRoi(c.roi)], ['Matchs joués évaluables', fmtInt(c.joues)], ['Couverture 6 marchés', `${c.six_marches ?? 0}/${c.n}`]])}
    ${recentPanelHtml(c)}
    <p><button type="button" class="btn btn-primary" data-action="old-open-full" data-href="${esc(configHref(c.code))}">Ouvrir la fiche complète</button></p>`;
}

/* ---------- Configurations ---------- */

const chip = (action, value, label, current, extra = '') =>
  `<button type="button" class="chip ${current === value ? 'on' : ''}" data-action="${action}" data-value="${esc(value)}" ${extra} aria-pressed="${current === value}">${esc(label)}</button>`;

function statTiles(items) {
  return `<div class="kpis kpis-3">${items.map(([label, value, cls]) => `<div class="kpi"><span class="kpi-label">${esc(label)}</span><b class="${cls || ''}">${value}</b></div>`).join('')}</div>`;
}

function trendNoteHtml({ recent, tauxGlobal, unit = 'signaux' } = {}) {
  if (!recent?.fin) return '';
  if (!recent.n) {
    return `<p class="note"><b>Tendance récente (30 j)</b> : aucun ${unit} sur la fenêtre (depuis le ${esc(recent.depuis || '—')}).</p>`;
  }
  const delta = recent.taux != null && tauxGlobal != null ? Math.round((recent.taux - tauxGlobal) * 10) / 10 : null;
  const arrow = delta == null ? '' : delta >= 2 ? 'en progrès' : delta <= -2 ? 'en retrait' : 'stable';
  return `<p class="note"><b>Tendance récente (30 j)</b> : taux ${fmtPct(recent.taux)} sur ${recent.n} ${unit} (depuis le ${esc(recent.depuis)}) vs ${fmtPct(tauxGlobal)} au global${arrow ? ` — ${arrow}` : ''}.</p>`;
}

function intensitesHtml(c) {
  const labels = { equilibre: 'Équilibre', faible: 'Faible', moderee: 'Modérée', forte: 'Forte', extreme: 'Extrême' };
  const entries = Object.entries(c.intensites || {});
  if (!entries.length) return '';
  return `<p class="note"><b>Par intensité du favori 1X2</b> : ${entries.map(([k, v]) => `${labels[k] || k} ${v.n} joués · taux ${fmtPct(v.taux)}`).join(' · ')}</p>`;
}

export function renderConfigurationDetail(data, code) {
  const c = data.configurations.find((x) => x.code === code) || (data.marges || []).find((x) => x.code === code);
  if (!c) return notFoundHtml('Cette configuration');
  const tab = state.detailTab || 'marches';
  let body = '';
  if (tab === 'ligues') body = configLeaguesHtml(data, c);
  else if (tab === 'matchs') body = configMatchesHtml(data, c);
  else if (tab === 'mouvements') body = configMovementsHtml(data, c);
  else body = configMarketsHtml(c);

  return `<a class="back-link" href="#/">← Observatoire</a>
  <div class="detail-head">
    <div>
      <p class="eyebrow">Configuration</p>
      <h1 tabindex="-1" class="cfg-title">${signatureBlocksHtml(c.code)}<span>${esc(c.code)}</span></h1>
      <p class="page-sub">${esc(c.label)}</p>
      <p>${c.statut === 'exploitable' ? '<span class="badge good">Échantillon exploitable</span>' : c.statut ? `<span class="badge warn">${esc(c.statut)}</span>` : ''}
      ${c.complete ? '<span class="badge">Signature complète</span>' : '<span class="badge muted">Signature partielle</span>'} ${sampleBadge(c.joues)}</p>
    </div>
    ${followButton({ cfg: c.code })}
  </div>
  ${statTiles([
    ['Taux de confirmation', fmtPct(c.taux), tauxClass(c.taux)],
    ['Précision (Brier ' + fmtBrier(c.brier) + ')', precisionLabel(c.brier)],
    ['ROI simulé', c.roi == null ? '—' : fmtRoi(c.roi), c.roi == null ? '' : c.roi >= 0 ? 'good' : 'bad'],
    ['Matchs joués évaluables', fmtInt(c.joues)],
    ['Confirmations du favori', fmtInt(c.favori_confirmations ?? c.ownStatsHits ?? '—')],
    ['Résultats vérifiés', fmtInt(c.resultats_verifies ?? '—')],
  ])}
  <p class="note">Couverture : ${c.six_marches ?? 0}/${c.n} matchs avec les 6 marchés · ${Object.entries(c.couverture_marches || {}).map(([k, v]) => `${marketLabel(k)} : ${v}`).join(' · ') || '—'}</p>
  ${recentPanelHtml(c)}
  ${intensitesHtml(c)}
  <div class="seg" role="tablist" aria-label="Détail de la configuration">
    ${[['marches', 'Marchés'], ['ligues', 'Ligues'], ['matchs', 'Matchs'], ['mouvements', 'Mouvements']].map(([v, l]) => `<button type="button" role="tab" aria-selected="${tab === v}" class="${tab === v ? 'on' : ''}" data-action="tab" data-tab="${v}" data-value="${v}">${l}</button>`).join('')}
  </div>
  ${body}
  <p class="note">ROI simulé : mise fixe de 1 unité sur des résultats passés. Indicateur passé, pas une promesse de gain futur.</p>
  <p class="foot">${FOOT}</p>`;
}

function recentPanelHtml(c) {
  const r = c.recent;
  if (!r?.fin) return '';
  if (!r.evaluable) {
    return `<p class="note"><b>Tendance récente (30 j)</b> : aucun match joué évaluable depuis le ${esc(r.depuis || '—')}.</p>`;
  }
  const delta = r.taux != null && c.taux != null ? Math.round((r.taux - c.taux) * 10) / 10 : null;
  const arrow = delta == null ? '' : delta >= 2 ? 'en progrès' : delta <= -2 ? 'en retrait' : 'stable';
  return `<p class="note"><b>Tendance récente (30 j)</b> : taux ${fmtPct(r.taux)} sur ${r.evaluable} joués (depuis le ${esc(r.depuis)}) vs ${fmtPct(c.taux)} au global${arrow ? ` — ${arrow}` : ''}.</p>`;
}

function configMarketsHtml(c) {
  const entries = Object.entries(c.marches || {});
  if (!entries.length) return '<p class="empty">Aucun marché évaluable pour cette configuration.</p>';
  return `<div class="card-list">${entries.map(([key, m]) => {
    const label = goalMarketLabel(key, m.favorite || null);
    return `<a class="grow-row" href="${marketHref(key)}">
      <span class="grow"><b>${esc(label)}</b><span class="muted">${m.n} signaux · Favori le plus fréquent : ${esc(m.favorite || '—')}</span>${meter(m.brier)}<span class="muted">Précision ${precisionLabel(m.brier)} (Brier ${fmtBrier(m.brier)})</span></span>
      <span class="mrow-metric"><b class="${tauxClass(m.taux)}">${fmtPct(m.taux)}</b>${roiHtml(roiFrom(m.roi_indicatif))}</span>
    </a>`;
  }).join('')}</div>`;
}

function configLeaguesHtml(data, c) {
  const rows = Object.entries(c.roi_par_ligue || {})
    .map(([name, r]) => {
      const own = c.own.filter((m) => m.league === name);
      const s = evaluableStats(own);
      return {
        name, roi: roiFrom(r), n: r.n ?? own.length,
        taux: Number.isFinite(r.taux) ? r.taux : s.taux,
      };
    })
    .filter((x) => x.n > 0)
    .sort((a, b) => (b.taux ?? -1) - (a.taux ?? -1));
  if (!rows.length) return '<p class="empty">Aucune ligue pour cette configuration.</p>';
  return `<div class="card-list">${rows.map((x) => {
    const st = leagueStyle(x.name);
    return `<button type="button" class="grow-row" data-action="old-open" data-kind="cfglg" data-value="${esc(c.code)}||${esc(x.name)}">
      <span class="dot-avatar" style="background:${st.color}">${esc(st.short)}</span>
      <span class="grow"><b>${esc(x.name)}</b><span class="muted">${x.n} matchs dans la configuration</span></span>
      <span class="mrow-metric"><b class="${tauxClass(x.taux)}">${fmtPct(x.taux)}</b>${roiHtml(x.roi)}<span class="muted">par marché →</span></span>
    </button>`;
  }).join('')}</div>`;
}

const MOVE_LABELS = Object.freeze({
  hausse_forte: 'Hausse forte', baisse_forte: 'Baisse forte',
  hausse_faible: 'Hausse faible', baisse_faible: 'Baisse faible', stable: 'Stable',
});

function configMovementsHtml(data, c) {
  const st = state.configMovements?.code === c.code ? state.configMovements : null;
  if (st?.loading && !st.items?.length) return '<p class="empty">Chargement des mouvements…</p>';
  const items = st?.items || [];
  if (!items.length) return '<p class="empty">Aucun mouvement mesurable pour cette configuration : il faut au moins deux relevés de cotes sur un même match.</p>';
  return `<div class="card-list">${items.map((it) => `<a class="grow-row" href="${matchHref(it.fixtureId)}">
    <span class="grow"><b>${esc(it.home)} – ${esc(it.away)}</b><span class="muted">${esc(it.league)} · ${esc(String(it.date || '').slice(0, 10))} · ${esc(marketLabel(it.market))} · ${esc(it.side)}</span></span>
    <span class="mrow-metric"><b>${fmt1(it.openPct)}% → ${fmt1(it.closePct)}%</b><span class="badge ${it.state?.includes('baisse') ? 'warn' : ''}">${MOVE_LABELS[it.state] || it.state || ''} (${it.deltaPp > 0 ? '+' : ''}${fmt1(it.deltaPp)} pt)</span></span>
  </a>`).join('')}</div>
  ${st.total > items.length ? `<p class="note">${st.total - items.length} autres mouvements plus faibles existent pour cette configuration.</p>` : ''}`;
}

function configMatchesHtml(data, c) {
  const when = state.detailWhen || 'up';
  const league = state.detailLeague || 'all';
  const key = `cfg:${c.code}|${when}|${league}`;
  const page = state.detailPage?.key === key ? state.detailPage : null;
  const counts = page?.counts || null;
  const upCount = counts ? counts.up : c.own.filter((m) => m.up).length;
  const pastCount = counts ? counts.past : c.own.length - upCount;
  const leagues = page?.leagues?.length ? page.leagues
    : [...new Set(c.own.map((m) => m.league))].sort((a, b) => a.localeCompare(b, 'fr'));
  const shown = page ? page.matchs : [];
  const total = page ? page.total : 0;
  return `<div class="seg" aria-label="Statut des matchs">
      <button type="button" class="${when === 'up' ? 'on' : ''}" data-action="detail-when" data-value="up">À venir · ${upCount}</button>
      <button type="button" class="${when !== 'up' ? 'on' : ''}" data-action="detail-when" data-value="past">Joués · ${pastCount}</button>
    </div>
    <div class="chips"><button type="button" class="chip ${league === 'all' ? 'on' : ''}" data-action="detail-league" data-value="all">Toutes les ligues</button>
    ${leagues.map((name) => chip('detail-league', name, name, league)).join('')}</div>
    ${page?.loading && !shown.length ? '<p class="empty">Chargement des matchs…</p>' : matchGroups(shown)}
    ${page && !page.loading && shown.length < total ? `<button type="button" class="btn btn-block" data-action="match-more">Afficher plus (${total - shown.length} autres)</button>` : ''}`;
}

/* ---------- Marchés ---------- */

export function marketRow(m) {
  return `<a class="grow-row" href="${marketHref(m.key)}">
    <span class="dot-avatar avatar-taux" style="background:${m.taux != null && m.taux >= 60 ? 'var(--good-bg)' : 'var(--chip-bg)'}">${esc(m.short[0] || 'M')}</span>
    <span class="grow"><b>${esc(m.label)}</b><span class="muted">${m.n} signaux · Précision ${precisionLabel(m.brier)}</span>${meter(m.brier)}</span>
    <span class="mrow-metric"><b class="${tauxClass(m.taux)}">${fmtPct(m.taux)}</b>${roiHtml(m.roi)}</span>
  </a>`;
}

export function renderMarketDetail(data, key) {
  const m = data.markets.find((x) => x.key === key);
  if (!m) return notFoundHtml('Ce marché');
  const ranked = data.configurations
    .map((c) => {
      const f = c.marches?.[key];
      return f ? { code: c.code, label: c.label, n: f.n, taux: f.taux, brier: f.brier, roi: roiFrom(f.roi_indicatif) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => (b.taux ?? -1) - (a.taux ?? -1));
  return `<a class="back-link" href="#/">← Observatoire</a>
  <div class="detail-head"><div><p class="eyebrow">Marché</p><h1 tabindex="-1">${esc(m.label)}</h1><p class="page-sub">${m.n} signaux évaluables · Favori le plus fréquent : ${esc(m.favorite || '—')}</p></div>${followButton({ mk: m.key })}</div>
  ${statTiles([['Taux', fmtPct(m.taux), tauxClass(m.taux)], ['Précision (Brier ' + fmtBrier(m.brier) + ')', precisionLabel(m.brier)], ['ROI simulé', m.roi == null ? '—' : fmtRoi(m.roi), m.roi == null ? '' : m.roi >= 0 ? 'good' : 'bad']])}
  ${trendNoteHtml({ recent: m.recent, tauxGlobal: m.taux, unit: 'signaux' })}
  <section class="section"><h2>Configurations classées sur ce marché</h2>
  ${ranked.length ? `<div class="card-list">${ranked.map((x) => `<a class="grow-row" href="${configHref(x.code)}"><span class="grow"><b>${esc(x.label)}</b><span class="muted mono">${esc(x.code)}</span><span class="muted">${x.n} signaux</span></span><span class="mrow-metric"><b class="${tauxClass(x.taux)}">${fmtPct(x.taux)}</b>${roiHtml(x.roi)}</span></a>`).join('')}</div>` : '<p class="empty">Aucune configuration pour ce marché.</p>'}
  </section><p class="foot">${FOOT}</p>`;
}

/* ---------- Ligues ---------- */

export function renderZoneDetail(data, name) {
  const z = (data.zones || []).find((x) => x.name === name);
  if (!z) return notFoundHtml('Cette zone');
  const page = state.detailPage?.key === `zone:${name}|all|all` ? state.detailPage : null;
  const counts = page?.counts || null;
  const stats = counts
    ? {
        evaluable: counts.evaluable,
        taux: counts.evaluable ? Math.round((counts.hits / counts.evaluable) * 1000) / 10 : null,
        brier: counts.brier,
      }
    : { evaluable: null, taux: z.taux, brier: z.brier };
  const bestAll = data.configurations
    .map((c) => {
      let evaluable = 0;
      let hits = 0;
      for (const [lg, r] of Object.entries(c.roi_par_ligue || {})) {
        if (zoneOfLeague(lg) !== name) continue;
        if (Number.isFinite(r.evaluable)) { evaluable += r.evaluable; hits += r.hits || 0; }
      }
      if (!evaluable) {
        const local = evaluableStats((c.own || []).filter((m) => zoneOfLeague(m.league) === name));
        return local.evaluable ? { code: c.code, label: c.label, evaluable: local.evaluable, taux: local.taux } : null;
      }
      return { code: c.code, label: c.label, evaluable, taux: Math.round((hits / evaluable) * 1000) / 10 };
    })
    .filter(Boolean)
    .sort((a, b) => (b.taux ?? -1) - (a.taux ?? -1));
  const bestPool = bestAll.filter((x) => x.evaluable >= 10);
  const best = (bestPool.length ? bestPool : bestAll).slice(0, 5);
  const shown = page ? page.matchs : [];
  const total = page ? page.total : 0;
  const sub = counts
    ? `${counts.evaluable} joués évaluables · ${counts.up} à venir`
    : 'Chargement des compteurs…';
  return `<a class="back-link" href="#/explorer">← Explorer</a>
  <div class="detail-head"><div><p class="eyebrow">Zone</p><h1 tabindex="-1">${esc(z.name)}</h1><p class="page-sub">${sub}</p></div></div>
  ${statTiles([['Taux', fmtPct(stats.taux), tauxClass(stats.taux)], ['Précision (Brier ' + fmtBrier(stats.brier) + ')', precisionLabel(stats.brier)], ['ROI simulé', z.roi == null ? '—' : fmtRoi(z.roi), z.roi == null ? '' : z.roi >= 0 ? 'good' : 'bad']])}
  ${trendNoteHtml({ recent: z.recent, tauxGlobal: stats.taux, unit: 'signaux' })}
  <section class="section"><h2>Meilleures configurations dans cette zone</h2>
  ${best.length ? `<div class="card-list">${best.map((x, i) => `<a class="grow-row" href="${configHref(x.code)}"><span class="rank">#${i + 1}</span><span class="grow"><b>${esc(x.label)}</b><span class="muted">${x.evaluable} joués${x.evaluable < 10 ? ' · <span class="badge warn">Petit échantillon</span>' : ''}</span></span><span class="mrow-metric"><b class="${tauxClass(x.taux)}">${fmtPct(x.taux)}</b></span></a>`).join('')}</div>` : '<p class="empty">Pas encore de match joué dans cette zone.</p>'}
  </section>
  <section class="section"><h2>Matchs de cette zone</h2>
  ${page?.loading && !shown.length ? '<p class="empty">Chargement des matchs…</p>' : matchGroups(shown)}
  ${page && !page.loading && shown.length < total ? `<button type="button" class="btn btn-block" data-action="match-more">Afficher plus (${total - shown.length} autres)</button>` : ''}
  </section>
  <p class="foot">${FOOT}</p>`;
}

export function renderLeagueDetail(data, name) {
  const l = data.leagues.find((x) => x.name === name);
  if (!l) return notFoundHtml('Cette ligue');
  const page = state.detailPage?.key === `league:${name}|all|all` ? state.detailPage : null;
  const counts = page?.counts || null;
  const stats = counts
    ? {
        evaluable: counts.evaluable,
        taux: counts.evaluable ? Math.round((counts.hits / counts.evaluable) * 1000) / 10 : null,
        brier: counts.brier,
      }
    : l.stats;
  const upcomingCount = counts ? counts.up : l.upcoming;
  const bestAll = data.configurations
    .map((c) => {
      const r = c.roi_par_ligue?.[name];
      if (r && Number.isFinite(r.taux)) {
        return { code: c.code, label: c.label, evaluable: r.evaluable ?? 0, taux: r.taux };
      }
      const local = evaluableStats(c.own.filter((m) => m.league === name));
      return local.evaluable ? { code: c.code, label: c.label, evaluable: local.evaluable, taux: local.taux } : null;
    })
    .filter(Boolean)
    .sort((a, b) => (b.taux ?? -1) - (a.taux ?? -1));
  const bestPool = bestAll.filter((x) => x.evaluable >= 10);
  const best = (bestPool.length ? bestPool : bestAll).slice(0, 5);
  const shown = page ? page.matchs : [...l.matches].sort((a, b) => b.at - a.at).slice(0, 20);
  const total = page ? page.total : shown.length;
  return `<a class="back-link" href="#/">← Observatoire</a>
  <div class="detail-head"><div><p class="eyebrow">Ligue</p><h1 tabindex="-1">${esc(l.name)}</h1><p class="page-sub">${stats.evaluable} joués évaluables · ${upcomingCount} à venir${zoneOfLeague(name) !== name ? ` · Zone : <a href="${zoneHref(zoneOfLeague(name))}">${esc(zoneOfLeague(name))}</a>` : ''}</p></div>${followButton({ lg: l.name })}</div>
  ${statTiles([['Taux', fmtPct(stats.taux), tauxClass(stats.taux)], ['Précision (Brier ' + fmtBrier(stats.brier) + ')', precisionLabel(stats.brier)], ['ROI simulé', l.roi == null ? '—' : fmtRoi(l.roi), l.roi == null ? '' : l.roi >= 0 ? 'good' : 'bad']])}
  ${trendNoteHtml({ recent: l.recent, tauxGlobal: stats.taux, unit: 'signaux' })}
  <section class="section"><h2>Meilleures configurations dans cette ligue</h2>
  ${best.length ? `<div class="card-list">${best.map((x, i) => `<a class="grow-row" href="${configHref(x.code)}"><span class="rank">#${i + 1}</span><span class="grow"><b>${esc(x.label)}</b><span class="muted">${x.evaluable} joués${x.evaluable < 10 ? ' · <span class="badge warn">Petit échantillon</span>' : ''}</span></span><span class="mrow-metric"><b class="${tauxClass(x.taux)}">${fmtPct(x.taux)}</b></span></a>`).join('')}</div>` : '<p class="empty">Pas encore de match joué dans cette ligue.</p>'}
  </section>
  <section class="section"><h2>Matchs de cette ligue</h2>
  ${page?.loading && !shown.length ? '<p class="empty">Chargement des matchs…</p>' : matchGroups(shown)}
  ${page && !page.loading && shown.length < total ? `<button type="button" class="btn btn-block" data-action="match-more">Afficher plus (${total - shown.length} autres)</button>` : ''}
  </section>
  <p class="foot">${FOOT}</p>`;
}

/* ---------- Matchs ---------- */

function matchMovementsHtml(id) {
  const mv = state.matchMovements?.fixtureId === id ? state.matchMovements : null;
  if (mv?.loading && !mv.items?.length) return '<p class="empty">Chargement des mouvements…</p>';
  const items = mv?.items || [];
  if (!items.length) return '<p class="empty">Aucun mouvement mesurable pour ce match (un seul relevé de cotes).</p>';
  return `<div class="card-list">${items.map((it) => `<div class="grow-row" style="cursor:default"><span class="grow"><b>${esc(marketLabel(it.market))} · ${esc(it.side)}</b><span class="muted">${esc(String(it.date || '').slice(0, 10))}</span></span><span class="mrow-metric"><b>${fmt1(it.openPct)}% → ${fmt1(it.closePct)}%</b><span class="badge ${it.state?.includes('baisse') ? 'warn' : ''}">${MOVE_LABELS[it.state] || it.state || ''} (${it.deltaPp > 0 ? '+' : ''}${fmt1(it.deltaPp)} pt)</span></span></div>`).join('')}</div>`;
}

export function renderMatchDetail(data, id) {
  const m = data.matches.find((x) => x.id === id);
  if (!m) return state.matchMissing?.[id] ? notFoundHtml('Ce match') : '<p class="empty">Chargement du match…</p>';
  const cfg = m.signature ? data.configurations.find((c) => c.code === m.signature) : null;
  const st = leagueStyle(m.league);
  return `<a class="back-link" href="#/">← Observatoire</a>
  <p class="eyebrow">${esc(m.league)} · ${esc(dayLabel(m.at))} · ${esc(timeLabel(m.at))}</p>
  <h1 tabindex="-1" class="match-title">${esc(m.home)} – ${esc(m.away)}</h1>
  <p>${m.up ? '<span class="badge">À venir</span>' : m.res === 'c' ? '<span class="badge good">Favori confirmé</span>' : m.res === 'i' ? '<span class="badge bad">Favori infirmé</span>' : '<span class="badge muted">Non évaluable</span>'}
  ${m.complet ? '<span class="badge">Signature complète</span>' : '<span class="badge muted">Signature partielle</span>'}
  ${m.verified === true ? '<span class="badge good">Score vérifié</span>' : m.verified === false ? '<span class="badge warn">Score contesté</span>' : ''}</p>
  ${m.concordance ? `<section class="panel">
    <h2>Lecture des marchés</h2>
    <dl class="facts">
      <div><dt>Convergences</dt><dd>${m.concordance.convergences} marché(s)</dd></div>
      <div><dt>Neutres</dt><dd>${m.concordance.neutrals} marché(s)</dd></div>
      <div><dt>Contradictions</dt><dd>${m.concordance.contradictions} marché(s)</dd></div>
      <div><dt>Profil de buts</dt><dd>${m.coherent ? 'Cohérent' : 'Incohérent'}</dd></div>
    </dl>
    <p class="note">Par marché, les bookmakers convergent quand tous leurs favoris désignent la même issue.</p>
  </section>` : ''}
  <section class="panel">
    <h2>Mouvements de cotes</h2>
    ${matchMovementsHtml(id)}
  </section>
  <section class="panel">
    <h2>Résultat</h2>
    <dl class="facts">
      <div><dt>Score</dt><dd>${esc(m.score || '—')}</dd></div>
      <div><dt>Mi-temps</dt><dd>${esc(m.ht || '—')}</dd></div>
      <div><dt>Favori 1X2</dt><dd>${esc(m.favLabel || '—')}${m.favProb != null ? ` · ${fmt1(m.favProb)}\u00a0%` : ''}</dd></div>
      <div><dt>Marchés couverts</dt><dd>${m.marketsCount ?? '—'} / 6</dd></div>
    </dl>
  </section>
  <section class="panel">
    <h2>Signature de ce match</h2>
    <p>${m.signature ? signatureBlocksHtml(m.signature) : '—'} <b class="mono">${esc(m.signature || '—')}</b></p>
    <p class="mono muted">${esc(m.signature || '—')}</p>
    <div class="inline-links">
      <a href="${leagueHref(m.league)}"><i class="dot" style="background:${st.color}"></i>${esc(m.league)}</a>
      ${cfg ? `<a href="${configHref(cfg.code)}">Voir la configuration (taux ${fmtPct(cfg.taux)}, ${cfg.joues} joués)</a>` : ''}
    </div>
  </section>
  <p class="foot">${FOOT}</p>`;
}

/* ---------- Suivis ---------- */

export function renderFollows(data, embedded = false) {
  const follows = state.follows;
  let body;
  if (!follows.length) {
    const best = [...data.configurations].filter((c) => c.taux != null).sort((a, b) => b.taux - a.taux)[0];
    const topMarket = data.markets[0];
    body = `<div class="panel">
      <h2>Commencer à suivre</h2>
      <p class="muted">Suivez une configuration, un marché ou une ligue pour voir ses prochains matchs ici et recevoir les alertes correspondantes (si activées ci-dessous).</p>
      <div class="chip-row">
        ${best ? followButton({ cfg: best.code }, `Meilleure configuration (${fmtPct(best.taux)})`) : ''}
        ${topMarket ? followButton({ mk: topMarket.key }, `Marché ${topMarket.label}`) : ''}
        ${data.leagues[0] ? followButton({ lg: data.leagues[0].name }, `Ligue ${data.leagues[0].name}`) : ''}
      </div>
      <p class="muted">Vous pouvez aussi suivre n’importe quelle configuration, marché ou ligue depuis sa page.</p>
    </div>`;
  } else {
    body = `<div class="card-list">${follows.map((f) => {
      const fp = state.followPages?.[f.k];
      const ms = fp ? fp.upcoming : followMatches(f);
      const s = fp?.counts
        ? { evaluable: fp.counts.evaluable, taux: fp.counts.evaluable ? Math.round((fp.counts.hits / fp.counts.evaluable) * 1000) / 10 : null }
        : evaluableStats(ms);
      const upcoming = fp?.counts ? fp.counts.up : ms.filter((m) => m.up).length;
      const href = f.cfg ? configHref(f.cfg) : f.mk ? marketHref(f.mk) : leagueHref(f.lg || '');
      return `<div class="grow-row follow-row">
        <a class="grow" href="${href}"><b>${esc(followTitle(f))}</b>
        <span class="muted">${s.evaluable} joués évaluables · ${upcoming} à venir · Taux ${fmtPct(s.taux)} · ${roiHtml(followRoi(f))}</span></a>
        <span class="follow-actions">
          <button type="button" class="btn btn-small" data-action="follow-mode" data-k="${esc(f.k)}" aria-pressed="${f.mode !== 'none'}">${f.mode === 'none' ? 'Alertes : aucune' : 'Alertes : toutes'}</button>
          <button type="button" class="btn btn-small btn-danger" data-action="follow-remove" data-k="${esc(f.k)}" aria-label="Retirer ce suivi">Retirer</button>
        </span>
      </div>`;
    }).join('')}</div>
    <section class="section"><h2>Prochains matchs de vos suivis</h2>${
      (() => {
        const seen = new Set();
        const next = follows.flatMap((f) => state.followPages?.[f.k]?.upcoming || followMatches(f)).filter((m) => m.up && !seen.has(m.id + m.day) && seen.add(m.id + m.day))
          .sort((a, b) => a.at - b.at).slice(0, 10);
        return next.length ? `<div class="card-list">${next.map(matchRow).join('')}</div>` : '<p class="empty">Aucun match à venir pour vos suivis.</p>';
      })()
    }</section>`;
  }
  return `${embedded ? '' : pageHead('Mes suivis', 'Configurations, marchés et ligues que vous suivez.')} ${body} ${embedded ? '' : `<p class="foot">${FOOT}</p>`}`;
}

/* ---------- Explorateur dynamique ---------- */

const EXP_GROUPS = Object.freeze([
  ['cfg', 'Configuration'],
  ['cfg3', 'Config. 3 blocs'],
  ['cfg2', 'Config. 2 blocs'],
  ['cfg1', 'Par bloc'],
  ['mk', 'Marché'],
  ['lg', 'Ligue'],
  ['zone', 'Zone'],
  ['zone-mk', 'Zone × Marché'],
  ['mk-lg', 'Marché × Ligue'],
  ['cfg-mk', 'Config. × Marché'],
  ['cfg-lg', 'Config. × Ligue'],
]);

function explorerHref(r) {
  if (r.zone) return zoneHref(r.zone);
  if (r.cfg) return configHref(r.cfg);
  if (r.mk && !r.lg) return marketHref(r.mk);
  if (r.lg) return leagueHref(r.lg);
  return '#/';
}

export function explorerListHtml(data) {
  const min = Number(state.expMin) || 0;
  let rows = buildExplorerRows(data, state.expGroup).filter((r) => r.n >= min);
  const by = {
    t: (a, b) => (b.taux ?? -1) - (a.taux ?? -1) || b.n - a.n,
    br: (a, b) => (a.brier ?? 9) - (b.brier ?? 9) || b.n - a.n,
    roi: (a, b) => (b.roi ?? -999) - (a.roi ?? -999) || b.n - a.n,
    n: (a, b) => b.n - a.n || (b.taux ?? -1) - (a.taux ?? -1),
  };
  rows = [...rows].sort(by[state.expSort] || by.t);
  if (!rows.length) return '<p class="empty">Aucun résultat pour cette sélection. Élargissez l’échantillon ou changez de regroupement.</p>';
  return `<p class="result-count">${rows.length} segment${rows.length > 1 ? 's' : ''} · triés par ${{ t: 'taux', br: 'précision', roi: 'ROI', n: 'volume' }[state.expSort] || 'taux'}</p>
  <div class="card-list">${rows.map((r) => {
    const kind = r.zoneMk ? ['zonemk', `${r.zone}||${r.mk}`]
      : r.zone ? ['zone', r.zone]
      : r.cfg ? ['cfg', r.cfg]
      : r.mk && r.lg ? ['cell', `${r.mk}||${r.lg}`]
      : r.mk ? ['mk', r.mk]
      : r.lg ? ['lg', r.lg] : null;
    const titleHtml = r.cfg
      ? `<span class="sig-blocks-row">${signatureBlocksHtml(r.cfg)}<b class="mono">${esc(r.cfg)}</b></span>`
      : `<b>${esc(r.label)}</b>`;
    const context = r.cfg
      ? (r.mk && r.lg ? `${esc(marketLabel(r.mk))} · ${esc(r.lg)}` : r.mk ? esc(marketLabel(r.mk)) : r.lg ? esc(r.lg) : '')
      : esc(r.detail);
    const inner = `<span class="grow">${titleHtml}<span class="muted">${context}${r.recent?.evaluable ? ` · récent 30 j : ${fmtPct(r.recent.taux)} (${r.recent.evaluable})` : ''}</span>${meter(r.brier)}<span class="muted">Précision ${precisionLabel(r.brier)} (Brier ${fmtBrier(r.brier)})</span></span>
    <span class="mrow-metric"><b class="${tauxClass(r.taux)}">${fmtPct(r.taux)}</b><span class="muted">${r.n} joués/signaux</span>${roiHtml(r.roi)}${r.n < 30 ? '<span class="badge warn">Petit échantillon</span>' : ''}</span>`;
    return kind
      ? `<button type="button" class="grow-row" data-action="old-open" data-kind="${kind[0]}" data-value="${esc(kind[1])}">${inner}</button>`
      : `<a class="grow-row" href="${explorerHref(r)}">${inner}</a>`;
  }).join('')}</div>`;
}

function explorerControlsHtml(data) {
  const counts = {};
  for (const [v] of EXP_GROUPS) {
    try { counts[v] = buildExplorerRows(data, v).length; } catch { counts[v] = 0; }
  }
  const filtersActive = String(state.expMin) !== '0' || state.expSort !== 't';
  const activeCount = (state.expGroup !== 'cfg' ? 1 : 0) + (state.expSort !== 't' ? 1 : 0) + (String(state.expMin) !== '0' ? 1 : 0);
  const open = Boolean(state.expOpen);
  return `<div class="toolbar">
    <div class="toolbar-row">
      <button type="button" class="btn exp-toggle" data-action="exp-toggle" aria-expanded="${open}" aria-controls="exp-filters">Filtres${activeCount ? ` · ${activeCount}` : ''} ${open ? '▴' : '▾'}</button>
    </div>
    <div id="exp-filters" class="exp-filters" ${open ? '' : 'hidden'}>
    <p class="chips-label">Regrouper par :</p>
    <div class="chips exp-groups" role="group" aria-label="Regrouper par">
      ${EXP_GROUPS.map(([v, l]) => chip('exp-group', v, counts[v] ? `${l} (${counts[v]})` : l, state.expGroup)).join('')}
    </div>
    <p class="chips-label">Trier par :</p>
    <div class="chips" role="group" aria-label="Trier par">
      ${chip('exp-sort', 't', 'Taux', state.expSort)}${chip('exp-sort', 'br', 'Précision', state.expSort)}${chip('exp-sort', 'roi', 'ROI', state.expSort)}${chip('exp-sort', 'n', 'Volume', state.expSort)}
    </div>
    <p class="chips-label">Échantillon min. :</p>
    <div class="chips" role="group" aria-label="Échantillon minimal">
      ${chip('exp-min', '0', 'Tous', state.expMin)}${chip('exp-min', '10', '≥ 10', state.expMin)}${chip('exp-min', '30', '≥ 30', state.expMin)}${chip('exp-min', '100', '≥ 100', state.expMin)}
      ${filtersActive ? `<button type="button" class="chip" data-action="exp-reset">Réinitialiser</button>` : ''}
    </div>
    </div>
  </div>`;
}

export function renderExplorer(data) {
  return `${pageHead('Explorer', 'Croisez les dimensions comme vous voulez : configuration, marché, ligue et leurs combinaisons. Chaque ligne montre toujours son échantillon, son taux, sa précision et son ROI simulé — un taux sans matchs joués ne signifie rien.')}
  ${explorerControlsHtml(data)}
  <div id="exp-list">${explorerListHtml(data)}</div>
  <p class="note">Marché × Ligue : ROI simulé par cellule quand au moins 10 paris sont cotés. Touchez un segment pour son aperçu.</p>
  <p class="foot">${FOOT}</p>`;
}

/* ---------- Réglages ---------- */

export function glossaryHtml() {
  const rows = [
    ['Taux de confirmation', 'Part des matchs joués où le favori du marché Résultat (1X2) correspond au score final. Calculé uniquement sur les matchs évaluables (favori présent).'],
    ['Précision (Brier)', 'Qualité des probabilités annoncées : plus le nombre est bas, plus les probabilités étaient justes. « Haute » ≤ 0,200, « Moyenne » ≤ 0,230.'],
    ['ROI simulé', 'Simulation à mise fixe de 1 unité sur les résultats passés, sur cotes de clôture à défaut de cote enregistrée. Affiché seulement à partir de 10 paris cotés. Ce n’est pas un gain garanti.'],
    ['Signature', 'Combinaison des favoris de 4 blocs : Résultat (1/X/2), BTTS (Oui/Non), Mi-temps (1/X/2) et profil de buts (G1 à G4). « ? » = bloc non observé sur ce match.'],
    ['Profil de buts (G1–G4)', 'Direction favorite des lignes Plus/Moins de 1,5, 2,5 et 3,5 buts. G1 = moins de partout, G4 = plus de partout.'],
    ['Petit échantillon', 'Moins de 30 matchs joués évaluables : le taux peut varier fortement d’un match à l’autre. À interpréter avec prudence.'],
    ['Confirmé / Infirmé', 'Issue du favori 1X2 après le score final. « Non évaluable » = favori absent ou score manquant : le match ne pèse pas dans le taux.'],
  ];
  return `<h2>Comprendre les chiffres</h2>${rows.map(([t, d]) => `<div class="gloss-row"><b>${esc(t)}</b><p class="muted">${esc(d)}</p></div>`).join('')}<p class="foot">${FOOT}</p>`;
}

function adminPanelHtml() {
  const info = state.adminInfo;
  if (info?.isAdmin) {
    const ov = state.adminOverview;
    const src = ov?.source || {};
    const tiles = ov
      ? [
          ['État', src.active ? 'Actif' : 'Désactivé'],
          ['Dernier statut HTTP', src.lastStatus ?? '—'],
          ['Appels (cette session)', fmtInt(src.calls ?? '—')],
          ['Blocage jusqu’à', src.blockedUntil || 'Aucun'],
          ['Géo', `${esc(src.geo || '—')}${src.subdivision ? ` / ${esc(src.subdivision)}` : ''}`],
          ['Délai entre appels', src.delayMs != null ? `${src.delayMs} ms` : '—'],
        ]
      : [];
    return `<section class="panel">
    <h2>Administration — collecte</h2>
    ${ov
      ? `<div class="kpis kpis-3">${tiles.map(([l, v]) => `<div class="kpi"><span class="kpi-label">${esc(l)}</span><b>${v}</b></div>`).join('')}</div>
        <p class="muted">Détail réservé à l’administration : statut de la source de collecte, hors de la vue des utilisateurs.</p>
        <div class="row-between"><label for="admin-date">Date à collecter</label>
          <input id="admin-date" class="admin-input" type="date" aria-label="Date à collecter" value="${esc(state.adminDate || '')}"></div>
        <div class="chip-row">
          <button type="button" class="btn btn-primary" data-action="admin-collect" ${state.adminBusy ? 'disabled' : ''}>${state.adminBusy ? 'Collecte en cours…' : 'Lancer une collecte (un lot)'}</button>
          <button type="button" class="btn" data-action="admin-reload" ${state.adminBusy ? 'disabled' : ''}>Actualiser</button>
          <button type="button" class="btn" data-action="admin-logout">Se déconnecter (admin)</button>
        </div>`
      : `<p class="muted">Chargement du diagnostic…</p><button type="button" class="btn" data-action="admin-reload">Actualiser</button>`}
  </section>`;
  }
  const configured = info?.admin_configured !== false;
  return `<section class="panel">
    <h2>Administration — collecte</h2>
    <p class="muted">Diagnostic de la collecte et déclenchement manuel, réservés à l’administrateur.</p>
    <div class="row-between"><label for="admin-passcode">Code administrateur</label>
      <input id="admin-passcode" class="admin-input" type="password" aria-label="Code administrateur" autocomplete="current-password"></div>
    <button type="button" class="btn" data-action="admin-login" ${state.adminBusy ? 'disabled' : ''}>${configured ? 'Se connecter' : 'Initialiser l’accès admin'}</button>
    ${configured ? '' : '<p class="note">Aucun accès administrateur configuré : le premier code saisi (8 caractères minimum) l’initialisera.</p>'}
  </section>`;
}

export function renderSettings(embedded = false) {
  const a = state.alertsInfo;
  const themeBtn = (v, l) => `<button type="button" class="chip ${state.prefs.theme === v ? 'on' : ''}" data-action="theme" data-value="${v}" aria-pressed="${state.prefs.theme === v}">${l}</button>`;
  return `${embedded ? '' : pageHead('Réglages', 'Apparence, alertes et informations.')}
  <section class="panel">
    <h2>Langue</h2>
    <div class="chips">${[['auto', 'Auto'], ['en', 'English'], ['fr', 'Français'], ['ru', 'Русский'], ['es', 'Español']].map(([v, l]) => `<button type="button" class="chip ${(state.prefs.lang || 'auto') === v ? 'on' : ''}" data-action="lang" data-value="${v}" aria-pressed="${(state.prefs.lang || 'auto') === v}">${l}</button>`).join('')}</div>
    <p class="muted">Certains textes restent en français le temps de leur traduction.</p>
  </section>
  <section class="panel">
    <h2>Apparence</h2>
    <div class="chips">${themeBtn('auto', 'Automatique')}${themeBtn('light', 'Clair')}${themeBtn('dark', 'Sombre')}</div>
  </section>
  <section class="panel">
    <h2>Alertes Telegram</h2>
    ${a == null
      ? `<p class="muted">Statut des alertes non chargé.</p><button type="button" class="btn" data-action="alerts-reload">Charger le statut</button>`
      : `<p>${a.actif ? '<span class="badge good">Activées</span>' : '<span class="badge muted">Désactivées</span>'}
        ${a.chat_id_connu === false
          ? (a.bot_url
            ? `<span class="badge warn">Aucun chat lié : <a href="${esc(a.bot_url)}" target="_blank" rel="noopener">envoyez /alertes à @${esc(String(a.bot_url).split('/').pop())}</a></span>`
            : '<span class="badge warn">Aucun chat lié : envoyez /alertes au bot Telegram</span>')
          : ''}</p>
      <p class="muted">Alertes sur les nouveautés de vos suivis uniquement (configuration, marché ou ligue), dans la limite fixée ci-dessous.</p>
      <div class="row-between"><span>Plafond par jour</span>
        <span class="chips">${chip('alerts-cap', '5', '5', String(a.regles?.dailyCap ?? state.prefs.cap))}${chip('alerts-cap', '10', '10', String(a.regles?.dailyCap ?? state.prefs.cap))}</span></div>
      <div class="row-between"><span>Heures calmes (22 h – 8 h)</span>
        <button type="button" class="switch ${(a.regles?.quietHours ?? state.prefs.quiet) ? 'on' : ''}" data-action="alerts-quiet" role="switch" aria-checked="${a.regles?.quietHours ?? state.prefs.quiet}" aria-label="Heures calmes"></button></div>
      <button type="button" class="btn ${a.actif ? '' : 'btn-primary'}" data-action="alerts-toggle">${a.actif ? 'Désactiver les alertes' : 'Activer les alertes'}</button>
      <button type="button" class="btn" data-action="alerts-reload">Actualiser le statut</button>`}
  </section>
  ${adminPanelHtml()}
  <section class="panel">
    <h2>Aide et informations</h2>
    <div class="link-list">
      <button type="button" class="link-row" data-action="glossary">Comprendre les chiffres <span aria-hidden="true">›</span></button>
      <a class="link-row" href="/about">À propos <span aria-hidden="true">›</span></a>
      <a class="link-row" href="/contact">Contact <span aria-hidden="true">›</span></a>
      <a class="link-row" href="/privacy">Confidentialité <span aria-hidden="true">›</span></a>
      <a class="link-row" href="/terms">Conditions générales <span aria-hidden="true">›</span></a>
    </div>
  </section>
  <section class="panel panel-danger">
    <h2>Mes données</h2>
    <p class="muted">Supprime les suivis et préférences enregistrés sur cet appareil. Les alertes Telegram sont désactivées.</p>
    ${state.confirmClear
      ? `<p class="alert alert-bad">Confirmer la suppression ?</p><div class="chip-row"><button type="button" class="btn btn-danger-solid" data-action="clear-confirm">Oui, tout supprimer</button><button type="button" class="btn" data-action="clear-cancel">Annuler</button></div>`
      : `<button type="button" class="btn btn-danger" data-action="clear-start">Supprimer mes données locales</button>`}
  </section>
  ${embedded ? '' : `<p class="foot">${FOOT}</p>`}`;
}

export function renderEspace(data) {
  return `${pageHead('Profil', 'Votre langue, vos suivis, vos alertes Telegram et l’administration — tout au même endroit.')}
  ${renderFollows(data, true)}
  ${renderSettings(true)}`;
}
