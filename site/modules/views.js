// Écrans de la nouvelle interface : Accueil (résultats en avant),
// Configurations, Marchés, Ligues, Matchs, Suivis et Réglages.
// Chaque détail est une page (#/...), accessible par le bouton retour.

import { state, isFollowing, isDelayedAccess } from './state.js';
import { t } from './i18n.js';
import {
  esc, fmtPct, fmt1, fmtInt, fmtBrier, fmtRoi, roiFrom,
  signatureLabel, marketLabel, goalMarketLabel, plur, favoriteLabel,
  evaluableStats, dayLabel, timeLabel, fmtDate, followMatches, followBestRoi, configLeagueRoi, pooledRoi, followTitle, leagueStyle,
  buildExplorerRows, decodeSignature, zoneOfLeagueName, wilsonLow,
  marginalByCode, marginalBlocks, crossRow, crossPageKey, ROI_SOLID_STAKED,
} from './core.js';

const FOOT = 'Outil d’analyse statistique · Réservé aux 18+ · Aucun gain garanti · Informations indicatives, pas un conseil en paris.';
const enc = encodeURIComponent;

export const configHref = (code) => (String(code || '').includes('*')
  ? margeHref(code)
  : `#/configuration/${enc(code)}`);
export const margeHref = (code) => `#/marge/${enc(code)}`;
export const configLigueHref = (cfg, lg) => `#/config-ligue/${enc(cfg)}/${enc(lg)}`;
export const configMarcheHref = (cfg, mk) => `#/config-marche/${enc(cfg)}/${enc(mk)}`;
export const marcheLigueHref = (mk, lg) => `#/marche-ligue/${enc(mk)}/${enc(lg)}`;
export const zoneMarcheHref = (zone, mk) => `#/zone-marche/${enc(zone)}/${enc(mk)}`;
export const marketHref = (key) => `#/marche/${enc(key)}`;
export const leagueHref = (name) => `#/ligue/${enc(name)}`;
export const zoneHref = (name) => `#/zone/${enc(name)}`;
const zoneOfLeague = (name) => {
  const n = String(name || '').trim();
  const i = n.indexOf(':');
  return i > 0 ? n.slice(0, i).trim() : n;
};
export const matchHref = (id) => `#/match/${enc(id)}`;

// Retour contextuel : l'app mémorise la route précédente (data-action="back") ;
// href/data-href = page parente logique, utilisée en accès direct. Le libellé
// nomme la destination réelle quand elle est connue (session ou sessionStorage).
const BACK_LABELS = {
  '': 'Accueil', home: 'Accueil', matchs: 'Accueil', explorer: 'Explorer',
  configurations: 'Explorer', marches: 'Explorer', ligues: 'Explorer',
  configuration: 'Configuration', marge: 'Configuration marginale', marche: 'Marché', ligue: 'Ligue', zone: 'Zone',
  'config-ligue': 'Croisement', 'config-marche': 'Croisement', 'marche-ligue': 'Croisement', 'zone-marche': 'Croisement',
  match: 'Match', espace: 'Profil', suivis: 'Profil', reglages: 'Profil',
  detecteur: 'Détecteur', motif: 'Accueil', cotes: 'Cotes',
};
const backLink = (fallback) => {
  const prevName = String(state._prevHash || '').replace(/^#\/?/, '').split('/')[0].split('?')[0];
  const label = BACK_LABELS[prevName];
  return `<a class="back-link" href="${fallback}" data-action="back" data-href="${fallback}">← Retour${label ? ` à ${label}` : ''}</a>`;
};
// Les dates du payload sont des jours sans heure : ne jamais afficher 00:00.
const hasClock = (m) => { const d = new Date(m?.at); return Boolean(m?.at) && (d.getUTCHours() !== 0 || d.getUTCMinutes() !== 0); };

function pageHead(title, sub = '', backHref = null, plain = false) {
  const words = String(title).trim().split(/\s+/);
  const last = words.pop();
  const heading = plain ? esc(title) : words.length ? `${esc(words.join(' '))} <em>${esc(last)}</em>` : esc(title);
  return `<div class="page-head">
    ${backHref ? backLink(backHref) : ''}
    <h1 tabindex="-1">${heading}</h1>
    ${sub ? `<p class="page-sub">${esc(sub)}</p>` : ''}
  </div>`;
}

// Brier affiché sans étiquette qualitative : les échelles du Brier favori
// diffèrent selon les marchés (favori ~12 % au score exact, ~60 % au 1X2).
// On montre le multiclasse quand il est calculable, sinon le Brier du favori.
const brierOf = (x) => x?.brier_multiclasse ?? x?.brierMulticlasse ?? x?.brier ?? null;
const brierIsMulti = (x) => x?.brier_multiclasse != null || x?.brierMulticlasse != null;
const brierTile = (x, multiLabel, favLabel) =>
  [brierIsMulti(x) ? multiLabel : favLabel, fmtBrier(brierOf(x)), 'muted'];

// Vert réservé aux échantillons exploitables (≥100 joués) ; un petit
// échantillon reste neutre ou ambre, jamais récompensé comme un résultat solide.
const tauxClass = (t, n) => {
  if (!isNumSafe(t)) return '';
  if (isNumSafe(n) && +n < 100) return +n < 20 ? 'muted' : 'warn';
  return +t >= 60 ? 'good' : +t >= 52 ? '' : 'bad';
};
const isNumSafe = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(+v);
const icText = (ic) => (Array.isArray(ic) && isNumSafe(ic[0]) && isNumSafe(ic[1])
  ? `IC95 ${fmtPct(ic[0])}–${fmtPct(ic[1])}` : '');
const withIc = (ic) => (icText(ic) ? `<small class="kpi-sub">${icText(ic)}</small>` : '');

const normalizeQuery = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

// Échelle unique partout (cf. GLOSSARY.md) : <20 petit échantillon,
// 20-99 tendance à confirmer, ≥100 échantillon exploitable.
function sampleTier(joues) {
  if (!isNumSafe(joues)) return null;
  const n = Number(joues);
  if (n === 0) return { cls: 'muted', label: 'Aucun match joué' };
  if (n < 20) return { cls: 'warn', label: 'Petit échantillon' };
  if (n < 100) return { cls: '', label: 'Tendance à confirmer' };
  return { cls: 'good', label: 'Échantillon exploitable' };
}

function sampleBadge(joues) {
  const tier = sampleTier(joues);
  if (!tier) return '';
  const n = Number(joues);
  const detail = n > 0 && n < 100 ? ` (${plur(n, 'joué', 'joués')})` : '';
  return `<span class="badge ${tier.cls}">${tier.label}${detail}</span>`;
}

function sampleBadgeRow(joues) {
  const tier = sampleTier(joues);
  return tier ? `<span class="badge ${tier.cls}">${tier.label}</span>` : '';
}

function glossaryLink(label = 'Comprendre', term = '') {
  return `<button type="button" class="link-btn" data-action="glossary"${term ? ` data-term="${esc(term)}"` : ''}>${esc(label)}</button>`;
}

const termSlug = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function proofLineHtml(joues) {
  const tier = sampleTier(joues);
  if (!tier) return '';
  const n = Number(joues);
  const term = n === 0 || n < 20 ? 'petit-echantillon' : n < 100 ? 'tendance-a-confirmer' : 'echantillon-exploitable';
  const link = ` ${glossaryLink('Comprendre', term)}`;
  if (n === 0) return `<p class="note">Preuve : aucun match joué évaluable pour le moment.${link}</p>`;
  if (n < 20) return `<p class="note">Preuve : petit échantillon (${plur(n, 'joué', 'joués')}) — ne concluez pas à partir de ce taux.${link}</p>`;
  if (n < 100) return `<p class="note">Preuve : tendance à confirmer (${plur(n, 'joué', 'joués')}, seuil exploitable 100) — à lire avant de décider.${link}</p>`;
  return `<p class="note">Preuve : échantillon exploitable (${plur(n, 'joué', 'joués')}) — toujours sans garantie de gain.${link}</p>`;
}

// Un ROI sous 20 paris cotés reste visible mais neutralisé : il n'est pas
// comparable à un ROI adossé à un échantillon solide.
const ROI_THIN_NOTE = `moins de ${ROI_SOLID_STAKED} paris — non concluant`;
const thinRoi = (staked) => isNumSafe(staked) && +staked > 0 && +staked < ROI_SOLID_STAKED;
function roiHtml(roi, staked = null) {
  if (roi == null) return '<span class="muted">ROI non calculable</span>';
  if (thinRoi(staked)) return `<span class="muted">ROI ${fmtRoi(roi)} · ${plur(staked, 'pari', 'paris')} — non concluant</span>`;
  return `<span class="${roi >= 0 ? 'good' : 'bad'}">ROI ${fmtRoi(roi)}</span>`;
}

// ROI mis en avant : meilleur marché du périmètre (libellé + ROI), jamais
// le ROI global tous marchés confondus.
function bestRoiHtml(best) {
  if (!best || best.roiPct == null) return roiHtml(null);
  if (best.pooled) return roiHtml(best.roiPct, best.staked);
  const denom = best.staked != null ? ` <span class="muted">(${plur(best.staked, 'pari coté', 'paris cotés')} parmi 8 marchés testés)</span>` : '';
  const thin = thinRoi(best.staked);
  const head = thin ? `<span class="muted">Meilleur marché :</span>` : `<span class="muted">Meilleur marché :</span>`;
  return `<span class="${thin ? 'muted' : best.roiPct >= 0 ? 'good' : 'bad'}">${head} ${esc(best.label)} ${fmtRoi(best.roiPct)}${denom}${thin ? ' <span class="muted">— non concluant</span>' : ''}</span>`;
}

function bestTile(best) {
  if (!best) return ['Meilleur marché', 'Non disponible', 'muted'];
  if (best.pooled) {
    const thin = thinRoi(best.staked);
    return ['ROI du périmètre', `${fmtRoi(best.roiPct)}${thin ? `<small class="kpi-sub">${ROI_THIN_NOTE}</small>` : ''}`, thin ? 'muted' : best.roiPct >= 0 ? 'good' : 'bad'];
  }
  const denom = best.staked != null ? ` (${plur(best.staked, 'pari coté', 'paris cotés')} parmi 8 marchés testés)` : '';
  const thin = thinRoi(best.staked);
  return [`Meilleur marché : ${best.label}${denom}`, `${fmtRoi(best.roiPct)}${thin ? `<small class="kpi-sub">${ROI_THIN_NOTE}</small>` : ''}`, thin ? 'muted' : best.roiPct >= 0 ? 'good' : 'bad'];
}

function scopeAttrs({ cfg = null, mk = null, lg = null, zone = null }) {
  return [
    cfg ? `data-cfg="${esc(cfg)}"` : '',
    mk ? `data-mk="${esc(mk)}"` : '',
    lg ? `data-lg="${esc(lg)}"` : '',
    zone ? `data-zone="${esc(zone)}"` : '',
  ].join(' ');
}

// Un seul point d'entrée : « Suivre » ouvre la carte de personnalisation
// (périmètre pré-rempli avec celui de la fiche/ligne, ajustable avant
// enregistrement). Suivi existant : la carte l'édite.
function followButton(scope, label) {
  const { cfg = null, mk = null, lg = null, zone = null } = scope || {};
  const on = isFollowing(cfg, mk, lg, zone);
  const text = label || (on ? '✓ Suivi' : 'Suivre');
  return `<button type="button" class="btn ${on ? 'btn-on' : ''}" data-action="follow-edit" ${scopeAttrs(scope)} aria-pressed="${on}">${esc(text)}</button>`;
}

/* ---------- Dialogue « Personnaliser le suivi » ----------
 * Reprend la carte d'avant (choix libre du périmètre) avec la Zone en
 * plus : configuration, marché, ligue et/ou zone se combinent librement
 * (ex. un marché d'une configuration, un marché d'une ligue). Le mode
 * Alertes (toutes/aucune) et l'intensité minimale sont ceux du suivi.
 * Le brouillon vit dans state.followDraft ; les listes sont alimentées
 * par les données chargées, jamais inventées. */

const FOLLOW_MIN_OPTIONS = Object.freeze([
  ['all', 'Forte et +'],
  ['mid', 'Modérée et +'],
  ['low', 'Faible et +'],
]);

function followOption(value, label, current) {
  return `<option value="${esc(value)}" ${String(current ?? '') === String(value) ? 'selected' : ''}>${esc(label)}</option>`;
}

function followSelect(id, label, emptyLabel, options, current) {
  return `<div class="follow-field"><label for="${id}">${esc(label)}</label>
  <select id="${id}" class="follow-select" data-follow-field="${id}">${followOption('', emptyLabel, current || '')}${options}</select></div>`;
}

export function followDialogHtml(data, draft) {
  const d = draft || {};
  const cfgOptions = [...(data?.configurations || []), ...(data?.marges || [])]
    .map((c) => followOption(c.code, c.code, d.cfg));
  const mkOptions = (data?.markets || []).map((m) => followOption(m.key, marketLabel(m.key), d.mk));
  const lgOptions = (data?.leagues || []).map((l) => followOption(l.name, l.name, d.lg));
  const zoneNames = [...new Set([
    ...(data?.zones || []).map((z) => z.name),
    ...(data?.leagues || []).map((l) => zoneOfLeagueName(l.name)),
  ])].filter(Boolean).sort((a, b) => a.localeCompare(b, 'fr'));
  const zoneOptions = zoneNames.map((z) => followOption(z, z, d.zone));
  const title = followTitle(d) !== 'Suivi' ? followTitle(d) : 'Choisissez ce que vous voulez suivre';
  const hasScope = Boolean(d.cfg || d.mk || d.lg || d.zone);
  const upcoming = hasScope ? followMatches(d).filter((m) => m.up).length : 0;
  const mode = d.mode === 'none' ? 'none' : 'all';
  const min = FOLLOW_MIN_OPTIONS.some(([v]) => v === d.min) ? d.min : 'all';
  const seg = (extra) => `<div class="seg" role="group"${extra}>${FOLLOW_MIN_OPTIONS.map(([v, l]) => `<button type="button" aria-pressed="${min === v}" class="${min === v ? 'on' : ''}" data-action="follow-draft-min" data-value="${v}">${l}</button>`).join('')}</div>`;
  return `<h2>${d.oldKey ? 'Modifier le suivi' : 'Personnaliser le suivi'}</h2>
  <p class="follow-dialog-title">${esc(title)}</p>
  <p class="muted">Combinez librement : une configuration, un marché (d'une configuration, d'une ligue ou seul), une ligue, une zone — ou plusieurs critères à la fois. Laissez un critère sur « Tous » pour ne pas le fixer.</p>
  ${followSelect('follow-cfg', 'Configuration', 'Toutes les configurations', cfgOptions.join(''), d.cfg)}
  ${followSelect('follow-mk', 'Marché', 'Tous les marchés', mkOptions.join(''), d.mk)}
  ${followSelect('follow-lg', 'Ligue', 'Toutes les ligues', lgOptions.join(''), d.lg)}
  ${followSelect('follow-zone', 'Zone', 'Toutes les zones', zoneOptions.join(''), d.zone)}
  <p class="muted" aria-live="polite">${hasScope ? `${plur(upcoming, 'match à venir concerné', 'matchs à venir concernés')} par ce périmètre.` : 'Choisissez au moins un critère.'}</p>
  <p class="follow-label">Alertes</p>
  <div class="seg" role="group" aria-label="${esc(t('Alertes de ce suivi'))}">
    <button type="button" aria-pressed="${mode === 'all'}" class="${mode === 'all' ? 'on' : ''}" data-action="follow-draft-mode" data-value="all">Toutes</button>
    <button type="button" aria-pressed="${mode === 'none'}" class="${mode === 'none' ? 'on' : ''}" data-action="follow-draft-mode" data-value="none">Aucune</button>
  </div>
  ${mode === 'all' ? `<p class="follow-label">Intensité minimale</p>${seg(` aria-label="${esc(t('Intensité minimale'))}"`)}<p class="muted">Niveau du favori Résultat (1X2) à partir duquel alerter, dans ce périmètre. Hors périmètre suivi, seules les nouveautés fortes partent.</p>` : '<p class="muted">Le suivi reste dans Mes suivis, sans alerte.</p>'}
  <div class="follow-dialog-actions">
    <button type="button" class="btn btn-primary" data-action="follow-save" ${hasScope ? '' : 'disabled'}>${d.oldKey ? 'Enregistrer' : 'Suivre'}</button>
    ${d.oldKey ? '<button type="button" class="btn btn-danger" data-action="follow-delete">Ne plus suivre</button>' : ''}
  </div>`;
}

const followHeadButtons = (scope) => followButton(scope);

export function loadingHtml() {
  return `${pageHead('Accueil', 'Chargement des données…')}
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
    <p><a class="btn" href="#/" data-action="back" data-href="#/">← Retour</a></p><p class="foot">${FOOT}</p>`;
}

/* ---------- Lignes de matchs ---------- */

export function matchRow(m, marketKey = null) {
  const st = leagueStyle(m.league);
  const isMarketRow = Boolean(marketKey || m.marketKey);
  const effectiveMarket = marketKey || m.marketKey;
  const favLabel = m.marketKey ? (m.marketFavLabel || m.favLabel) : m.favLabel;
  const favProb = m.marketKey ? (m.marketFavProb ?? m.favProb) : m.favProb;
  const marketRes = m.marketKey ? m.marketRes : m.res;
  const right = m.up
    ? `<span class="mrow-metric"><span class="muted">${isMarketRow ? 'Favori du marché' : 'Favori'}</span><b>${esc(favLabel || 'Non disponible')}</b><span class="muted">${favProb == null ? '' : fmtProbOdds(favProb)}</span></span>`
    : `<span class="mrow-metric"><b class="score">${esc(m.score || '—')}</b>${
        marketRes === 'c' ? '<span class="badge good">Confirmé</span>'
        : marketRes === 'i' ? '<span class="badge bad">Infirmé</span>'
        : '<span class="badge muted">Non évaluable</span>'
      }</span>${isMarketRow ? `<span class="mrow-metric-fav"><span class="muted">Favori ${esc(marketLabel(effectiveMarket))}</span><b>${esc(favLabel || '—')}</b><span class="muted">${favProb == null ? '' : fmtProbOdds(favProb)}</span></span>` : ''}`;
  return `<a class="mrow" href="${matchHref(m.id)}">
    <span class="mrow-time">${hasClock(m) ? esc(timeLabel(m.at)) : ''}</span>
    <span class="mrow-main">
      <b>${esc(m.home)} – ${esc(m.away)}</b>
      <span class="muted"><i class="dot" style="background:${st.color}"></i>${esc(m.league)}${m.ht ? ` · Mi-temps ${esc(m.ht)}` : ''}</span>
      <span class="muted">${m.signature ? esc(m.signature) : 'Signature non disponible'} · ${plur(m.marketsCount ?? 'Non disponible', 'marché', 'marchés')}</span>
    </span>${right}
  </a>`;
}

function detailErrorHtml(action = 'detail-retry') {
  return `<div class="alert alert-warn" role="alert">Chargement impossible (réseau ou serveur), ce n’est pas un résultat vide.<br><button type="button" class="btn" data-action="${action}">Réessayer</button></div>`;
}

function matchGroups(list, emptyHtml, marketKey = null) {
  if (!list.length) return emptyHtml || '<p class="empty">Aucun match à afficher pour le moment.</p>';
  const groups = [];
  for (const m of list) {
    const last = groups[groups.length - 1];
    if (last && last.day === m.day) last.rows.push(m);
    else groups.push({ day: m.day, at: m.at, rows: [m] });
  }
  return groups
    .map((g) => `<section class="day-group"><h2 class="day-title"><span>${esc(dayLabel(g.at) || g.day)}</span><span class="muted">${plur(g.rows.length, 'match', 'matchs')}</span></h2><div class="card-list">${g.rows.map((m) => matchRow(m, marketKey)).join('')}</div></section>`)
    .join('');
}




function detailSelectorHtml(items, current, label = 'Détail') {
  return `<div class="seg detail-selector" role="group" aria-label="${esc(t(label))}">
    ${items.map(([v, l]) => `<button type="button" aria-pressed="${current === v}" class="${current === v ? 'on' : ''}" data-action="tab" data-tab="${v}" data-value="${v}">${esc(l)}</button>`).join('')}
  </div>`;
}

const scopeRowHtml = (href, title, sub, taux) => `<a class="grow-row" href="${href}"><span class="grow"><b>${esc(title)}</b><span class="muted">${esc(sub)}</span></span><span class="mrow-metric"><b class="${tauxClass(taux)}">${fmtPct(taux)}</b></span></a>`;

function detailMatchesSectionHtml(page, emptyLabel = 'Aucun match à afficher pour le moment.', marketKey = null) {
  const shown = page ? page.matchs : [];
  const total = page ? page.total : 0;
  return `${page?.loading && !shown.length ? '<p class="empty">Chargement des matchs…</p>' : page?.error && !shown.length ? detailErrorHtml() : matchGroups(shown, `<p class="empty">${esc(emptyLabel)}</p>`, marketKey)}
  ${page?.error && shown.length ? detailErrorHtml() : ''}
  ${page && !page.loading && !page.error && shown.length < total ? `<button type="button" class="btn btn-block" data-action="match-more">Afficher plus (${total - shown.length} autres)</button>` : ''}`;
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
  // Fraîcheur = dernière collecte ; période des stats = matchs joués.
  // Les dates futures (matchs à venir) ne doivent jamais dater la collecte.
  const periode = data?.overview?.periode_jouee || data?.overview?.periode || {};
  const visibleLatest = periode.max || null;
  const collected = data?.overview?.derniere_collecte || null;
  const latest = collected || visibleLatest;
  const dayOf = (v) => (v ? String(v).slice(0, 10) : null);
  const latestDay = dayOf(latest);
  const unknown = !data?.overview || !latestDay;
  const ageDays = latestDay ? Math.max(0, Math.floor((Date.now() - Date.parse(`${latestDay}T12:00:00`)) / 86400000)) : null;
  const stale = ageDays != null && ageDays > 2;
  const incident = blocked || !active || (lastStatus !== null && lastStatus >= 400) || unknown || stale;
  const label = blocked || !active ? 'Données temporairement indisponibles'
    : unknown ? 'Fraîcheur inconnue'
    : isDelayedAccess() ? 'Données retardées de 48 h'
    : stale ? `Données anciennes (il y a ${ageDays} j)`
    : incident ? 'Données temporairement en retard'
    : 'Données à jour';
  return { incident, label, latest: latest ? isoDayLabel(latest) : '—', visibleLatest: visibleLatest ? isoDayLabel(visibleLatest) : '—' };
}

function fmtQ(q) {
  if (!Number.isFinite(q)) return 'q = —';
  return q < 0.001 ? `q < ${fmtBrier(0.001)}` : `q = ${fmtBrier(Math.round(q * 1000) / 1000)}`;
}

function renderMotifsSection(data) {
  const motifs = (data.patterns?.motifs || []).filter((m) => m.significant);
  const tested = data.patterns?.testsExplored;
  const motifsUnavailable = !data.patterns;
  return `<section class="section thread-item">
    <div class="sec-head"><h2>Motifs statistiquement solides</h2><span>FDR · ≥100 joués</span></div>
    <p class="section-sub">Configurations dont le taux de confirmation s’écarte du reste des matchs au-delà du hasard (comparaisons multiples corrigées — FDR : écart au-delà du hasard probable, pas du bruit). <b>q</b> = probabilité que l’écart soit un simple hasard après cette correction ; plus q est petit, plus le motif est solide. Minimum 100 matchs évaluables par configuration${data.patterns?.referenceTauxPct != null ? ` · taux de référence ${fmtPct(data.patterns.referenceTauxPct)}` : ''}. ${glossaryLink('Comprendre les motifs', 'motif')}</p>
    ${motifs.length
      ? `<div class="card-list">${motifs.slice(0, 5).map((m) => {
          const c = data.configurations.find((x) => x.code === m.code);
          return `<a class="grow-row" href="${motifHref(m)}">
            <span class="grow"><b>${esc(c?.label || signatureLabel(m.code))}</b><span class="muted mono">${esc(m.code)}${m.bande ? ` · bande ${esc(m.bande)}` : ''}${m.mouvement ? ` · mouvement ${esc(MOVE_LABELS[m.mouvement] || m.mouvement)}` : ''}</span><span class="muted">${m.n} joués · ${m.hits} confirmations${m.tauxValidation != null ? ` · validation ${fmtPct(m.tauxValidation)} (${m.nValidation} joués)` : ''}</span></span>
            <span class="mrow-metric"><b class="${tauxClass(m.taux)}">${fmtPct(m.taux)}</b><span class="badge good">${fmtQ(m.qValue)}</span></span>
          </a>`;
        }).join('')}</div>`
      : motifsUnavailable
        ? '<p class="empty">Les motifs n’ont pas pu être chargés pour le moment : ce n’est pas le signe qu’il n’existe aucun motif.</p>'
        : `<p class="empty">Aucun motif significatif pour l’instant${tested ? ` (${tested} configuration${tested > 1 ? 's ont' : ' a'} passé le seuil de 100 joués et été testée${tested > 1 ? 's' : ''}, sans écart établi au-delà du hasard)` : ' : aucune configuration n’a encore 100 matchs joués évaluables'}.</p>`}
  </section>`;
}

function ledVars(r) {
  const t = r.taux;
  if (!isNumSafe(t)) return ['var(--muted)', r.taux == null ? 'neg' : ''];
  // Petit échantillon : jamais en vert, même avec un taux spectaculaire.
  if (isNumSafe(r.n) && r.n < 100) return r.n < 20 ? ['var(--muted)', 'neg'] : ['var(--warn-solid)', ''];
  if (t >= 60) return ['var(--volt)', ''];
  if (t < 52) return t < 45 ? ['var(--bad)', 'neg'] : ['var(--warn-solid)', ''];
  return ['var(--warn-solid)', ''];
}
function ledRow(r, index, href) {
  const [c, extra] = ledVars(r);
  const title = r.cfg ? signatureBlocksHtml(r.cfg) : esc(r.label || '');
  return `<div class="r ${extra}" style="--c:${c}"><a class="rm" href="${href}"><span class="ix">${String(index + 1).padStart(2, '0')}</span><span class="t">${title}<small>${r.context || ''}</small></span><span class="v">${fmtPct(r.taux)}</span><span class="nn">${esc(r.nLabel || '')}<br>${r.roiHtml || ''}</span><span class="rbar"><i style="width:${isNumSafe(r.taux) ? Math.max(0, Math.min(100, r.taux)) : 0}%"></i></span></a></div>`;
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
  return `<span class="sig-blocks" role="group" aria-label="${esc(t('Signature'))} : ${esc(decodeSignature(code).join(', '))}">${parts.map((part, i) => `<button type="button" class="sig-block ${cls(part)}" data-sig-label="${esc(t(titles[i] || ''))} : ${esc(part)}" aria-label="${esc(t(titles[i] || ''))} : ${esc(part)}" aria-expanded="false" title="${esc(t(titles[i] || ''))} : ${esc(part)}">${esc(part)}</button>`).join('')}<span class="sig-block-detail" hidden></span></span>`;
}

function signatureLegendHtml() {
  return `<details class="sig-legend"><summary>Légende de la signature</summary><p class="note">Signature : Résultat (1/X/2) · BTTS (Oui/Non) · Mi-temps (1/X/2) · Buts (G1–G4). ${glossaryLink('Comprendre', 'signature')}</p></details>`;
}

function isoDayLabel(iso) {
  const ms = Date.parse(iso || '');
  return Number.isFinite(ms) ? dayLabel(ms) : String(iso || 'Non disponible').slice(0, 10);
}
function isoDateLabel(iso) {
  const ms = Date.parse(`${String(iso || '').slice(0, 10)}T12:00:00`);
  return Number.isFinite(ms) ? fmtDate(ms, { day: 'numeric', month: 'long', year: 'numeric' }) : String(iso || 'Non disponible');
}

const proInfo = () => state.proInfo || null;
const isProUser = () => !isDelayedAccess() && (() => { const i = proInfo(); return !i || i.paymentsEnabled === false || i.isPro; })();
// Bandeau affiché sur toutes les pages pour un visiteur non abonné quand
// les paiements sont actifs : données retardées de 48 h, temps réel et
// alertes réservés aux abonnés Pro.
export function publicDelayBannerHtml() {
  if (!isDelayedAccess()) return '';
  return `<div class="pro-lock public-delay-banner" role="note"><div><h2 class="pro-title">Données retardées de 48 h</h2><p>Les visiteurs voient les matchs terminés depuis au moins 48 h. Les données en temps réel, les prochains matchs, les suivis et les alertes Telegram sont réservés aux abonnés Pro.</p></div>${proCtaHtml()}</div>`;
}
const PRO_PRICE = () => proInfo()?.priceStars || 2000;
// Lien profond vers la Mini App Telegram (bouton principal du bot) : le
// paiement Stars/crypto exige une session Telegram vérifiée.
export const TELEGRAM_APP_URL = 'https://t.me/truvaluebot?startapp=pro';
// Lien profond du bot : envoie /start alertes, lie le chat et active les alertes.
export const TELEGRAM_BOT_ALERTS_URL = 'https://t.me/truvaluebot?start=alertes';
function telegramProCtaHtml() {
  return `<div class="pro-cta-web"><a class="btn btn-primary" href="${TELEGRAM_APP_URL}" target="_blank" rel="noopener">Ouvrir Truevalue dans Telegram</a><p class="muted">Le paiement et l’activation Pro se font dans la Mini App Telegram.</p></div>`;
}
function proCtaHtml() {
  const i = proInfo();
  if (i?.paymentsEnabled) {
    if (!i.authenticated) return telegramProCtaHtml();
    return `<button type="button" class="btn btn-primary" data-action="pro-subscribe" ${state.proBusy ? 'disabled aria-busy="true"' : ''}>${state.proBusy ? 'Ouverture du paiement…' : `Passer Pro — ${fmtInt(PRO_PRICE())} Stars / 30 j`}</button>${cryptoButtonHtml(selectedCryptoPlan())}`;
  }
  return `<a class="btn btn-primary" href="#/espace">Voir l'abonnement Pro dans Profil</a>`;
}
function proBlockHtml(note = 'Prochains matchs complets, alertes sur vos suivis et lecture sans verrou.') {
  const i = proInfo();
  if (isProUser() && i?.paymentsEnabled) return `<p class="note pro-note"><b>Pro actif.</b> ${esc(note)}</p>`;
  return `<div class="pro-lock"><div><h2 class="pro-title">Truevalue Pro</h2><p>${esc(note)} Offre&nbsp;: ${fmtInt(PRO_PRICE())} Stars pour 30 jours.</p></div>${proCtaHtml()}</div>`;
}

// Formules Pro servies par /api/auth/status (pro_plans) ; replis alignés
// sur les défauts serveur si l'API ne les expose pas encore.
function proPlans() {
  const fromApi = Array.isArray(proInfo()?.plans) ? proInfo().plans : [];
  const clean = fromApi
    .filter((p) => p && p.id && Number(p.priceStars) >= 1 && Number(p.days) >= 1)
    .map((p) => ({ id: String(p.id), days: Number(p.days), priceStars: Number(p.priceStars) }));
  if (clean.length) return clean;
  return [
    { id: 'weekly', days: 7, priceStars: 500 },
    { id: 'monthly', days: 30, priceStars: PRO_PRICE() },
    { id: 'annual', days: 365, priceStars: 15000 },
  ];
}
function selectedProPlan() {
  const plans = proPlans();
  return plans.find((p) => p.id === state.proPlan) || plans.find((p) => p.id === 'monthly') || plans[0];
}
function fmtUsd(v) {
  const n = Number(v);
  return Number.isFinite(n) ? `${n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $` : '';
}
// Formules crypto servies par /api/auth/status (crypto_plans, prix USD) ;
// replis alignés sur les défauts serveur (équivalent Stars 500/2000/15000).
function cryptoPlans() {
  const fromApi = Array.isArray(proInfo()?.cryptoPlans) ? proInfo().cryptoPlans : [];
  const clean = fromApi
    .filter((p) => p && p.id && Number(p.priceUsd) > 0 && Number(p.days) >= 1)
    .map((p) => ({ id: String(p.id), days: Number(p.days), priceUsd: Number(p.priceUsd) }));
  if (clean.length) return clean;
  return [
    { id: 'weekly', days: 7, priceUsd: 6.5 },
    { id: 'monthly', days: 30, priceUsd: 26 },
    { id: 'annual', days: 365, priceUsd: 190 },
  ];
}
function selectedCryptoPlan() {
  const plans = cryptoPlans();
  return plans.find((p) => p.id === state.proPlan) || plans.find((p) => p.id === 'monthly') || plans[0];
}
// Saisie code promo : réduction appliquée aux factures suivantes, ou
// jours gratuits échangés immédiatement (validés côté serveur).
function promoBlockHtml() {
  const applied = state.proPromoApplied;
  if (applied) return `<p class="note">Code promo <b>${esc(applied.code)}</b> actif : −${esc(String(applied.percent))} % à la prochaine facture. <button type="button" class="btn" data-action="promo-clear">Retirer</button></p>`;
  return `<div class="promo-block"><div class="row-between"><label for="promo-code-input">Code promo</label><input id="promo-code-input" class="admin-input" type="text" autocomplete="off" spellcheck="false" placeholder="Ex. BIENVENUE20" value="${esc(state.proPromoDraft || '')}"></div><div class="chip-row"><button type="button" class="btn" data-action="promo-apply" ${state.proBusy ? 'disabled aria-busy="true"' : ''}>${state.proBusy ? 'Vérification…' : 'Appliquer le code'}</button></div><p class="muted">Réduction immédiate au paiement, ou jours offerts crédités tout de suite.</p></div>`;
}
function affiliateBlockHtml() {
  const a = state.affiliateInfo;
  if (!a?.affiliate_code) return '';
  const link = a.affiliate_link ? ` · <a href="${esc(a.affiliate_link)}" target="_blank" rel="noopener">lien de parrainage</a>` : '';
  const claim = a.attributed_to
    ? '<p class="muted">Vous êtes déjà rattaché à un parrain.</p>'
    : `<div class="row-between"><label for="affiliate-code-input">Code de mon parrain</label><input id="affiliate-code-input" class="admin-input" type="text" autocomplete="off" spellcheck="false" placeholder="AFF-…"></div><div class="chip-row"><button type="button" class="btn" data-action="affiliate-claim">Associer ce code</button></div>`;
  return `<div class="affiliate-block"><h3>Parrainage — gagnez 20 %</h3><p class="note">Votre code affilié : <code>${esc(a.affiliate_code)}</code>${link}. Les personnes qui s'inscrivent via votre lien ou votre code vous rapportent 20 % de leurs paiements pendant 180 jours.</p><p class="muted">Filleuls : ${fmtInt(a.filleuls || 0)} · Commissions en attente : ${fmtInt(a.pending_stars || 0)} Stars / ${fmtUsd(a.pending_usd || 0)} · Déjà versées : ${fmtInt(a.paid_stars || 0)} Stars / ${fmtUsd(a.paid_usd || 0)}.</p>${claim}</div>`;
}
function cryptoButtonHtml(selPlan) {
  const i = proInfo();
  if (!i?.nowPaymentsEnabled) return `<button type="button" class="btn" disabled title="Pas encore disponible">Payer en crypto — prochainement</button>`;
  const cp = cryptoPlans().find((p) => p.id === selPlan?.id) || selectedCryptoPlan();
  return `<button type="button" class="btn" data-action="pro-subscribe-crypto" ${state.proBusy ? 'disabled aria-busy="true"' : ''}>${state.proBusy ? 'Ouverture du paiement…' : `Payer en crypto — ${fmtUsd(cp.priceUsd)} / ${cp.days} jours`}</button>`;
}
function proBenefitsHtml() {
  return `<ul class="pro-benefits">
    <li>Temps réel : tous les matchs du jour et à venir</li>
    <li>Alertes Telegram sur vos suivis, avant le coup d’envoi</li>
    <li>Suivis illimités : configurations, marchés, ligues et zones</li>
    <li>Historique complet et fiches détaillées</li>
  </ul>`;
}
function proAnnualNoteHtml() {
  const plans = proPlans();
  const annual = plans.find((p) => p.id === 'annual');
  const monthly = plans.find((p) => p.id === 'monthly');
  if (!annual || !monthly || annual.priceStars >= monthly.priceStars * 12) return '';
  return `<p class="note">${esc(t('Formule annuelle : {price} Stars pour {days} jours (au lieu de {full} au tarif mensuel).', {
    price: fmtInt(annual.priceStars), days: annual.days, full: fmtInt(monthly.priceStars * 12),
  }))}</p>`;
}
// Bloc Pro de l'espace Profil : statut, échéance/grâce (rappel in-app),
// formules et renouvellement Stars ou crypto.
function proSpaceHtml() {
  const i = proInfo();
  if (!i?.paymentsEnabled) return '';
  const plans = proPlans();
  const sel = selectedProPlan();
  const planButtons = plans.map((p) => `<button type="button" class="btn pro-plan-btn" data-action="pro-plan" data-value="${esc(p.id)}" aria-pressed="${p.id === sel.id}"><b>${esc(t(PRO_PLAN_LABELS[p.id] || p.id))} · ${fmtInt(p.priceStars)} Stars</b><small>${esc(t('{days} jours', { days: p.days }))}</small></button>`).join('');
  const subscribe = `<button type="button" class="btn btn-primary" data-action="pro-subscribe" ${state.proBusy ? 'disabled aria-busy="true"' : ''}>${state.proBusy ? 'Ouverture du paiement…' : `Passer Pro — ${fmtInt(sel.priceStars)} Stars / ${sel.days} jours`}</button>`;
  const exp = Date.parse(i.expiresAt || '');
  const grace = Date.parse(i.graceUntil || '') || (Number.isFinite(exp) ? exp + 3 * 86_400_000 : NaN);
  const now = Date.now();
  let status;
  if (Number.isFinite(exp)) {
    if (now >= grace) status = `<p class="note">Abonnement Pro expiré le ${esc(isoDayLabel(i.expiresAt))}. Renouvelez pour retrouver l’accès complet et vos alertes.</p>`;
    else if (now >= exp) status = `<p class="note"><b>Période de grâce :</b> votre Pro reste actif jusqu’au ${esc(isoDayLabel(i.graceUntil || new Date(grace).toISOString()))}. Renouvelez avant cette date pour éviter l’interruption.</p>`;
    else if (exp - now <= 3 * 86_400_000) status = `<p class="note"><b>Expiration proche :</b> votre Pro expire le ${esc(isoDayLabel(i.expiresAt))} (grâce de 3 jours incluse).</p>`;
    else status = `<p class="note"><b>Pro actif</b> jusqu’au ${esc(isoDayLabel(i.expiresAt))}.</p>`;
  } else {
    status = i.isPro ? '<p class="note"><b>Pro actif.</b></p>' : '<p class="note">Aucun abonnement Pro actif.</p>';
  }
  const cta = i?.authenticated ? `${subscribe}${cryptoButtonHtml(sel)}` : telegramProCtaHtml();
  const extras = i?.authenticated ? `${promoBlockHtml()}${affiliateBlockHtml()}` : '';
  const plansBlock = i?.authenticated ? `<div class="pro-plans" role="group" aria-label="Choisir la formule">${planButtons}</div>` : '';
  return `<section class="sx"><h2>Truevalue Pro</h2>${status}${proBenefitsHtml()}${plansBlock}<div class="pro-lock-cta">${cta}</div>${proAnnualNoteHtml()}${extras}</section>`;
}
const PRO_PLAN_LABELS = { weekly: 'Hebdomadaire', monthly: 'Mensuel', annual: 'Annuel' };

// Écran de verrouillage de l'app entière (paiements actifs, non-abonné) :
// même principe que l'aperçu validé — 3 formules Stars, crypto annoncé
// mais désactivé tant qu'aucun moyen de paiement crypto n'est arrêté.
export function proLockScreenHtml() {
  const i = proInfo();
  const plans = proPlans();
  const sel = selectedProPlan();
  const planButtons = plans.map((p) => `<button type="button" class="btn pro-plan-btn" data-action="pro-plan" data-value="${esc(p.id)}" aria-pressed="${p.id === sel.id}"><b>${esc(PRO_PLAN_LABELS[p.id] || p.id)} · ${fmtInt(p.priceStars)} Stars</b><small>${p.days} jours</small></button>`).join('');
  const subscribe = `<button type="button" class="btn btn-primary" data-action="pro-subscribe" ${state.proBusy ? 'disabled aria-busy="true"' : ''}>${state.proBusy ? 'Ouverture du paiement…' : `Passer Pro — ${fmtInt(sel.priceStars)} Stars / ${sel.days} jours`}</button>`;
  return `<span class="kick">Truevalue Pro</span>
  ${pageHead('Accès réservé aux abonnés', 'L’Observatoire complet est réservé aux abonnés Pro. Aucun gain garanti : outil d’analyse statistique, 18+.')}
  <section class="pro-lock-screen">
    <div class="pro-plans" role="group" aria-label="Choisir la formule">${planButtons}</div>
    <div class="pro-lock-cta">${subscribe}${cryptoButtonHtml(sel)}</div>
    ${promoBlockHtml()}
    ${i?.authenticated ? '' : '<p class="note">Ouvrez Truevalue depuis Telegram pour souscrire : la session Telegram est requise pour le paiement Stars ou crypto.</p>'}
    <h2>Ce que l’abonnement débloque</h2>
    ${proBenefitsHtml()}
    ${proAnnualNoteHtml()}
    <p class="note"><b>18+</b> · Outil d’analyse statistique uniquement · <b>Aucun gain garanti</b>.</p>
  </section>`;
}
function topScopes(data) {
  // Tri par borne basse d'IC95 (fiabilité), pas par taux brut : les extrêmes
  // à petit échantillon ne remontent plus en tête malgré un taux spectaculaire.
  const rel = (taux, n, ic95) => (Array.isArray(ic95) && Number.isFinite(ic95[0]) ? ic95[0] : wilsonLow(taux, n) ?? -1);
  const sortCfg = (a, b) => (rel(b.taux, b.joues, b.ic95) - rel(a.taux, a.joues, a.ic95)) || (b.taux - a.taux) || (b.joues - a.joues);
  const allCfgs = [...(data.configurations || [])].filter((c) => c.taux != null && c.joues >= 20).sort(sortCfg);
  const bigCfgs = allCfgs.filter((c) => c.joues >= 100);
  const cfgs = (bigCfgs.length ? bigCfgs : allCfgs).slice(0, 3);
  const allLgs = [...(data.leagues || [])].filter((l) => l.stats?.evaluable >= 20 && l.stats.taux != null)
    .sort((a, b) => (rel(b.stats.taux, b.stats.evaluable, b.stats.ic95) - rel(a.stats.taux, a.stats.evaluable, a.stats.ic95)) || (b.stats.taux - a.stats.taux) || (b.stats.evaluable - a.stats.evaluable));
  const bigLgs = allLgs.filter((l) => l.stats.evaluable >= 100);
  const lgs = (bigLgs.length ? bigLgs : allLgs).slice(0, 3);
  const allMks = [...(data.markets || [])].filter((m) => m.taux != null && m.n >= 20)
    .sort((a, b) => (rel(b.taux, b.n, b.ic95) - rel(a.taux, a.n, a.ic95)) || (b.taux - a.taux) || (b.n - a.n));
  const bigMks = allMks.filter((m) => m.n >= 100);
  const mks = (bigMks.length ? bigMks : allMks).slice(0, 2);
  return { cfgs, mks, lgs };
}
function bestResultsHtml(data) {
  // Trois cartes de même poids : marché, ligue, configuration. Chaque
  // carte montre un exemple avec son échantillon, sans couronner une
  // dimension plutôt qu'une autre.
  const { cfgs, mks, lgs } = topScopes(data);
  const cards = [];
  if (mks[0]) {
    const m = mks[0];
    cards.push(`<a class="best-card" href="${marketHref(m.key)}"><span class="best-k">Marché</span><b class="${tauxClass(m.taux, m.n)}">${fmtPct(m.taux)}</b><span>${esc(m.label)} · ${plur(m.n,'match évaluable','matchs évaluables')}${icText(m.ic95) ? ` · ${icText(m.ic95)}` : ''}</span><span class="best-go">Voir la fiche →</span></a>`);
  }
  if (lgs[0]) {
    const l = lgs[0];
    const tier = sampleTier(l.stats.evaluable);
    const lab = tier && l.stats.evaluable < 100 ? ` · ${tier.label}` : '';
    cards.push(`<a class="best-card" href="${leagueHref(l.name)}"><span class="best-k">Ligue</span><b class="${tauxClass(l.stats.taux, l.stats.evaluable)}">${fmtPct(l.stats.taux)}</b><span>${esc(l.name)} · ${plur(l.stats.evaluable,'joué','joués')}${icText(l.stats.ic95) ? ` · ${icText(l.stats.ic95)}` : ''}${lab} · ${l.upcoming} à venir</span><span class="best-go">Voir la fiche →</span></a>`);
  }
  if (cfgs[0]) {
    const c = cfgs[0];
    const tier = sampleTier(c.joues);
    const lab = tier && c.joues < 100 ? ` · ${tier.label}` : '';
    cards.push(`<a class="best-card" href="${configHref(c.code)}"><span class="best-k">Configuration</span><b class="${tauxClass(c.taux, c.joues)}">${fmtPct(c.taux)}</b><span>${esc(c.code)} · ${plur(c.joues,'joué','joués')}${icText(c.ic95) ? ` · ${icText(c.ic95)}` : ''}${lab}</span><span class="best-go">Voir la fiche →</span></a>`);
  }
  if (!cards.length) return '';
  return `<div class="sec-head"><h2>Meilleurs résultats</h2><span>Un exemple par dimension — marché, ligue, configuration. Échantillons ≥100 joués d’abord, sinon ≥20 — touchez une carte pour la fiche complète</span></div><div class="best-grid">${cards.join('')}</div>`;
}
function upcomingForTop(data) {
  const { cfgs, mks, lgs } = topScopes(data);
  const cfgSet = new Set(cfgs.map((c)=>c.code)); const lgSet = new Set(lgs.map((l)=>l.name));
  const mkKeys = mks.map((m)=>m.key);
  const hasMk = (m) => !mkKeys.length || !m.signature || mkKeys.some((k)=> data.configurations.find((c)=>c.code===m.signature)?.marches?.[k]);
  const list = [...(data.upcomingMatches || [])].filter((m)=> cfgSet.has(m.signature) || lgSet.has(m.league)).sort((a,b)=>a.at-b.at);
  const filtered = list.length ? list : [...(data.upcomingMatches || [])].filter(hasMk).sort((a,b)=>a.at-b.at);
  return filtered.slice(0,6);
}
function upcomingHtml(data, heading = 'Prochains matchs des meilleurs résultats') {
  if (isDelayedAccess()) {
    const hidden = Number(data.overview?.retard?.observations_masquees) || 0;
    return `<div class="sec-head"><h2>${esc(heading)}</h2><span>Réservé aux abonnés Pro</span></div>
    <div class="pro-lock"><div><h2 class="pro-title">Matchs récents et à venir réservés aux abonnés Pro</h2>
    <p>${hidden > 0 ? `${fmtInt(hidden)} observations plus récentes sont masquées. ` : ''}Les visiteurs voient les matchs terminés depuis au moins 48 h. Les données en temps réel, les prochains matchs, les suivis et les alertes Telegram sont réservés aux abonnés Pro.</p></div>${proCtaHtml()}</div>`;
  }
  const list = upcomingForTop(data);
  if (!list.length) return `<div class="sec-head"><h2>${esc(heading)}</h2><span>Aucun match à venir sur ces périmètres pour le moment</span></div>`;
  const locked = !isProUser();
  const shown = locked ? list.slice(0,2) : list;
  const rows = shown.map((m)=> locked
    ? `<div class="mrow teaser" aria-hidden="true"><span class="mrow-main"><b>${esc(m.home)} – ${esc(m.away)}</b><span class="muted">${esc(m.league)} · ${esc(m.signature||'')}</span></span><span class="badge">Pro</span></div>`
    : matchRow(m)).join('');
  const more = locked && list.length>2 ? `<p class="note">+ ${list.length-2} autres matchs des meilleures configurations, marchés et ligues sont réservés aux abonnés Pro.</p>` : '';
  return `<div class="sec-head"><h2>${esc(heading)}</h2><span>${locked ? 'Aperçu — abonnez-vous pour la liste complète' : 'Cliquez pour le détail du match'}</span></div>
  <div class="locked-wrap">${rows}${locked ? '<div class="lock-veil" aria-hidden="true">🔒</div>' : ''}</div>${more}
  ${locked ? proBlockHtml('La liste complète des prochains matchs des meilleurs résultats, sans flou ni limite.') : ''}`;
}

export function renderHome(data) {
  const ov = data.overview || {};
  const fresh = dataFreshness(data);
  const alertsBlocked = state.follows.length > 0 && state.alertsInfo && (!state.alertsInfo.actif || state.alertsInfo.chat_id_connu === false);
  const alertsHint = alertsBlocked
    ? `<p class="note">Vos alertes sont désactivées — <a href="#/alertes">activez-les dans Alertes</a> pour recevoir les nouveautés de vos suivis.</p>`
    : state.follows.length > 0 && !state.alertsInfo
      ? `<p class="note">Suivi créé : pour être notifié, ouvrez Truevalue dans Telegram, envoyez <code>/alertes</code> au bot, puis activez les alertes dans <a href="#/alertes">Alertes</a>.</p>`
      : '';
  const issueLabels = {
    configurations: 'les configurations', performance: 'les performances',
    matches: 'les matchs', overview: 'le statut des données', patterns: 'les motifs',
  };
  const issuesHtml = data.loadIssues?.length
    ? `<p class="alert alert-warn" role="alert">Chargement incomplet : ${data.loadIssues.map((k) => issueLabels[k] || k).join(', ')} n’a pas pu être chargé. Les autres données restent affichées.</p>`
    : '';
  const usage = state.proInfo?.usage;
  const proofHtml = usage && (Number(usage.telegram_opens) >= 20 || Number(usage.alerts_sent) >= 10)
    ? `<p class="note home-proof">${esc(t('{opens} ouvertures depuis Telegram · {alerts} alertes envoyées', { opens: fmtInt(usage.telegram_opens || 0), alerts: fmtInt(usage.alerts_sent || 0) }))}</p>`
    : '';
  // Un chiffre par dimension, à poids égal : cotes, marchés, ligues,
  // configurations. Le seuil ≥100 devient une précision, pas le chiffre
  // principal.
  const solidConfigs = data.configurations.filter((c) => c.taux != null && c.joues >= 100).length;
  const marketsCount = (data.markets || []).filter((m) => (m.n || 0) > 0).length;
  const leaguesCount = (data.leagues || []).filter((l) => (l.stats?.evaluable || 0) > 0).length;
  const configsCount = (data.configurations || []).filter((c) => c.taux != null).length;
  const kpiStripHtml = `<div class="kpi-strip">
    <section><span class="kpi-label">Cotes suivies</span><span class="kpi-value">${fmtInt(ov.observations)}</span><span class="muted">matchs avec cotes</span></section>
    <section><span class="kpi-label">Marchés</span><span class="kpi-value">${fmtInt(marketsCount)}</span><span class="muted">sur 8 marchés observés</span></section>
    <section><span class="kpi-label">Ligues</span><span class="kpi-value">${fmtInt(leaguesCount)}</span><span class="muted">avec matchs joués</span></section>
    <section><span class="kpi-label">Configurations</span><span class="kpi-value">${fmtInt(configsCount)}</span><span class="muted">${fmtInt(solidConfigs)} avec ≥100 joués</span></section>
  </div>`;
  const delayed = isDelayedAccess();
  const hiddenObs = Number(data.overview?.retard?.observations_masquees) || 0;
  return `  <span class="kick">Accueil · Résultats vérifiés</span>
  ${pageHead('Ce qui a vraiment tenu', 'Résultats réels et vérifiés, avec le nombre de matchs derrière chaque chiffre. Outil d’analyse statistique, 18+, aucun gain garanti.', null, true)}
  ${delayed
    ? `<p class="note"><b>Données retardées de 48 h</b> · dernière observation visible ${esc(fresh.visibleLatest)}${hiddenObs > 0 ? ` · ${fmtInt(hiddenObs)} observations plus récentes réservées aux abonnés Pro` : ''}</p>`
    : fresh.incident ? `<p class="alert alert-warn"><b>${esc(fresh.label)}.</b>${fresh.latest !== '—' ? ` Dernière collecte ${esc(fresh.latest)}.` : ''} Certains chiffres ci-dessous peuvent être incomplets : si le doute persiste, réessayez ou revenez plus tard.</p>` : `<p class="note">Données à jour · dernière collecte ${esc(fresh.latest)}</p>`}
  ${periodNote(data)}
  ${issuesHtml}
  ${alertsHint}
  ${kpiStripHtml}
  ${bestResultsHtml(data)}
  <div class="thread">
  ${upcomingHtml(data)}
  ${renderMotifsSection(data)}
  </div>
  <section class="home-hero home-hero-compact">
    <p class="home-promise">Suivez les configurations, marchés et ligues qui tiennent dans la durée — puis recevez leurs prochains matchs en alertes Telegram.</p>
    <div class="home-hero-cta"><a class="btn btn-primary" href="#/explorer">Voir les résultats vérifiés →</a></div>
    ${proofHtml}
  </section>
  <p class="foot">${FOOT}</p>`;
}

/* ---------- Configurations ---------- */

const chip = (action, value, label, current, extra = '') =>
  `<button type="button" class="chip ${current === value ? 'on' : ''}" data-action="${action}" data-value="${esc(value)}" ${extra} aria-pressed="${current === value}">${esc(label)}</button>`;

function statTiles(items, gridClass = 'kpis-3') {
  return `<div class="kpis ${gridClass}">${items.map(([label, value, cls]) => `<div class="kpi"><span class="kpi-label">${esc(label)}</span><b class="${cls || ''}">${value}</b></div>`).join('')}</div>`;
}

// Période des matchs joués couverts par les statistiques.
function periodNote(data) {
  const p = data?.overview?.periode_jouee || data?.overview?.periode;
  if (!p?.min || !p?.max) return '';
  return `<p class="note period-note">Période des matchs joués : du ${esc(isoDateLabel(p.min))} au ${esc(isoDateLabel(p.max))}.</p>`;
}

function trendNoteHtml({ recent, tauxGlobal, unit = 'matchs', fullPeriod = false } = {}) {
  if (!recent?.fin) return '';
  if (!recent.n) {
    return `<p class="note"><b>Tendance récente (30 j)</b> : aucun ${unit} sur la fenêtre (depuis le ${esc(isoDateLabel(recent.depuis || '—'))}).</p>`;
  }
  if (fullPeriod) return '';
  const delta = recent.taux != null && tauxGlobal != null ? Math.round((recent.taux - tauxGlobal) * 10) / 10 : null;
  const arrow = delta == null ? '' : delta >= 2 ? 'en progrès' : delta <= -2 ? 'en retrait' : 'stable';
  return `<p class="note"><b>Tendance récente (30 j)</b> : taux ${fmtPct(recent.taux)} sur ${recent.n} ${unit} (depuis le ${esc(isoDateLabel(recent.depuis))}) contre ${fmtPct(tauxGlobal)} sur toute la période${arrow ? ` — ${arrow}` : ''}.</p>`;
}
// La fenêtre « récente » couvre tout l’historique quand le jeu de données
// est plus jeune qu’elle (ou quand elle contient déjà tout l’échantillon) :
// ne pas la présenter comme une tendance.
const recentCount = (recent) => {
  if (!recent) return null;
  if (isNumSafe(recent.evaluable)) return +recent.evaluable;
  if (isNumSafe(recent.n)) return +recent.n;
  return null;
};
const recentCoversAll = (recent, total) => {
  const n = recentCount(recent);
  return n != null && isNumSafe(total) && n >= +total;
};
const recentIsFullPeriod = (data, recent, total = null) => {
  if (recentCoversAll(recent, total)) return true;
  const datasetMin = data?.overview?.periode_jouee?.min || data?.overview?.periode?.min;
  return Boolean(recent?.depuis && datasetMin && recent.depuis <= datasetMin);
};

function intensitesHtml(c) {
  const labels = { equilibre: 'Équilibre', faible: 'Faible', moderee: 'Modérée', forte: 'Forte', extreme: 'Extrême' };
  const entries = Object.entries(c.intensites || {});
  if (!entries.length) return '';
  return `<p class="note"><b>Par intensité du favori Résultat (1X2)</b> : ${entries.map(([k, v]) => `${labels[k] || k} ${plur(v.n, 'joué', 'joués')} · taux ${fmtPct(v.taux)}`).join(' · ')}</p>`;
}

export function renderConfigurationDetail(data, code) {
  // Une marge (code avec `*`) a sa page dédiée /marge/... : l'ancienne
  // route configuration y est aussi aiguillée (voir parseRoute), et cet
  // aiguillage reste valable pour tout appel direct.
  if (String(code || '').includes('*')) return renderMarginalDetail(data, code);
  const c = data.configurations.find((x) => x.code === code);
  if (!c) return notFoundHtml('Cette configuration');
  const tab = state.detailTab || 'marches';
  let body = '';
  if (tab === 'ligues') body = configLeaguesHtml(data, c);
  else if (tab === 'matchs') body = configMatchesHtml(data, c);
  else if (tab === 'mouvements') body = configMovementsHtml(data, c);
  else body = configMarketsHtml(c);

  // Échelle unique d'échantillon (cf. GLOSSARY.md), via sampleBadge.
  const sampleWarn = sampleBadge(c.joues);
  const recentFull = recentIsFullPeriod(data, c.recent, c.joues);
  return `${backLink('#/')}
  <div class="detail-head">
    <div>
      <p class="eyebrow">Configuration</p>
      <h1 tabindex="-1" class="cfg-title">${signatureBlocksHtml(c.code)}</h1>
      <p class="page-sub">${esc(c.label)}</p>
      <p>${sampleWarn}
      ${c.complete ? '<span class="badge">Signature complète</span>' : '<span class="badge muted">Signature partielle</span>'}</p>
      ${signatureLegendHtml()}
    </div>
    ${followHeadButtons({ cfg: c.code })}
  </div>
  ${statTiles([
    ['Taux de confirmation (1X2)', `${fmtPct(c.taux)}${withIc(c.ic95)}`, tauxClass(c.taux, c.joues)],
    ['Matchs joués évaluables', fmtInt(c.joues)],
    bestTile({ pooled: true, roiPct: roiFrom(c.roi_indicatif), staked: c.roi_indicatif?.staked }),
    brierTile(c.marches?.['1x2'], 'Brier multiclasse (1X2)', 'Brier favori (1X2)'),
  ], 'kpis-4')}
  ${serieSparkHtml(c.serie, 'Taux 1X2 par semaine')}
  ${proofLineHtml(c.joues)}
  ${periodNote(data)}
  ${recentPanelHtml(c, recentFull)}
  <details class="comptages">
    <summary>Détail des comptages</summary>
    ${statTiles([
      ['Confirmations du favori', fmtInt(c.favori_confirmations ?? c.ownStatsHits ?? '—')],
      ['Résultats vérifiés', fmtInt(c.resultats_verifies ?? '—')],
    ])}
    <p class="note">Couverture (probabilités présentes) : ${c.six_marches ?? 0}/${c.n} matchs avec les 8 marchés · ${Object.entries(c.couverture_marches || {}).map(([k, v]) => `${marketLabel(k)} : ${v}`).join(' · ') || '—'}</p>
    ${intensitesHtml(c)}
  </details>
  ${detailSelectorHtml([['marches', 'Marchés'], ['ligues', 'Ligues'], ['matchs', 'Matchs'], ['mouvements', 'Mouvements']], tab, 'Détail de la configuration')}
  ${body}
  <p class="note">ROI simulé : mise fixe de 1 unité sur des résultats passés. Indicateur passé, pas une promesse de gain futur. ROI affiché = poolé sur tous les marchés du périmètre ; sous 50 paris cotés, le ROI reste indicatif et non concluant.</p>
  <p class="foot">${FOOT}</p>`;
}

/* ---------- Fiche dédiée : configuration marginale (marge) ----------
 * Route propre /marge/<code>. Une marge n'est pas une signature partielle :
 * ses `*` sont des blocs volontairement libres (regroupement), ce que la
 * fiche générique ne disait jamais. Même socle de chiffres, contexte dédié.
 */
export function renderMarginalDetail(data, code) {
  const blocks = marginalBlocks(code);
  const group = blocks.known === 3 ? 'cfg3' : blocks.known === 2 ? 'cfg2' : blocks.known === 1 ? 'cfg1' : 'cfg';
  const back = `#/explorer?group=${group}`;
  if (data && !data.margesLoaded) {
    const body = state.margesError
      ? `<p>Cette configuration marginale n’a pas pu être chargée.</p><p><button type="button" class="btn btn-primary" data-action="marges-retry">Réessayer</button></p>`
      : `<p>Chargement de la configuration marginale…</p>`;
    return `${backLink(back)}
  <section class="section" role="status" aria-live="polite">${body}</section>
  <p class="foot">${FOOT}</p>`;
  }
  const c = marginalByCode(data, code);
  if (!c) return notFoundHtml('Cette configuration marginale');
  const tab = state.detailTab || 'marches';
  let body = '';
  if (tab === 'ligues') body = configLeaguesHtml(data, c);
  else if (tab === 'matchs') body = configMatchesHtml(data, c);
  else if (tab === 'mouvements') body = configMovementsHtml(data, c);
  else body = configMarketsHtml(c);
  const recentFull = recentIsFullPeriod(data, c.recent, c.joues);
  return `${backLink(back)}
  <div class="detail-head">
    <div>
      <p class="eyebrow">Configuration marginale</p>
      <h1 tabindex="-1" class="cfg-title">${signatureBlocksHtml(c.code)}</h1>
      <p class="page-sub">${esc(c.label)}</p>
      <p>${sampleBadge(c.joues)}
      <span class="badge muted">${plur(blocks.known, 'bloc connu', 'blocs connus')} · ${plur(blocks.libres, 'bloc libre', 'blocs libres')}</span></p>
      <p class="note">Marge : seuls les blocs connus comptent ; un « * » inclut les matchs quel que soit ce bloc. Plus large qu’une configuration complète, mais moins précis. ${glossaryLink('Comprendre les marges', 'marge')}</p>
    </div>
    ${followHeadButtons({ cfg: c.code })}
  </div>
  ${statTiles([
    ['Taux de confirmation (1X2)', `${fmtPct(c.taux)}${withIc(c.ic95)}`, tauxClass(c.taux, c.joues)],
    ['Matchs joués évaluables', fmtInt(c.joues)],
    bestTile({ pooled: true, roiPct: roiFrom(c.roi_indicatif), staked: c.roi_indicatif?.staked }),
    brierTile(c.marches?.['1x2'], 'Brier multiclasse (1X2)', 'Brier favori (1X2)'),
  ], 'kpis-4')}
  ${serieSparkHtml(c.serie, 'Taux 1X2 par semaine')}
  ${proofLineHtml(c.joues)}
  ${periodNote(data)}
  ${recentPanelHtml(c, recentFull)}
  <details class="comptages">
    <summary>Détail des comptages</summary>
    ${statTiles([
      ['Confirmations du favori', fmtInt(c.favori_confirmations ?? c.ownStatsHits ?? '—')],
      ['Résultats vérifiés', fmtInt(c.resultats_verifies ?? '—')],
    ])}
    <p class="note">Couverture (probabilités présentes) : ${c.six_marches ?? 0}/${c.n} matchs avec les 8 marchés · ${Object.entries(c.couverture_marches || {}).map(([k, v]) => `${marketLabel(k)} : ${v}`).join(' · ') || '—'}</p>
    ${intensitesHtml(c)}
  </details>
  ${detailSelectorHtml([['marches', 'Marchés'], ['ligues', 'Ligues'], ['matchs', 'Matchs'], ['mouvements', 'Mouvements']], tab, 'Détail de la configuration marginale')}
  ${body}
  <p class="note">ROI simulé : mise fixe de 1 unité sur des résultats passés. Indicateur passé, pas une promesse de gain futur. ROI affiché = poolé sur tous les marchés du périmètre ; sous 50 paris cotés, le ROI reste indicatif et non concluant.</p>
  <p class="foot">${FOOT}</p>`;
}

/* ---------- Fiche dédiée : croisement de deux dimensions ----------
 * Route propre /config-ligue|config-marche|marche-ligue|zone-marche/<a>/<b>.
 * Les chiffres sont ceux de la ligne Explorer cliquée (crossRow), jamais
 * ceux de l'entité principale seule : le périmètre des deux dimensions
 * reste visible dans le titre, les tuiles et les matchs paginés du périmètre.
 */
function crossRelatedRows(data, type, a, b) {
  const linkRow = (href, label, sub, taux, roiBest) => `<a class="grow-row" href="${href}">
    <span class="grow"><b>${esc(label)}</b><span class="muted">${esc(sub)}</span></span>
    <span class="mrow-metric"><b class="${tauxClass(taux)}">${fmtPct(taux)}</b>${bestRoiHtml(roiBest)}</span>
  </a>`;
  const rowBest = (r) => (r.roi != null ? { pooled: true, roiPct: r.roi, staked: r.roiStaked } : null);
  const section = (title, rows) => (rows.length
    ? `<section class="section"><div class="sec-head"><h2>${esc(title)}</h2></div><div class="card-list">${rows.join('')}</div></section>`
    : '');
  const byVolume = (x, y) => y.n - x.n;
  if (type === 'config-ligue') {
    const c = data.configurations.find((x) => x.code === a);
    const mkRows = Object.entries(c?.par_ligue_marche?.[b] || {}).slice(0, 6).map(([mk, m]) => linkRow(
      marketHref(mk), goalMarketLabel(mk, m.favorite || null),
      `${plur(m.n, 'match évaluable', 'matchs évaluables')} dans cette ligue`,
      m.taux, m.roi_indicatif ? { pooled: true, roiPct: roiFrom(m.roi_indicatif) } : null,
    ));
    const otherLg = buildExplorerRows(data, 'cfg-lg')
      .filter((r) => r.cfg === a && r.lg !== b).sort(byVolume).slice(0, 5)
      .map((r) => linkRow(configLigueHref(a, r.lg), r.lg, plur(r.n, 'match joué évaluable', 'matchs joués évaluables'), r.taux, rowBest(r)));
    return section('Marchés dans cette ligue', mkRows) + section('Autres ligues de cette configuration', otherLg);
  }
  if (type === 'config-marche') {
    const c = data.configurations.find((x) => x.code === a);
    const lgRows = Object.entries(c?.par_ligue_marche || {})
      .map(([lg, byMk]) => ({ lg, m: byMk?.[b] })).filter((x) => x.m)
      .sort((x, y) => y.m.n - x.m.n).slice(0, 5)
      .map(({ lg, m }) => linkRow(
        configLigueHref(a, lg), lg,
        `${goalMarketLabel(b, m.favorite || null)} dans cette ligue · ${plur(m.n, 'match évaluable', 'matchs évaluables')}`,
        m.taux, m.roi_indicatif ? { pooled: true, roiPct: roiFrom(m.roi_indicatif) } : null,
      ));
    const otherMk = buildExplorerRows(data, 'cfg-mk')
      .filter((r) => r.cfg === a && r.mk !== b).sort(byVolume).slice(0, 5)
      .map((r) => linkRow(configMarcheHref(a, r.mk), goalMarketLabel(r.mk, r.favorite || null), plur(r.n, 'match évaluable', 'matchs évaluables'), r.taux, rowBest(r)));
    return section('Par ligue, pour ce marché', lgRows) + section('Autres marchés de cette configuration', otherMk);
  }
  if (type === 'marche-ligue') {
    const cfgRows = data.configurations
      .map((c) => ({ c, m: c.par_ligue_marche?.[b]?.[a] })).filter((x) => x.m)
      .sort((x, y) => y.m.n - x.m.n).slice(0, 5)
      .map(({ c, m }) => linkRow(
        configMarcheHref(c.code, a), c.label,
        `${plur(m.n, 'match évaluable', 'matchs évaluables')} dans ce marché × ligue`,
        m.taux, m.roi_indicatif ? { pooled: true, roiPct: roiFrom(m.roi_indicatif) } : null,
      ));
    const otherLg = buildExplorerRows(data, 'mk-lg')
      .filter((r) => r.mk === a && r.lg !== b).sort(byVolume).slice(0, 5)
      .map((r) => linkRow(marcheLigueHref(a, r.lg), r.lg, plur(r.n, 'match évaluable', 'matchs évaluables'), r.taux, rowBest(r)));
    return section('Configurations dans ce marché × ligue', cfgRows) + section('Autres ligues pour ce marché', otherLg);
  }
  const lgRows = (data.cells || [])
    .filter((cell) => zoneOfLeagueName(cell.league) === a && cell.market === b)
    .sort((x, y) => y.n - x.n).slice(0, 5)
    .map((cell) => linkRow(
      marcheLigueHref(b, cell.league), cell.league,
      `${plur(cell.n, 'match évaluable', 'matchs évaluables')} pour ${goalMarketLabel(b, cell.favorite || null)}`,
      cell.taux, cell.roi_indicatif ? { pooled: true, roiPct: roiFrom(cell.roi_indicatif) } : null,
    ));
  const otherMk = buildExplorerRows(data, 'zone-mk')
    .filter((r) => r.zone === a && r.mk !== b).sort(byVolume).slice(0, 5)
    .map((r) => linkRow(zoneMarcheHref(a, r.mk), marketLabel(r.mk), plur(r.n, 'évaluation', 'évaluations'), r.taux, rowBest(r)));
  return section('Ligues de la zone pour ce marché', lgRows) + section('Autres marchés de cette zone', otherMk);
}

export function renderCrossDetail(data, type, a, b) {
  const groups = { 'config-ligue': 'cfg-lg', 'config-marche': 'cfg-mk', 'marche-ligue': 'mk-lg', 'zone-marche': 'zone-mk' };
  const eyebrow = { 'config-ligue': 'Config. × Ligue', 'config-marche': 'Config. × Marché', 'marche-ligue': 'Marché × Ligue', 'zone-marche': 'Zone × Marché' }[type] || 'Croisement';
  const back = `#/explorer?group=${groups[type] || 'cfg'}`;
  const row = crossRow(data, type, a, b);
  if (!row) return notFoundHtml('Ce croisement');
  const cfgOf = (code) => data.configurations.find((x) => x.code === code);
  let title = row.label;
  let parents = [];
  let scope = {};
  let mkKey = null;
  let tauxLabel = 'Taux de confirmation (1X2)';
  const rowMkLabel = (key) => goalMarketLabel(key, row.favorite || null);
  if (type === 'config-ligue') {
    title = `${cfgOf(a)?.label || signatureLabel(a)} · ${b}`;
    parents = [[configHref(a), 'Configuration'], [leagueHref(b), 'Ligue']];
    scope = { cfg: a, lg: b };
  } else if (type === 'config-marche') {
    title = `${cfgOf(a)?.label || signatureLabel(a)} · ${rowMkLabel(b)}`;
    parents = [[configHref(a), 'Configuration'], [marketHref(b), 'Marché']];
    scope = { cfg: a, mk: b };
    mkKey = b;
    tauxLabel = `Taux du marché ${rowMkLabel(b)}`;
  } else if (type === 'marche-ligue') {
    title = `${rowMkLabel(a)} · ${b}`;
    parents = [[marketHref(a), 'Marché'], [leagueHref(b), 'Ligue']];
    if (zoneOfLeague(b) !== b) parents.push([zoneHref(zoneOfLeague(b)), 'Zone']);
    scope = { mk: a, lg: b };
    mkKey = a;
    tauxLabel = `Taux du marché ${rowMkLabel(a)}`;
  } else {
    title = `${a} · ${rowMkLabel(b)}`;
    parents = [[zoneHref(a), 'Zone'], [marketHref(b), 'Marché']];
    scope = { zone: a, mk: b };
    mkKey = b;
    tauxLabel = `Taux du marché ${rowMkLabel(b)}`;
  }
  const roiBest = row.roi != null ? { pooled: true, roiPct: row.roi, staked: row.roiStaked } : null;
  const [roiTileLabel, roiTileValue, roiTileCls] = bestTile(roiBest);
  const isZone = type === 'zone-marche';
  const sample = isZone
    ? (row.n < 20 ? '<span class="badge warn">Petit échantillon</span>' : row.n < 100 ? '<span class="badge">Tendance à confirmer</span>' : '<span class="badge good">Échantillon exploitable</span>')
    : sampleBadge(row.n);
  const page = state.detailPage?.key === crossPageKey(type, a, b) ? state.detailPage : null;
  return `${backLink(back)}
  <div class="detail-head">
    <div>
      <p class="eyebrow">${esc(eyebrow)}</p>
      <h1 tabindex="-1">${esc(title)}</h1>
      <p class="page-sub">${esc(row.detail || '')}</p>
      <p>${sample}</p>
      <p class="note">Périmètre parents : ${parents.map(([href, label]) => `<a href="${href}">${esc(label)} →</a>`).join(' · ')}</p>
    </div>
    ${followHeadButtons(scope)}
  </div>
  ${statTiles([
    [tauxLabel, `${fmtPct(row.taux)}${withIc(row.ic95)}`, tauxClass(row.taux, row.n)],
    [isZone ? 'Évaluations (tous marchés)' : 'Matchs joués évaluables', fmtInt(row.n)],
    [roiTileLabel, roiTileValue, roiTileCls],
    brierTile(row, 'Brier multiclasse', 'Brier favori'),
  ], 'kpis-4')}
  ${periodNote(data)}
  ${roiBest ? '' : '<p class="note">ROI indisponible : aucun pari coté dans ce périmètre, le ROI n’est pas calculable.</p>'}
  ${isZone ? '' : proofLineHtml(row.n)}
  ${crossRelatedRows(data, type, a, b)}
  <section class="section">
    <div class="sec-head"><h2>Matchs du périmètre</h2><span>${page && !page.loading ? plur(page.total, 'match joué', 'matchs joués') : ''}</span></div>
    <p class="note">Matchs joués de ce croisement uniquement (${esc(eyebrow)}), paginés côté serveur.</p>
    ${detailMatchesSectionHtml(page, 'Aucun match joué dans ce périmètre pour le moment.', mkKey)}
  </section>
  <p class="foot">${FOOT}</p>`;
}

function recentPanelHtml(c, fullPeriod = false) {
  const r = c.recent;
  if (!r?.fin) return '';
  if (!r.evaluable) {
    return `<p class="note"><b>Tendance récente (30 j)</b> : aucun match joué évaluable depuis le ${esc(isoDateLabel(r.depuis))}.</p>`;
  }
  if (fullPeriod) return '';
  const delta = r.taux != null && c.taux != null ? Math.round((r.taux - c.taux) * 10) / 10 : null;
  const arrow = delta == null ? '' : delta >= 2 ? 'en progrès' : delta <= -2 ? 'en retrait' : 'stable';
  return `<p class="note"><b>Tendance récente (30 j)</b> : taux ${fmtPct(r.taux)} sur ${plur(r.evaluable, 'match joué', 'matchs joués')} (depuis le ${esc(isoDateLabel(r.depuis))}) contre ${fmtPct(c.taux)} sur toute la période${arrow ? ` — ${arrow}` : ''}. ${icText(r.ic95)}</p>`;
}

function configMarketsHtml(c) {
  const entries = Object.entries(c.marches || {});
  if (!entries.length) return '<p class="empty">Aucun marché évaluable pour cette configuration.</p>';
  return `<div class="card-list">${entries.map(([key, m]) => {
    const label = goalMarketLabel(key, m.favorite || null);
    return `<a class="grow-row" href="${marketHref(key)}">
      <span class="grow"><b>${esc(label)}</b><span class="muted">${plur(m.n, 'match évaluable', 'matchs évaluables')} · Favori le plus fréquent : ${esc(favoriteLabel(key, m.favorite) || 'Non disponible')}${icText(m.ic95) ? ` · ${icText(m.ic95)}` : ''}</span><span class="muted">Brier ${fmtBrier(brierOf(m))}${brierIsMulti(m) ? ' (multiclasse)' : ''}</span></span>
      <span class="mrow-metric"><b class="${tauxClass(m.taux, m.n)}">${fmtPct(m.taux)}</b>${roiHtml(roiFrom(m.roi_indicatif), m.roi_indicatif?.staked)}</span>
    </a>`;
  }).join('')}</div>`;
}

function configLeaguesHtml(data, c) {
  const rows = Object.entries(c.roi_par_ligue || {})
    .map(([name, r]) => {
      const own = c.own.filter((m) => m.league === name);
      const s = evaluableStats(own);
      return {
        name, bestRoi: { pooled: true, roiPct: roiFrom(r), staked: Number.isFinite(r.staked) ? r.staked : null }, n: r.n ?? own.length,
        taux: Number.isFinite(r.taux) ? r.taux : s.taux,
      };
    })
    .filter((x) => x.n > 0)
    .sort((a, b) => (b.taux ?? -1) - (a.taux ?? -1));
  if (!rows.length) return '<p class="empty">Aucune ligue pour cette configuration.</p>';
  return `<div class="card-list">${rows.map((x) => {
    const st = leagueStyle(x.name);
    return `<a class="grow-row" href="${leagueHref(x.name)}">
      <span class="dot-avatar" style="background:${st.color};color:${st.ink || '#fff'}">${esc(st.short)}</span>
      <span class="grow"><b>${esc(x.name)}</b><span class="muted">${plur(x.n, 'match dans la configuration', 'matchs dans la configuration')}</span></span>
      <span class="mrow-metric"><b class="${tauxClass(x.taux, x.n)}">${fmtPct(x.taux)}</b>${bestRoiHtml(x.bestRoi)}</span>
    </a>`;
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
  if (st?.error && !items.length) return detailErrorHtml('movements-retry');
  if (!items.length) return '<p class="empty">Aucun mouvement mesurable pour cette configuration : il faut au moins deux relevés de cotes sur un même match.</p>';
  return `<div class="card-list">${items.map((it) => `<a class="grow-row" href="${matchHref(it.fixtureId)}">
    <span class="grow"><b>${esc(it.home)} – ${esc(it.away)}</b><span class="muted">${esc(it.league)} · ${esc(isoDayLabel(it.date))} · ${esc(marketLabel(it.market))} · ${esc(favoriteLabel(it.market, it.side) || it.side)}</span></span>
    <span class="mrow-metric"><b>${fmtProbOdds(it.openPct)} → ${fmtProbOdds(it.closePct)}</b><span class="badge ${it.state?.includes('baisse') ? 'warn' : ''}">${MOVE_LABELS[it.state] || it.state || ''} (${it.deltaPp > 0 ? '+' : ''}${fmt1(it.deltaPp)} pt)</span></span>
  </a>`).join('')}</div>
  ${st.total > items.length ? `<p class="note">${st.total - items.length} autres mouvements plus faibles existent pour cette configuration.</p>` : ''}`;
}

function configMatchesHtml(data, c) {
  const when = state.detailWhen || 'past';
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
  const filtersNonDefault = when !== 'past' || league !== 'all';
  const emptyHtml = filtersNonDefault
    ? '<p class="empty">Aucun match pour ce filtre. <button type="button" class="btn" data-action="detail-reset">Réinitialiser les filtres</button></p>'
    : undefined;
  return `<div class="seg" role="group" aria-label="${esc(t('Statut des matchs'))}">
      <button type="button" aria-pressed="${when === 'up'}" class="${when === 'up' ? 'on' : ''}" data-action="detail-when" data-value="up">À venir · ${upCount}</button>
      <button type="button" aria-pressed="${when !== 'up'}" class="${when !== 'up' ? 'on' : ''}" data-action="detail-when" data-value="past">Joués · ${pastCount}</button>
    </div>
    <div class="select-row"><label for="detail-league-select">Ligue</label>
    <select id="detail-league-select" class="admin-input" data-action="detail-league-select" aria-label="${esc(t('Filtrer les matchs par ligue'))}">
      <option value="all" ${league === 'all' ? 'selected' : ''}>Toutes les ligues</option>
      ${leagues.map((name) => `<option value="${esc(name)}" ${name === league ? 'selected' : ''}>${esc(name)}</option>`).join('')}
    </select></div>
    ${page?.loading && !shown.length ? '<p class="empty">Chargement des matchs…</p>' : page?.error && !shown.length ? detailErrorHtml() : matchGroups(shown, emptyHtml)}
    ${page?.error && shown.length ? detailErrorHtml() : ''}
    ${page && !page.loading && !page.error && shown.length < total ? `<button type="button" class="btn btn-block" data-action="match-more">Afficher plus (${total - shown.length} autres)</button>` : ''}`;
}

/* ---------- Marchés ---------- */

export function marketRow(m) {
  return `<a class="grow-row" href="${marketHref(m.key)}">
    <span class="dot-avatar avatar-taux" style="background:${m.taux != null && m.taux >= 60 ? 'var(--good-bg)' : 'var(--chip-bg)'}">${esc(m.short[0] || 'M')}</span>
    <span class="grow"><b>${esc(m.label)}</b><span class="muted">${plur(m.n, 'match évaluable', 'matchs évaluables')} · Brier ${fmtBrier(brierOf(m))}${brierIsMulti(m) ? ' (multiclasse)' : ''}${icText(m.ic95) ? ` · ${icText(m.ic95)}` : ''}</span></span>
    <span class="mrow-metric"><b class="${tauxClass(m.taux, m.n)}">${fmtPct(m.taux)}</b>${roiHtml(m.roi, m.roiStaked)}</span>
  </a>`;
}

export function renderMarketDetail(data, key) {
  const m = data.markets.find((x) => x.key === key);
  if (!m) return notFoundHtml('Ce marché');
  const tab = state.detailTab === 'matchs' ? 'matchs' : state.detailTab === 'configurations' ? 'configurations' : 'apercu';
  const page = state.detailPage?.key === `market:${key}|all|all` ? state.detailPage : null;
  const ranked = data.configurations
    .map((c) => {
      const f = c.marches?.[key];
      if (!f) return null;
      const ic95 = Array.isArray(f.ic95) ? f.ic95 : null;
      return { code: c.code, label: c.label, n: f.n, taux: f.taux, brier: f.brier, ic95, roi: roiFrom(f.roi_indicatif), staked: f.roi_indicatif?.staked };
    })
    .filter(Boolean)
    // Classement par borne basse de confiance : un 98 % sur 43 matchs ne
    // passe plus devant un 92 % sur 300 matchs.
    .sort((a, b) => {
      const sa = a.ic95?.[0] ?? wilsonLow(a.taux, a.n) ?? -1;
      const sb = b.ic95?.[0] ?? wilsonLow(b.taux, b.n) ?? -1;
      return sb - sa || (b.n ?? 0) - (a.n ?? 0);
    });
  // Classement prioritaire aux échantillons solides (>=20, cf. glossaire) :
  // sans seuil, la tête serait du bruit a 2 matchs et 100 %.
  const pool = ranked.filter((x) => x.n >= 20);
  const shownRanked = pool.length ? pool : ranked;
  const maxMarketN = Math.max(0, ...(data.markets || []).map((x) => x.n || 0));
  const htNote = (key === 'half-time' || key === 'half-full-time') && m.n < maxMarketN
    ? `<p class="note">Scores de mi-temps manquants pour ${plur(maxMarketN - m.n, 'match', 'matchs')} : ce marché est évalué sur ${plur(m.n, 'match', 'matchs')} seulement.</p>`
    : '';
  const configsBody = `${!pool.length && ranked.length ? '<p class="note">Aucune configuration n’atteint 20 matchs évaluables sur ce marché : classement indicatif, à lire avec prudence.</p>' : ''}
  ${shownRanked.length ? `<div class="card-list">${shownRanked.map((x) => `<a class="grow-row" href="${configHref(x.code)}"><span class="grow"><b>${esc(x.label)}</b><span class="muted mono">${esc(x.code)}</span><span class="muted">${plur(x.n, 'match évaluable', 'matchs évaluables')}${x.ic95 ? ` · ${icText(x.ic95)}` : ''}${sampleBadgeRow(x.n) ? ` · ${sampleBadgeRow(x.n)}` : ''}</span></span><span class="mrow-metric"><b class="${tauxClass(x.taux, x.n)}">${fmtPct(x.taux)}</b>${roiHtml(x.roi, x.staked)}</span></a>`).join('')}</div>` : '<p class="empty">Aucune configuration pour ce marché.</p>'}`;
  const matchesBody = detailMatchesSectionHtml(page, 'Aucun match associé à ce marché pour le moment.', key);
  const configsBodySection = `<section class="section"><h2>Configurations classées sur ce marché</h2>${configsBody}</section>`;
  // Premier onglet : la dimension de la fiche (le marché), avant les
  // configurations et les matchs.
  const leagueCells = (data.cells || []).filter((c) => c.market === key && (c.n || 0) > 0)
    .sort((a, b) => (b.n || 0) - (a.n || 0));
  const cellRow = (c) => scopeRowHtml(
    leagueHref(c.league), c.league,
    `${plur(c.n, 'match évaluable', 'matchs évaluables')}${c.favorite ? ` · favori ${favoriteLabel(key, c.favorite)}` : ''}`,
    c.taux,
  );
  const overviewBody = `${marketOddsSectionHtml(key)}<section class="section"><h2>Ce marché par ligue</h2>
    ${leagueCells.length
      ? `<div class="card-list">${leagueCells.slice(0, 12).map(cellRow).join('')}</div>${leagueCells.length > 12 ? `<details class="small-sample"><summary>Voir les ${fmtInt(leagueCells.length - 12)} autres ligues</summary><div class="card-list">${leagueCells.slice(12).map(cellRow).join('')}</div></details>` : ''}`
      : '<p class="empty">Aucune donnée par ligue pour ce marché pour le moment.</p>'}
  </section>`;
  return `${backLink('#/explorer')}
  <div class="detail-head"><div><p class="eyebrow">Marché</p><h1 tabindex="-1">${esc(m.label || marketLabel(key))}</h1><p class="page-sub">${plur(m.n, 'match évaluable', 'matchs évaluables')} · Favori le plus fréquent : ${esc(favoriteLabel(m.key, m.favorite) || 'Non disponible')}</p></div>${followHeadButtons({ mk: m.key })}</div>
  ${htNote}
  ${statTiles([
    ['Taux du marché', `${fmtPct(m.taux)}${withIc(m.ic95)}`, tauxClass(m.taux, m.n)],
    brierTile(m, 'Brier multiclasse', 'Brier favori'),
    ['ROI du marché (tous matchs)', `${fmtRoi(m.roi)}${thinRoi(m.roiStaked) ? `<small class="kpi-sub">${ROI_THIN_NOTE}</small>` : ''}`, thinRoi(m.roiStaked) ? 'muted' : m.roi >= 0 ? 'good' : 'bad'],
  ])}
  ${serieSparkHtml(m.serie, 'Taux du marché par semaine')}
  ${periodNote(data)}
  ${trendNoteHtml({ recent: m.recent, tauxGlobal: m.taux, unit: 'matchs', fullPeriod: recentIsFullPeriod(data, m.recent, m.n) })}
  ${detailSelectorHtml([['apercu', 'Marché'], ['configurations', 'Configurations'], ['matchs', 'Matchs']], tab, 'Détail du marché')}
  ${tab === 'matchs' ? matchesBody : tab === 'configurations' ? configsBodySection : overviewBody}
  <p class="foot">${FOOT}</p>`;
}

/* ---------- Ligues ---------- */

// Liste des configurations d'une ligue/zone : seules celles à ≥20 joués
// sont classées. Sans échantillon qualifié, les petites observations sont
// repliées et non classées (jamais de #1 à 1–5 matchs en tête).
function scopeConfigsHtml(data, pool, all, { titleQualified, titleSmall, emptyLabel }) {
  const qualified = pool.length > 0;
  const row = (x, i, ranked) => `<a class="grow-row" href="${configHref(x.code)}">${ranked ? `<span class="rank">#${i + 1}</span>` : ''}<span class="grow"><b>${esc(x.label)}</b><span class="muted">${plur(x.evaluable, 'joué', 'joués')}${x.ic95 ? ` · ${icText(x.ic95)}` : ''}${sampleBadgeRow(x.evaluable) ? ` · ${sampleBadgeRow(x.evaluable)}` : ''}</span></span><span class="mrow-metric"><b class="${tauxClass(x.taux, x.evaluable)}">${fmtPct(x.taux)}</b>${bestRoiHtml(x.bestRoi)}</span></a>`;
  if (qualified) {
    return `<section class="section"><h2>${esc(titleQualified)}</h2><div class="card-list">${pool.slice(0, 5).map((x, i) => row(x, i, true)).join('')}</div></section>`;
  }
  const small = [...all].sort((a, b) => (b.evaluable ?? 0) - (a.evaluable ?? 0)).slice(0, 5);
  return `<section class="section"><h2>${esc(titleSmall)}</h2>
    <p class="note">Aucune configuration n’atteint 20 matchs joués évaluables ici : pas de classement fiable pour le moment.</p>
    ${small.length ? `<details class="small-sample"><summary>Voir les configurations observées (moins de 20 joués, non classées)</summary><div class="card-list">${small.map((x, i) => row(x, i, false)).join('')}</div></details>` : `<p class="empty">${esc(emptyLabel)}</p>`}
  </section>`;
}

export function renderZoneDetail(data, name) {
  const z = (data.zones || []).find((x) => x.name === name);
  if (!z) return notFoundHtml('Cette zone');
  const tab = state.detailTab === 'matchs' ? 'matchs' : state.detailTab === 'configurations' ? 'configurations' : 'apercu';
  const page = state.detailPage?.key === `zone:${name}|all|all` ? state.detailPage : null;
  const counts = page?.counts || null;
  // Mêmes chiffres que la note de tendance : source performance unique.
  const stats = { evaluable: counts ? counts.evaluable : null, taux: z.taux, brier: z.brier, brierMulticlasse: z.brierMulticlasse ?? null, ic95: z.ic95 };
  const pooledZone = pooledRoi((data.cells || []).filter((cell) => zoneOfLeague(cell.league) === name).map((cell) => cell.roi_indicatif));
  const bestAll = data.configurations
    .map((c) => {
      // ROI poolé de la configuration sur les ligues de la zone (pas le
      // maximum d'un seul marché choisi a posteriori).
      const pooledCfg = pooledRoi(Object.entries(c.roi_par_ligue || {})
        .filter(([lg]) => zoneOfLeague(lg) === name)
        .map(([, r]) => r));
      const bestRoi = pooledCfg ? { pooled: true, roiPct: pooledCfg.roiPct, staked: pooledCfg.staked } : null;
      let evaluable = 0;
      let hits = 0;
      for (const [lg, r] of Object.entries(c.roi_par_ligue || {})) {
        if (zoneOfLeague(lg) !== name) continue;
        if (Number.isFinite(r.evaluable)) { evaluable += r.evaluable; hits += r.hits || 0; }
      }
      if (!evaluable) {
        const local = evaluableStats((c.own || []).filter((m) => zoneOfLeague(m.league) === name));
        return local.evaluable ? { code: c.code, label: c.label, evaluable: local.evaluable, taux: local.taux, bestRoi } : null;
      }
      return { code: c.code, label: c.label, evaluable, taux: Math.round((hits / evaluable) * 1000) / 10, bestRoi };
    })
    .filter(Boolean)
    .sort((a, b) => (wilsonLow(b.taux, b.evaluable) ?? -1) - (wilsonLow(a.taux, a.evaluable) ?? -1) || (b.evaluable ?? 0) - (a.evaluable ?? 0));
  const bestPool = bestAll.filter((x) => x.evaluable >= 20);
  const sub = counts
    ? `${counts.evaluable} joués évaluables · ${counts.up} à venir`
    : 'Chargement des compteurs…';
  const configsBody = scopeConfigsHtml(data, bestPool, bestAll, {
    titleQualified: 'Meilleures configurations dans cette zone (échantillons ≥20)',
    titleSmall: 'Configurations observées dans cette zone',
    emptyLabel: 'Pas encore de match joué dans cette zone.',
  });
  const zoneLeagues = (data.leagues || []).filter((l) => zoneOfLeague(l.name) === name && (l.stats?.evaluable || 0) > 0)
    .sort((a, b) => (b.stats.evaluable || 0) - (a.stats.evaluable || 0));
  const overviewBody = `<section class="section"><h2>Ligues de cette zone</h2>
    ${zoneLeagues.length
      ? `<div class="card-list">${zoneLeagues.slice(0, 12).map((l) => scopeRowHtml(leagueHref(l.name), l.name, `${plur(l.stats.evaluable, 'joué évaluable', 'joués évaluables')}${l.upcoming ? ` · ${l.upcoming} à venir` : ''}`, l.stats.taux)).join('')}</div>${zoneLeagues.length > 12 ? `<details class="small-sample"><summary>Voir les ${fmtInt(zoneLeagues.length - 12)} autres ligues</summary><div class="card-list">${zoneLeagues.slice(12).map((l) => scopeRowHtml(leagueHref(l.name), l.name, `${plur(l.stats.evaluable, 'joué évaluable', 'joués évaluables')}${l.upcoming ? ` · ${l.upcoming} à venir` : ''}`, l.stats.taux)).join('')}</div></details>` : ''}`
      : '<p class="empty">Aucune ligue jouée dans cette zone pour le moment.</p>'}
  </section>`;
  return `${backLink('#/explorer')}
  <div class="detail-head"><div><p class="eyebrow">Zone</p><h1 tabindex="-1">${esc(z.name)}</h1><p class="page-sub">${sub}</p></div>${followHeadButtons({ zone: z.name })}</div>
  ${statTiles([
    ['Taux de confirmation (tous marchés)', `${fmtPct(stats.taux)}${withIc(z.ic95)}`, tauxClass(stats.taux, stats.evaluable)],
    brierTile(stats, 'Brier multiclasse (tous marchés)', 'Brier favori (tous marchés)'),
    bestTile({ pooled: true, roiPct: pooledZone?.roiPct ?? z.roi, staked: pooledZone?.staked ?? z.roiStaked }),
  ])}
  ${serieSparkHtml(z.serie, 'Taux par semaine (tous marchés)')}
  ${periodNote(data)}
  ${trendNoteHtml({ recent: z.recent, tauxGlobal: stats.taux, unit: 'évaluations (tous marchés)', fullPeriod: recentIsFullPeriod(data, z.recent, z.n) })}
  ${detailSelectorHtml([['apercu', 'Zone'], ['configurations', 'Configurations'], ['matchs', 'Matchs']], tab, 'Détail de la zone')}
  ${tab === 'matchs' ? detailMatchesSectionHtml(page, 'Aucun match dans cette zone.') : tab === 'configurations' ? configsBody : overviewBody}
  <p class="foot">${FOOT}</p>`;
}

export function renderLeagueDetail(data, name) {
  const l = data.leagues.find((x) => x.name === name);
  if (!l) return notFoundHtml('Cette ligue');
  const tab = state.detailTab === 'matchs' ? 'matchs' : state.detailTab === 'configurations' ? 'configurations' : 'apercu';
  const page = state.detailPage?.key === `league:${name}|all|all` ? state.detailPage : null;
  const counts = page?.counts || null;
  // Le bandeau et la note de tendance lisent le même compte 1X2 (performance),
  // jamais un mélange entre compteur de page et compte serveur.
  const stats = l.stats;
  const upcomingCount = counts ? counts.up : l.upcoming;
  const bestAll = data.configurations
    .map((c) => {
      const r = c.roi_par_ligue?.[name];
      const bestRoi = r
        ? { pooled: true, roiPct: roiFrom(r), staked: Number.isFinite(r.staked) ? r.staked : null }
        : (() => { const b = configLeagueRoi(c, name); return b ? { pooled: true, roiPct: b.roiPct, staked: b.staked } : null; })();
      if (r && Number.isFinite(r.taux)) {
        return { code: c.code, label: c.label, evaluable: r.evaluable ?? 0, taux: r.taux, ic95: r.ic95 ?? null, bestRoi };
      }
      const local = evaluableStats(c.own.filter((m) => m.league === name));
      return local.evaluable ? { code: c.code, label: c.label, evaluable: local.evaluable, taux: local.taux, ic95: null, bestRoi } : null;
    })
    .filter(Boolean)
    .sort((a, b) => (wilsonLow(b.taux, b.evaluable) ?? -1) - (wilsonLow(a.taux, a.evaluable) ?? -1) || (b.evaluable ?? 0) - (a.evaluable ?? 0));
  const bestPool = bestAll.filter((x) => x.evaluable >= 20);
  const fallbackPage = page || { matchs: [...l.matches].sort((a, b) => b.at - a.at).slice(0, 20), total: l.matches.length };
  const configsBody = scopeConfigsHtml(data, bestPool, bestAll, {
    titleQualified: 'Meilleures configurations dans cette ligue (échantillons ≥20)',
    titleSmall: 'Configurations observées dans cette ligue',
    emptyLabel: 'Pas encore de match joué dans cette ligue.',
  });
  const leagueCells = (data.cells || []).filter((c) => c.league === name && (c.n || 0) > 0)
    .sort((a, b) => (b.n || 0) - (a.n || 0));
  const pooledLeague = pooledRoi(leagueCells.map((c) => c.roi_indicatif));
  const overviewBody = `<section class="section"><h2>Marchés dans cette ligue</h2>
    ${leagueCells.length
      ? `<div class="card-list">${leagueCells.map((c) => scopeRowHtml(marketHref(c.market), goalMarketLabel(c.market, c.favorite || null), `${plur(c.n, 'match évaluable', 'matchs évaluables')}${c.favorite ? ` · favori ${favoriteLabel(c.market, c.favorite)}` : ''}`, c.taux)).join('')}</div>`
      : '<p class="empty">Aucune donnée par marché pour cette ligue pour le moment.</p>'}
  </section>${leagueOddsSectionHtml(name)}`;
  return `${backLink('#/explorer')}
  <div class="detail-head"><div><p class="eyebrow">Ligue</p><h1 tabindex="-1">${esc(l.name)}</h1><p class="page-sub">${plur(stats.evaluable, 'joué évaluable', 'joués évaluables')} · ${upcomingCount} à venir${zoneOfLeague(name) !== name ? ` · Zone : <a href="${zoneHref(zoneOfLeague(name))}">${esc(zoneOfLeague(name))}</a>` : ''}</p></div>${followHeadButtons({ lg: l.name })}</div>
  ${statTiles([
    ['Taux de confirmation (1X2)', `${fmtPct(stats.taux)}${withIc(stats.ic95)}`, tauxClass(stats.taux, stats.evaluable)],
    brierTile(stats, 'Brier multiclasse (1X2)', 'Brier favori (1X2)'),
    bestTile({ pooled: true, roiPct: pooledLeague?.roiPct ?? roiFrom(l.stats.roi_indicatif), staked: pooledLeague?.staked ?? l.stats.roi_indicatif?.staked }),
  ])}
  ${serieSparkHtml(stats.serie, 'Taux 1X2 par semaine')}
  ${periodNote(data)}
  ${trendNoteHtml({ recent: l.stats.recent || l.recent, tauxGlobal: stats.taux, unit: 'matchs (1X2)', fullPeriod: recentIsFullPeriod(data, l.stats.recent || l.recent, stats.evaluable) })}
  ${detailSelectorHtml([['apercu', 'Ligue'], ['configurations', 'Configurations'], ['matchs', 'Matchs']], tab, 'Détail de la ligue')}
  ${tab === 'matchs' ? detailMatchesSectionHtml(fallbackPage, 'Aucun match dans cette ligue.') : tab === 'configurations' ? configsBody : overviewBody}
  <p class="foot">${FOOT}</p>`;
}

/* ---------- Matchs ---------- */

function trajSvg(points) {
  if (!Array.isArray(points) || points.length < 2) return '';
  const xy = points.map((p, i) => {
    const x = (i / (points.length - 1)) * 100;
    const y = 24 - (Math.max(0, Math.min(100, p.probPct)) / 100) * 24;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  return `<svg class="traj-svg" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true"><polyline points="${xy}" fill="none" stroke="currentColor" stroke-width="2"/></svg>`;
}

function serieSparkHtml(serie, label) {
  const pts = (serie || []).filter((b) => b && Number.isFinite(b.taux));
  if (pts.length < 2) return '';
  const xy = (b, i) => `${((i / (pts.length - 1)) * 120).toFixed(1)},${(36 - (Math.max(0, Math.min(100, b.taux)) / 100) * 36).toFixed(1)}`;
  const circles = pts.map((b, i) => `<circle cx="${xy(b, i).split(',')[0]}" cy="${xy(b, i).split(',')[1]}" r="2.5" fill="${b.n >= 5 ? 'currentColor' : 'var(--muted)'}"><title>${esc(b.debut)} · ${fmtPct(b.taux)} (${plur(b.n, 'match', 'matchs')})</title></circle>`).join('');
  return `<p class="serie-spark"><span class="muted">${esc(label)} · ${esc(isoDayLabel(pts[0].debut))} → ${esc(isoDayLabel(pts.at(-1).debut))}</span><svg class="spark-svg" viewBox="0 0 120 36" preserveAspectRatio="none" role="img" aria-label="${esc(label)}"><polyline points="${pts.map(xy).join(' ')}" fill="none" stroke="currentColor" stroke-width="2"/>${circles}</svg></p>`;
}

function matchMovementsHtml(id) {
  const mv = state.matchMovements?.fixtureId === id ? state.matchMovements : null;
  if (mv?.loading && !mv.items?.length) return '<p class="empty">Chargement des mouvements…</p>';
  const items = mv?.items || [];
  if (mv?.error && !items.length) return detailErrorHtml('movements-retry');
  if (!items.length) return '<p class="empty">Aucun mouvement mesurable pour ce match (un seul relevé de cotes).</p>';
  const rowHtml = (it) => `<div class="grow-row" style="cursor:default"><span class="grow"><b>${esc(favoriteLabel(it.market, it.side) || it.side)}</b><span class="muted">${esc(isoDayLabel(it.date))}${it.amplitudePp != null && it.points?.length > 2 ? ` · amplitude ${fmt1(it.amplitudePp)} pts` : ''}${it.delaiAvantCoupEnvoiH != null ? ` · dernier relevé ${fmt1(it.delaiAvantCoupEnvoiH)} h avant le coup d’envoi` : ''}</span>${trajSvg(it.points)}</span><span class="mrow-metric"><b>${fmtProbOdds(it.openPct)} → ${fmtProbOdds(it.closePct)}</b><span class="badge ${it.state?.includes('baisse') ? 'warn' : ''}">${MOVE_LABELS[it.state] || it.state || ''} (${it.deltaPp > 0 ? '+' : ''}${fmt1(it.deltaPp)} pts)</span>${it.renversement ? '<span class="badge warn">Renversement</span>' : ''}</span></div>`;
  const groups = new Map();
  for (const it of items) {
    if (!groups.has(it.market)) groups.set(it.market, []);
    groups.get(it.market).push(it);
  }
  const order = (m) => { const i = ODDS_MARKET_ORDER.indexOf(m); return i < 0 ? 99 : i; };
  return [...groups.entries()]
    .sort((a, b) => order(a[0]) - order(b[0]))
    .map(([market, rows]) => `<p class="traj-market">${esc(marketLabel(market))}</p><div class="card-list">${rows.map(rowHtml).join('')}</div>`)
    .join('');
}

/* ---------- Fiche match : trois niveaux de lecture.
 * Niveau 1 : équipes, forme, cotes, une phrase clé.
 * Niveau 2 : 4–5 statistiques comparées.
 * Niveau 3 : détails en onglets (résultat, signature, mouvements).
 * Aucune donnée n'est inventée : un champ absent s'affiche « Non disponible ». */

const MATCH_TABS = Object.freeze([
  ['apercu', 'Résultat'],
  ['signature', 'Signature'],
  ['mouvements', 'Mouvements'],
]);

function matchMovementsFor(id) {
  const mv = state.matchMovements?.fixtureId === id ? state.matchMovements : null;
  return {
    items: Array.isArray(mv?.items) ? mv.items : [],
    loading: Boolean(mv?.loading),
    error: Boolean(mv?.error),
  };
}

const matchStatusBadges = (m) => `${m.up ? '<span class="badge">À venir</span>' : m.res === 'c' ? '<span class="badge good">Favori confirmé</span>' : m.res === 'i' ? '<span class="badge bad">Favori infirmé</span>' : '<span class="badge muted">Non évaluable</span>'}
  ${m.complet ? '<span class="badge">Signature complète</span>' : '<span class="badge muted">Signature partielle</span>'}
  ${m.verified === true ? '<span class="badge good">Score vérifié</span>' : m.verified === false ? '<span class="badge warn">Score contesté</span>' : ''}`;

// Cotes du 1X2 au dernier relevé (probabilités implicites servies par /movements).
function matchOddsHtml(id, m, mov) {
  const items = mov.items.filter((it) => it.market === '1x2');
  const side = (code) => items.find((it) => String(it.side) === code);
  const rows = [
    ['1', m.home || 'Équipe 1', side('1')],
    ['X', 'Match nul', side('X')],
    ['2', m.away || 'Équipe 2', side('2')],
  ];
  if (!rows.some(([, , it]) => it && Number.isFinite(it.closePct))) {
    return mov.loading
      ? '<p class="empty">Chargement des cotes…</p>'
      : '<p class="match-missing"><span class="tag">Non disponible</span> Aucun relevé de cote exploitable pour ce match.</p>';
  }
  return `<div class="odds-grid">${rows.map(([code, name, it]) => {
    const pct = it && Number.isFinite(it.closePct) ? `${fmt1(it.closePct)}\u00a0%` : '—';
    const isFav = String(m.favLabel || '') === code;
    return `<div class="odds-cell${isFav ? ' is-fav' : ''}"><span class="odds-code">${code}${isFav ? ' · favori' : ''}</span><b>${pct}</b><span class="odds-team">${esc(name)}</span></div>`;
  }).join('')}</div>`;
}

// Une seule phrase clé, construite uniquement sur les champs présents.
function matchKeySentence(m) {
  if (!m.up) {
    if (m.res === 'c') return `Résultat (1X2) : l'issue favorite ${esc(m.favLabel || '')} est confirmée par le score final ${esc(m.score || '')}.`;
    if (m.res === 'i') return `Résultat (1X2) : l'issue favorite ${esc(m.favLabel || '')} est infirmée par le score final ${esc(m.score || '')}.`;
    return m.score ? `Score final : ${esc(m.score)}.` : 'Résultat de ce match non disponible.';
  }
  if (m.favLabel && m.favProb != null) return `Le marché donne l'issue ${esc(m.favLabel)} favorite à ${fmt1(m.favProb)}\u00a0% au dernier relevé.`;
  return 'Favori Résultat (1X2) non disponible pour ce match.';
}

function matchCompareBar(parts) {
  const total = parts.reduce((s, p) => s + (Number.isFinite(p.part) && p.part > 0 ? p.part : 0), 0);
  if (!total) return '';
  return `<div class="compare-track" aria-hidden="true">${parts.map((p) => {
    const w = Number.isFinite(p.part) && p.part > 0 ? (p.part / total) * 100 : 0;
    return w > 0 ? `<span class="compare-fill ${p.cls || ''}" style="width:${w.toFixed(1)}%"></span>` : '';
  }).join('')}</div>`;
}

// Niveau 2 : 4–5 statistiques comparées, chacune avec sa période ou son échantillon.
function matchStatsHtml(m, cfg, mov) {
  const blocks = [];
  const covered = m.marketsCount;
  if (covered != null) {
    const totalMk = 8;
    const w = Math.max(0, Math.min(100, (covered / totalMk) * 100));
    blocks.push(`<div class="stat-compare">
      <div class="stat-compare-head"><b>${fmtInt(covered)} / ${totalMk}</b><span class="stat-label">Marchés couverts <button type="button" class="help-btn" data-action="glossary" aria-label="Définition : Couverture"></button></span></div>
      <div class="compare-track" aria-hidden="true"><span class="compare-fill is-value" style="width:${w.toFixed(1)}%"></span></div>
      <div class="compare-meta"><span>Au dernier relevé${m.capturedAt ? ` : ${esc(isoDayLabel(m.capturedAt))}` : ''}</span><span>sur ${totalMk} marchés observés</span></div>
    </div>`);
  }
  const c = m.concordance;
  if (c) {
    const total = (c.convergences || 0) + (c.neutrals || 0) + (c.contradictions || 0);
    blocks.push(`<div class="stat-compare">
      <div class="stat-compare-head"><b>${fmtInt(c.convergences || 0)}</b><span class="stat-label">Convergences · neutres · contradictions</span><b class="stat-muted">${fmtInt(c.neutrals || 0)} · ${fmtInt(c.contradictions || 0)}</b></div>
      ${matchCompareBar([{ part: c.convergences || 0, cls: 'is-value' }, { part: c.neutrals || 0, cls: 'is-mid' }, { part: c.contradictions || 0, cls: 'is-bad' }])}
      <div class="compare-meta"><span>${plur(total, 'marché observé', 'marchés observés')}</span>${glossaryLink('Comprendre', 'convergences')}</div>
    </div>`);
  }
  const favMove = mov.items.find((it) => it.market === '1x2' && String(it.side) === String(m.favLabel || ''));
  if (favMove && Number.isFinite(favMove.openPct) && Number.isFinite(favMove.closePct)) {
    blocks.push(`<div class="stat-compare">
      <div class="stat-compare-head"><b>${fmt1(favMove.openPct)}\u00a0%</b><span class="stat-label">Mouvement du favori (1X2) · ouverture → dernier relevé</span><b>${fmt1(favMove.closePct)}\u00a0%</b></div>
      ${matchCompareBar([{ part: favMove.openPct, cls: 'is-value' }, { part: Math.max(0, 100 - favMove.openPct) }])}
      <div class="compare-meta"><span>${esc(MOVE_LABELS[favMove.state] || favMove.state || '')}${Number.isFinite(favMove.deltaPp) ? ` (${favMove.deltaPp > 0 ? '+' : ''}${fmt1(favMove.deltaPp)} pts)` : ''}</span><span>${favMove.snapshots != null ? plur(favMove.snapshots, 'relevé', 'relevés') : ''}</span></div>
    </div>`);
  } else if (!mov.loading && !mov.error) {
    blocks.push('<div class="stat"><span class="stat-label">Mouvement du favori (1X2) · ouverture → dernier relevé</span><span class="tag">Non disponible</span><span class="stat-meta">Un seul relevé de cotes pour ce match.</span></div>');
  }
  const cfgCard = cfg ? `<div class="card match-config-card">
    <div class="stat">
      <span class="stat-label">Configuration de ce match · <a href="${configHref(cfg.code)}">${esc(cfg.code)}</a></span>
      <span class="stat-value ${tauxClass(cfg.taux, cfg.joues)}">${fmtPct(cfg.taux)}</span>
      <span class="stat-meta">Taux de confirmation (1X2) · ${plur(cfg.joues, 'joué', 'joués')}${icText(cfg.ic95) ? ` · ${icText(cfg.ic95)}` : ''}${cfg.periode?.min && cfg.periode?.max ? ` · du ${isoDayLabel(cfg.periode.min)} au ${isoDayLabel(cfg.periode.max)}` : ''}</span>
      <span class="stat-meta">${sampleBadgeRow(cfg.joues)} <a href="${configHref(cfg.code)}">Voir la fiche de la configuration</a></span>
    </div>
  </div>` : '';
  return `<section class="section match-stats">
    <h2>Ce que disent les marchés</h2>
    <div class="card stat-grid">${blocks.join('')}</div>
    ${cfgCard}
    ${cfg ? proofLineHtml(cfg.joues) : ''}
  </section>`;
}

function matchOverviewHtml(m) {
  return `<h2>Résultat</h2>
    <dl class="facts">
      <div><dt>Score final</dt><dd>${m.score ? esc(m.score) : m.up ? 'Match à venir' : 'Non disponible'}</dd></div>
      <div><dt>Mi-temps</dt><dd>${m.ht ? esc(m.ht) : 'Non disponible'}</dd></div>
      <div><dt>Score vérifié</dt><dd>${m.up ? '—' : m.verified === true ? 'Oui' : m.verified === false ? 'Contesté' : 'Non vérifié'}</dd></div>
      <div><dt>Profil de buts</dt><dd>${m.coherent ? 'Cohérent' : 'Incohérent'}</dd></div>
    </dl>
    ${m.verified === false ? '<p class="note">Score contesté : les sources ne donnent pas le même résultat. Ce match est signalé, pas écarté.</p>' : ''}
    ${!m.up && m.res ? `<p class="note">${m.res === 'c' ? 'Favori confirmé : le favori Résultat (1X2) correspond au score final.' : 'Favori infirmé : le favori Résultat (1X2) ne correspond pas au score final.'} ${glossaryLink('Comprendre', 'confirme-infirme')}</p>` : ''}
    ${m.capturedAt ? `<p class="stat-meta">Dernier relevé : ${esc(isoDayLabel(m.capturedAt))}</p>` : ''}`;
}

function matchSignatureHtml(m, cfg, st) {
  return `<h2>Signature de ce match</h2>
    <p>${m.signature ? signatureBlocksHtml(m.signature) : '<span class="tag">Non disponible</span>'}</p>
    ${signatureLegendHtml()}
    <div class="inline-links">
      <a href="${leagueHref(m.league)}"><i class="dot" style="background:${st.color}"></i>${esc(m.league)}</a>
      ${cfg ? `<a href="${configHref(cfg.code)}">Voir la fiche de la configuration</a>` : ''}
    </div>`;
}

export function renderMatchDetail(data, id) {
  const m = data.matches.find((x) => x.id === id);
  if (!m) return state.matchFailed?.[id]
    ? `${detailErrorHtml('match-retry')}<p class="foot">${FOOT}</p>`
    : state.matchMissing?.[id] ? notFoundHtml('Ce match') : '<p class="empty">Chargement du match…</p>';
  const cfg = m.signature ? data.configurations.find((c) => c.code === m.signature) : null;
  const st = leagueStyle(m.league);
  const mov = matchMovementsFor(id);
  const tabIds = MATCH_TABS.map(([v]) => v);
  const tab = tabIds.includes(state.detailTab) ? state.detailTab : 'apercu';
  const follow = cfg ? followButton({ cfg: cfg.code }) : m.league ? followButton({ lg: m.league }) : '';
  return `${backLink('#/')}
  <p class="eyebrow">${esc(m.league)} · ${esc(dayLabel(m.at))}${hasClock(m) ? ` · ${esc(timeLabel(m.at))}` : ''}</p>
  <h1 tabindex="-1" class="match-title">${esc(m.home || 'Équipe 1')} – ${esc(m.away || 'Équipe 2')}</h1>
  <div class="card match-hero">
    <p class="verdict-badges">${matchStatusBadges(m)}</p>
    ${!m.up && m.score ? `<p class="match-score-big">${esc(m.score)}${m.ht ? `<small>Mi-temps ${esc(m.ht)}</small>` : ''}</p>` : ''}
    <p class="match-key">${matchKeySentence(m)}</p>
    <div class="match-block">
      <p class="match-block-title">Probabilités implicites (1X2) · dernier relevé <button type="button" class="help-btn" data-action="glossary" aria-label="Définition : Probabilité implicite"></button></p>
      ${matchOddsHtml(id, m, mov)}
    </div>
    <div class="match-form">
      <span class="stat-label">Forme des équipes</span>
      <span class="tag">Non disponible</span>
      <span class="stat-meta">L'Observatoire ne collecte pas la forme des équipes.</span>
    </div>
    ${follow ? `<div class="match-actions">${follow}</div>` : ''}
  </div>
  ${matchStatsHtml(m, cfg, mov)}
  ${detailSelectorHtml(MATCH_TABS, tab, 'Détail du match')}
  <section class="panel">
    ${tab === 'apercu' ? matchOverviewHtml(m) : tab === 'signature' ? matchSignatureHtml(m, cfg, st) : `<h2>Mouvements de probabilité</h2><p class="note">Évolution des probabilités implicites (%) entre l'ouverture et le dernier relevé. Les écarts sont en points de pourcentage.</p>${matchMovementsHtml(id)}`}
  </section>
  <p class="foot">${FOOT}</p>`;
}

/* ---------- Suivis ---------- */

export function renderFollows(data, embedded = false) {
  const follows = state.follows;
  let body;
  if (!follows.length) {
    // Recommandations de démarrage sur preuve suffisante (≥20 joués
    // évaluables, cf. glossaire) : jamais un artefact de petit échantillon
    // ni la première ligue par ordre alphabétique.
    const byConfidence = (a, b) => (b.score ?? -1) - (a.score ?? -1) || (b.n ?? 0) - (a.n ?? 0);
    const cfg20 = data.configurations.filter((c) => c.taux != null && c.joues >= 20)
      .map((c) => ({ ...c, score: c.ic95?.[0] ?? wilsonLow(c.taux, c.joues) ?? -1, n: c.joues }));
    const cfgSolid = cfg20.filter((c) => c.joues >= 100);
    const best = [...(cfgSolid.length ? cfgSolid : cfg20)].sort(byConfidence)[0];
    const mk20 = data.markets.filter((m) => m.taux != null && m.n >= 20)
      .map((m) => ({ ...m, score: m.ic95?.[0] ?? wilsonLow(m.taux, m.n) ?? -1, n: m.n }));
    const mkSolid = mk20.filter((m) => m.n >= 100);
    const topMarket = [...(mkSolid.length ? mkSolid : mk20)].sort(byConfidence)[0];
    const lg20 = data.leagues.filter((l) => l.stats?.taux != null && l.stats.evaluable >= 20)
      .map((l) => ({ ...l, score: l.stats.ic95?.[0] ?? wilsonLow(l.stats.taux, l.stats.evaluable) ?? -1, n: l.stats.evaluable }));
    const lgSolid = lg20.filter((l) => l.stats.evaluable >= 100);
    const topLeague = [...(lgSolid.length ? lgSolid : lg20)].sort(byConfidence)[0];
    body = `<section class="sx">
      <h2>Commencer à suivre</h2><div>
      <p class="muted">Suivez une configuration, un marché ou une ligue pour voir ses prochains matchs ici.</p>
      <div class="chip-row">
        ${best ? followButton({ cfg: best.code }, `Suivre — Meilleure configuration (${fmtPct(best.taux)} · ${plur(best.joues, 'joué', 'joués')} · ${sampleTier(best.joues)?.label || 'Petit échantillon'})`) : ''}
        ${topMarket ? followButton({ mk: topMarket.key }, `Suivre — Marché ${topMarket.label} (${fmtPct(topMarket.taux)} · ${plur(topMarket.n, 'match évaluable', 'matchs évaluables')})`) : ''}
        ${topLeague ? followButton({ lg: topLeague.name }, `Suivre — Ligue ${topLeague.name} (${fmtPct(topLeague.stats.taux)} · ${plur(topLeague.stats.evaluable, 'joué évaluable', 'joués évaluables')})`) : ''}
      </div>
      ${!best && !topMarket && !topLeague ? '<p class="muted">Les recommandations apparaîtront dès qu’un marché aura assez de matchs évalués.</p>' : ''}
      <p class="muted">Vous pouvez aussi suivre n’importe quelle configuration, marché ou ligue depuis sa page.</p>
    </div></section>`;
  } else {
    const noTelegramAny = !state.alertsInfo || state.alertsInfo.chat_id_connu === false;
    const minLabel = { all: 'int. forte+', mid: 'int. modérée+', low: 'int. faible+', high: 'int. forte+' };
    body = `<div class="card-list">${follows.map((f) => {
      const fp = state.followPages?.[f.k];
      const ms = fp ? fp.upcoming : followMatches(f);
      const s = fp?.counts
        ? { evaluable: fp.counts.evaluable, taux: fp.counts.evaluable ? Math.round((fp.counts.hits / fp.counts.evaluable) * 1000) / 10 : null }
        : evaluableStats(ms);
      const upcoming = fp?.counts ? fp.counts.up : ms.filter((m) => m.up).length;
      const href = f.cfg && !String(f.cfg).includes('*') && f.lg ? configLigueHref(f.cfg, f.lg)
        : f.cfg && !String(f.cfg).includes('*') && f.mk ? configMarcheHref(f.cfg, f.mk)
        : f.mk && f.lg ? marcheLigueHref(f.mk, f.lg)
        : f.zone && f.mk ? zoneMarcheHref(f.zone, f.mk)
        : f.cfg ? configHref(f.cfg) : f.mk ? marketHref(f.mk) : f.lg ? leagueHref(f.lg) : f.zone ? zoneHref(f.zone) : '#/';
      const alertState = f.mode === 'none' ? 'alertes coupées' : (minLabel[f.min] || 'int. forte+');
      const onAlertsPage = state.route?.name === 'alertes';
      return `<div class="grow-row follow-row">
        <a class="grow" href="${href}"><b>${esc(followTitle(f))}</b>
        <span class="muted">${plur(s.evaluable, 'joué évaluable', 'joués évaluables')} · ${upcoming} à venir · Taux de confirmation (1X2) ${fmtPct(s.taux)}${onAlertsPage ? ` · ${esc(alertState)}` : ''} · ${bestRoiHtml(followBestRoi(f))}</span></a>
        <span class="follow-actions">
          ${onAlertsPage ? `<button type="button" class="btn btn-small" data-action="follow-edit" data-k="${esc(f.k)}">Modifier</button>` : ''}
          <button type="button" class="btn btn-small btn-danger" data-action="follow-remove" data-k="${esc(f.k)}" aria-label="${esc(t('Retirer ce suivi'))}">Retirer</button>
        </span>
      </div>`;
    }).join('')}</div>
    ${!embedded || state.route?.name === 'alertes' ? (noTelegramAny ? '<p class="muted">Activez vos alertes dans le panneau ci-dessus pour recevoir celles de vos suivis.</p>' : '') : ''}
    <section class="section"><h2>Prochains matchs de vos suivis</h2>${
      (() => {
        const seen = new Set();
        const next = follows.flatMap((f) => state.followPages?.[f.k]?.upcoming || followMatches(f)).filter((m) => m.up && !seen.has(m.id + m.day) && seen.add(m.id + m.day))
          .sort((a, b) => a.at - b.at).slice(0, 10);
        return next.length ? `<div class="card-list">${next.map(matchRow).join('')}</div>` : '<p class="empty">Aucun match à venir pour vos suivis.</p>';
      })()
    }</section>`;
  }
  return `${embedded ? `<div class="sec-head"><h2>Mes suivis</h2><span>${plur(follows.length, 'suivi', 'suivis')}</span></div>` : pageHead('Mes suivis', 'Configurations, marchés et ligues que vous suivez.')} ${body} ${embedded ? '' : `<p class="foot">${FOOT}</p>`}`;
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

const PRIMARY_GROUPS = Object.freeze([
  ['mk', 'Marché'], ['lg', 'Ligue'], ['zone', 'Zone'], ['cfg', 'Configuration'],
]);
const ADVANCED_GROUPS = Object.freeze(EXP_GROUPS.filter(([v]) => !PRIMARY_GROUPS.some(([pv]) => pv === v)));
// Seuil de départ par groupe : sans cela, le seuil unique ≥100 joués vidait
// la Ligue (aucune ligue n'a 100 matchs joués) et poussait tout vers la
// configuration. Le seuil explicite de l'utilisateur ou de l'URL reste roi.
const EXPLORER_DEFAULT_MIN = Object.freeze({ mk: '20', lg: '10', zone: '20', cfg: '100', 'cfg-lg': '5', 'mk-lg': '10' });
const EXPLORER_DEFAULT_SORT = Object.freeze({ 'cfg-lg': 'n', 'mk-lg': 'n' });

function explorerHref(r) {
  // Lien direct vers la page dédiée du périmètre de la ligne : croisement
  // (deux dimensions conservées), marge, sinon fiche de l'entité.
  if (r.zoneMk) return zoneMarcheHref(r.zone, r.mk);
  if (r.cfg && r.lg) return configLigueHref(r.cfg, r.lg);
  if (r.cfg && r.mk) return configMarcheHref(r.cfg, r.mk);
  if (r.mk && r.lg) return marcheLigueHref(r.mk, r.lg);
  if (r.zone) return zoneHref(r.zone);
  if (r.cfg) return configHref(r.cfg);
  if (r.mk) return marketHref(r.mk);
  if (r.lg) return leagueHref(r.lg);
  return '#/';
}

export function explorerListHtml(data) {
  const min = Number(state.expMin) || 0;
  // Les groupes par bloc lisent data.marges, chargées à la demande.
  // Afficher un état explicite évite de confondre « pas encore chargé »
  // avec « aucun résultat ».
  const marginalGroup = ['cfg1', 'cfg2', 'cfg3'].includes(state.expGroup);
  if (marginalGroup && data && !data.margesLoaded) {
    if (state.margesError) {
      return `<div class="empty" role="status"><p>Les combinaisons par bloc n’ont pas pu être chargées.</p><p>Le reste du registre reste consultable.</p><p><button type="button" class="btn btn-primary" data-action="marges-retry">Réessayer</button></p></div>`;
    }
    return `<div class="empty" role="status" aria-live="polite"><p>Chargement des combinaisons par bloc…</p><p>Seuls les groupes qui en ont besoin téléchargent ces données.</p></div>`;
  }
  let rows = buildExplorerRows(data, state.expGroup).filter((r) => r.n >= min);
  const q = normalizeQuery(state.expQuery);
  if (q) {
    rows = rows.filter((r) => normalizeQuery(`${r.label || ''} ${r.detail || ''} ${r.cfg || ''} ${r.lg || ''} ${r.zone || ''} ${r.mk || ''}`).includes(q));
  }
  // Fiabilité = borne basse de l'intervalle de confiance Wilson (ou IC95
  // servi). Un 98 % sur 43 matchs a une borne basse plus faible qu'un 90 %
  // sur 300 matchs : le tri ne récompense plus le hasard des petits effectifs.
  const confidenceOf = (r) => r.ic95?.[0] ?? wilsonLow(r.taux, r.n) ?? -1;
  const by = {
    ic: (a, b) => confidenceOf(b) - confidenceOf(a) || (b.n ?? 0) - (a.n ?? 0),
    t: (a, b) => (b.taux ?? -1) - (a.taux ?? -1) || b.n - a.n,
    br: (a, b) => (a.brier ?? 9) - (b.brier ?? 9) || b.n - a.n,
    roi: (a, b) => (b.roi ?? -999) - (a.roi ?? -999) || b.n - a.n,
    n: (a, b) => b.n - a.n || (b.taux ?? -1) - (a.taux ?? -1),
  };
  const sortKey = by[state.expSort] ? state.expSort : 'ic';
  rows = [...rows].sort(by[sortKey]);
  const shownRows = state.expMore ? rows : rows.slice(0, 30);
  if (!rows.length) return `<div class="empty"><p>Aucun résultat pour cette sélection.</p>${state.expGroup === 'cfg-lg' && String(state.expMin) !== '0' ? `<p>Config. × Ligue n’a encore aucune ligne à ≥${esc(String(state.expMin))} joués : le croisement existe en plus petits échantillons.</p><p><button type="button" class="btn btn-primary" data-action="exp-min" data-value="0">Afficher tous les échantillons</button></p>` : ''}<p><button type="button" class="btn" data-action="exp-reset">Réinitialiser les filtres</button>${state.expOpen === false ? ' <button type="button" class="btn" data-action="exp-toggle">Ouvrir les filtres</button>' : ''}</p></div>`;
  return `<p class="result-count" aria-live="polite">${rows.length} groupe${rows.length > 1 ? 's' : ''} · ${String(state.expMin) !== '0' ? `≥${state.expMin} joués · ` : ''}triés par ${{ ic: 'fiabilité (IC95 bas)', t: 'taux brut', br: 'précision', roi: 'ROI', n: 'volume' }[sortKey] || 'fiabilité (IC95 bas)'}</p>
  <div class="led">${shownRows.map((r, idx) => {
    const context = r.cfg
      ? (r.mk && r.lg ? `${esc(goalMarketLabel(r.mk, r.favorite || null))} · ${esc(r.lg)}` : r.mk ? esc(goalMarketLabel(r.mk, r.favorite || null)) : r.lg ? esc(r.lg) : '')
      : esc(r.detail);
    // n compte des matchs évaluables, sauf les lignes zone/zone-marché
    // dont n agrege les evaluations de tous les marchés.
    const nLabel = (state.expGroup === 'zone' || state.expGroup === 'zone-mk')
      ? plur(r.n, 'évaluation', 'évaluations')
      : plur(r.n, 'match joué évaluable', 'matchs joués évaluables');
    // Le taux des regroupements marché est celui du marché de la ligne
    // (libellé dans la ligne) ; celui des autres regroupements est le
    // taux de confirmation Résultat (1X2), à nommer comme tel.
    const tauxIsResult = ['cfg', 'cfg3', 'cfg2', 'cfg1', 'lg', 'cfg-lg', 'zone'].includes(state.expGroup);
    const tauxLabelNote = tauxIsResult ? 'Taux de confirmation (1X2) · ' : '';
    // Zone : n compte des évaluations tous marchés, pas des matchs —
    // seul le palier « petit » s'applique, pas les seuils en matchs.
    const badgeHtml = (state.expGroup === 'zone' || state.expGroup === 'zone-mk')
      ? (r.n < 20 ? '<span class="badge warn">Petit échantillon</span>' : '')
      : sampleBadgeRow(r.n);
    // Lignes croisées : la fiche principale reste le lien de la ligne, la
    // deuxième dimension a son propre lien explicite (pas de <a> imbriqué).
    const secondary = r.zoneMk ? { href: marketHref(r.mk), label: 'Marché' }
      : r.cfg && r.mk ? { href: marketHref(r.mk), label: 'Marché' }
      : r.cfg && r.lg ? { href: leagueHref(r.lg), label: 'Ligue' }
      : r.mk && r.lg ? { href: leagueHref(r.lg), label: 'Ligue' }
      : null;
    const ic = icText(r.ic95) || (wilsonLow(r.taux, r.n) != null ? `IC95 bas ${fmtPct(wilsonLow(r.taux, r.n))}` : '');
    const headContext = [tauxLabelNote.replace(/\s*·\s*$/, ''), context].filter(Boolean).join(' · ');
    const showRecent = r.recent?.evaluable && !recentIsFullPeriod(data, r.recent, r.n);
    const contextFull = `${headContext}${ic ? ` · ${ic}` : ''}${showRecent ? ` · récent 30 j : ${fmtPct(r.recent.taux)} (${r.recent.evaluable})` : ''} · Brier ${fmtBrier(brierOf(r))}${brierIsMulti(r) ? ' (multiclasse)' : ''}${r.qValue != null ? ` · ${fmtQ(r.qValue)}` : ''} ${badgeHtml}`;
    const led = ledRow({ cfg: r.cfg, taux: r.taux, n: r.n, label: r.label || '', nLabel, context: contextFull, roiHtml: roiHtml(r.roi, r.roiStaked) }, idx, explorerHref(r));
    // Pas de bouton « Suivre » sur chaque ligne (15 boutons identiques) :
    // l'action est dans la fiche dédiée. Seul le lien secondaire du
    // croisement reste disponible ici.
    if (!secondary) return led;
    return led.replace('</a></div>', `</a><a class="btn btn-small row-secondary fb" href="${secondary.href}">${secondary.label} →</a></div>`);
  }).join('')}</div>${!state.expMore && rows.length > 30 ? `<button type="button" class="btn btn-block" data-action="exp-more">Afficher plus (${rows.length - 30} autres)</button>` : ''}`;
}

function fcell(action, value, label, current, sub = '') {
  const on = current === value;
  return `<button type="button" class="fcell ${on ? 'on' : ''}" data-action="${action}" data-value="${esc(value)}" aria-pressed="${on}"><span class="fcell-label">${esc(label)}</span>${sub ? `<span class="fcell-sub">${esc(sub)}</span>` : ''}</button>`;
}

// Sélecteurs : un bouton compact affiche le choix courant et ouvre un
// dialogue listant les options (comme le format des cotes). Les petits
// groupes à deux choix restent des boutons directs.
function selectorButtonHtml(action, label, currentLabel) {
  return `<div class="selector-row">
    <button type="button" class="selector-btn" data-action="${action}" aria-haspopup="dialog">
      <span class="selector-btn-label">${esc(t(label))}</span>
      <span class="selector-btn-value">${esc(t(currentLabel))} <span aria-hidden="true">▾</span></span>
    </button>
  </div>`;
}

function selectorListDialogHtml({ title, options, current, action, intro = '' }) {
  const cur = String(current ?? '');
  return `<h2>${esc(t(title))}</h2>
    ${intro ? `<p class="note">${esc(t(intro))}</p>` : ''}
    <div class="seg selector-list" role="group" aria-label="${esc(t(title))}">
      ${options.map(([v, l, sub]) => `<button type="button" class="${cur === String(v) ? 'on' : ''}" aria-pressed="${cur === String(v)}" data-action="${action}" data-value="${esc(String(v))}"><span class="selector-opt-label">${esc(t(l))}</span>${sub ? `<small class="selector-opt-sub">${esc(sub)}</small>` : ''}</button>`).join('')}
    </div>`;
}

function explorerGroupCounts(data) {
  const counts = {};
  for (const [v] of EXP_GROUPS) {
    try { counts[v] = buildExplorerRows(data, v).length; } catch { counts[v] = 0; }
  }
  return counts;
}

function expMinOptions() {
  return (state.expGroup === 'cfg-lg' || state.expGroup === 'mk-lg')
    ? [['0', 'Tous'], ['5', '≥ 5 joués'], ['10', '≥ 10 joués'], ['20', '≥ 20 joués']]
    : [['0', 'Tous'], ['10', '≥ 10 joués'], ['20', '≥ 20 joués'], ['100', '≥ 100 joués']];
}

function expMinLabel() {
  const opts = expMinOptions();
  const hit = opts.find(([v]) => String(v) === String(state.expMin));
  if (hit) return hit[1];
  return String(state.expMin) === '0' ? 'Tous' : `≥ ${state.expMin} joués`;
}

export function expGroupDialogHtml(data) {
  const counts = explorerGroupCounts(data);
  const options = [...PRIMARY_GROUPS, ...ADVANCED_GROUPS].map(([v, l]) => [v, l, counts[v] ? `${counts[v]} groupes` : '']);
  return selectorListDialogHtml({ title: 'Regrouper par', options, current: state.expGroup, action: 'exp-group' });
}

export function expSortDialogHtml() {
  return selectorListDialogHtml({
    title: 'Trier par',
    options: [['ic', 'Fiabilité IC95'], ['t', 'Taux brut'], ['br', 'Précision'], ['roi', 'ROI'], ['n', 'Volume']],
    current: state.expSort,
    action: 'exp-sort',
  });
}

export function expMinDialogHtml() {
  return selectorListDialogHtml({ title: 'Échantillon minimum', options: expMinOptions(), current: state.expMin, action: 'exp-min' });
}

function explorerControlsHtml(data, resultCount = null) {
  const groupOf = () => (EXP_GROUPS.find(([v]) => v === state.expGroup) || [])[1] || state.expGroup;
  const sortLabels = { ic: 'Fiabilité (IC95 bas)', t: 'Taux brut', br: 'Précision', roi: 'ROI', n: 'Volume' };
  const defaultMin = EXPLORER_DEFAULT_MIN[state.expGroup] || '20';
  const defaultSort = EXPLORER_DEFAULT_SORT[state.expGroup] || 'ic';
  const isDefault = state.expSort === defaultSort && String(state.expMin) === defaultMin && !state.expQuery;
  const summaryParts = [groupOf()];
  if (state.expSort !== 'ic') summaryParts.push(`tri ${sortLabels[state.expSort] || state.expSort}`);
  summaryParts.push(state.expMin === '0' ? 'tous échantillons' : `≥${state.expMin} joués`);
  if (state.expQuery) summaryParts.push(`« ${state.expQuery} »`);
  const panelOpen = state.expOpen !== false;
  return `<div class="exp-panel ${panelOpen ? 'is-open' : 'is-closed'}" aria-label="${esc(t("Filtres de l'Explorer"))}">
    <div class="search exp-searchrow"><input id="exp-search" name="exp-search" type="search" placeholder="${esc(t('Rechercher un code, un marché, une ligue…'))}" aria-label="${esc(t('Rechercher dans les résultats'))}" value="${esc(state.expQuery || '')}" autocomplete="off"></div>
    <div class="exp-summary">
      <button type="button" class="exp-summary-toggle" data-action="exp-toggle" aria-expanded="${panelOpen}" aria-controls="exp-body">
        <span class="exp-summary-text">${resultCount != null ? `<b>${resultCount}</b> résultat${resultCount > 1 ? 's' : ''} · ` : ''}${esc(summaryParts.join(' · '))}</span>
        <span class="toggle-pill"><span class="toggle-word-open">${esc(t('Dérouler'))}</span><span class="toggle-word-close">${esc(t('Replier'))}</span><span class="exp-chevron" aria-hidden="true">▾</span></span>
      </button>
      ${isDefault ? '' : `<button type="button" class="exp-reset" data-action="exp-reset">Réinitialiser</button>`}
    </div>
    <div id="exp-body" class="exp-body" ${panelOpen ? '' : 'hidden'}>
    <section class="exp-sec">
      <h2 class="exp-sec-title"><span>01</span> Regrouper par</h2>
      ${selectorButtonHtml('exp-group-dialog', 'Regrouper par', groupOf())}
    </section>
    <section class="exp-sec">
      <h2 class="exp-sec-title"><span>02</span> Trier par</h2>
      ${selectorButtonHtml('exp-sort-dialog', 'Trier par', sortLabels[state.expSort] || state.expSort)}
    </section>
    <section class="exp-sec">
      <h2 class="exp-sec-title"><span>03</span> Échantillon minimum</h2>
      ${selectorButtonHtml('exp-min-dialog', 'Échantillon minimum', expMinLabel())}
      <p class="exp-sec-note">${state.expGroup === 'cfg-lg'
        ? 'Config. × Ligue est un croisement fin : ≥5 joués et tri par volume par défaut. « Tous » montre aussi les cellules à 1–2 matchs, peu conclusives.'
        : state.expGroup === 'mk-lg'
          ? 'Marché × Ligue démarre à ≥10 joués, trié par volume : les grandes cellules d’abord. « Tous » reste disponible et montre aussi les petites cellules, dont le ROI — calculable dès le premier pari coté — reste fragile.'
          : 'Seuil de départ selon le groupe : marché ≥20, ligue ≥10, zone ≥20, configuration ≥100. Les petits échantillons donnent des taux instables : sous le seuil, les taux restent affichés mais ne sont plus mis en avant en vert.'}</p>
    </section>
    </div>
  </div>`;
}

export function renderExplorer(data) {
  return `<span class="kick">Explorer · Registre complet</span>
  ${pageHead('Explorer', 'Croisez les dimensions comme vous voulez : configuration, marché, ligue et leurs combinaisons. Chaque ligne montre toujours son échantillon, son taux, son intervalle de confiance et son ROI simulé — un taux sans matchs joués ne signifie rien.')}
  ${periodNote(data)}
  <p class="note">Ici, on explore tout le registre. Pour les meilleurs résultats et les prochains matchs en avant, voyez l’Accueil.</p>
  ${explorerControlsHtml(data)}
  ${['cfg', 'cfg3', 'cfg2', 'cfg1', 'cfg-mk', 'cfg-lg'].includes(state.expGroup) ? signatureLegendHtml() : ''}
  <p id="exp-count-live" class="visually-hidden" aria-live="polite"></p>
  <div id="exp-list">${explorerListHtml(data)}</div>
  ${state.expGroup === 'mk-lg' ? '<p class="note">Marché × Ligue : ROI simulé par cellule dès qu’il est calculable (au moins un pari coté) ; « ROI non calculable » seulement quand aucun pari n’est coté. Sous 50 paris cotés, le ROI reste indicatif et grisé.</p>' : ''}
  <p class="note">Touchez un groupe pour ouvrir sa fiche ; les lignes croisées proposent aussi la fiche de l’autre dimension.</p>
  <p class="note">Taux de confirmation (1X2) : part des matchs où le favori Résultat (1X2) s’est imposé. IC95 : intervalle de confiance à 95 % ; la borne basse sert au tri « Fiabilité ». ROI affiché : poolé sur tous les marchés du périmètre (configuration, ligue ou zone). Sous 50 paris cotés, le ROI est indicatif et non concluant.</p>
  <p class="foot">${FOOT}</p>`;
}

/* ---------- Cotes et calibration ---------- */

const ODDS_MARKET_ORDER = ['1x2', 'btts', 'half-time', 'over-under-1-5', 'over-under-2-5', 'over-under-3-5', 'half-full-time', 'correct-score'];
// Formats d'affichage des cotes : un seul bouton sur l'écran Cotes ouvre
// le dialogue de choix (liste des quatre formats).
const ODDS_FORMAT_OPTIONS = [['pct', 'Probabilité %'], ['decimal', 'Décimale'], ['fractional', 'Fractionnelle'], ['american', 'Américaine']];
function oddsFormatLabel() {
  const cur = state.prefs?.oddsFormat || 'pct';
  return (ODDS_FORMAT_OPTIONS.find(([v]) => v === cur) || ODDS_FORMAT_OPTIONS[0])[1];
}
export function oddsFormatDialogHtml() {
  return selectorListDialogHtml({
    title: 'Format des cotes',
    options: ODDS_FORMAT_OPTIONS,
    current: state.prefs?.oddsFormat || 'pct',
    action: 'odds-format',
    intro: 'Choisissez comment afficher les cotes : probabilité en %, cote décimale, fractionnelle ou américaine.',
  });
}

export function oddsLeagueMarketDialogHtml() {
  const current = ODDS_MARKET_ORDER.includes(state.oddsLeagueMarket) ? state.oddsLeagueMarket : '1x2';
  return selectorListDialogHtml({ title: 'Marché des ligues', options: ODDS_MARKET_ORDER.map((k) => [k, marketLabel(k)]), current, action: 'odds-league-market' });
}

export function oddsMouvMarketDialogHtml() {
  const keys = ODDS_MARKET_ORDER.filter((k) => state.odds?.mouvements_resultat?.par_marche?.[k]);
  const list = keys.length ? keys : ODDS_MARKET_ORDER;
  const current = list.includes(state.oddsMouvMarket) ? state.oddsMouvMarket : list[0];
  return selectorListDialogHtml({ title: 'Marché des mouvements et résultats', options: list.map((k) => [k, marketLabel(k)]), current, action: 'odds-mouv-market' });
}
const fmtPct1 = (v) => (isNumSafe(v) ? `${fmt1(v)} %` : '—');
const ppText = (v) => (isNumSafe(v) ? `${fmt1(v)} pt${Math.abs(+v) >= 2 ? 's' : ''}` : '—');
const ppSignedText = (v) => (isNumSafe(v) ? `${+v > 0 ? '+' : ''}${fmt1(v)} pt${Math.abs(+v) >= 2 ? 's' : ''}` : '—');

// Format d'affichage des cotes : probabilité % (défaut), décimale,
// fractionnelle ou américaine. La conversion depuis une probabilité
// utilise la cote équitable (100 ÷ probabilité), avant marge bookmaker.
function fractionFromDecimal(dec) {
  const x = +dec - 1;
  if (!(x > 0)) return '—';
  let bestP = 0; let bestQ = 1; let bestErr = Infinity;
  for (let q = 1; q <= 100; q += 1) {
    const p = Math.round(x * q);
    const err = Math.abs(p / q - x);
    if (err < bestErr) { bestErr = err; bestP = p; bestQ = q; }
  }
  let a = bestP; let b = bestQ;
  while (b) { const t = a % b; a = b; b = t; }
  const g = a || 1;
  return `${bestP / g}/${bestQ / g}`;
}

function fmtDecOdds(dec) {
  if (!isNumSafe(dec) || +dec <= 1) return '—';
  const f = state.prefs?.oddsFormat || 'pct';
  if (f === 'decimal') return (+dec).toFixed(2).replace('.', ',');
  if (f === 'fractional') return fractionFromDecimal(+dec);
  if (f === 'american') return +dec >= 2 ? `+${Math.round((+dec - 1) * 100)}` : `${Math.round(-100 / (+dec - 1))}`;
  return fmt1(dec);
}

function fmtProbOdds(pct) {
  if (!isNumSafe(pct) || +pct <= 0) return '—';
  if ((state.prefs?.oddsFormat || 'pct') === 'pct') return fmtPct1(pct);
  return fmtDecOdds(100 / +pct);
}

const MOUV_ETAT_LABELS = {
  hausse_forte: 'Hausse forte', hausse_faible: 'Hausse faible', stable: 'Stable',
  baisse_faible: 'Baisse faible', baisse_forte: 'Baisse forte',
};
const MOUV_ETAT_ORDER = ['hausse_forte', 'hausse_faible', 'stable', 'baisse_faible', 'baisse_forte'];

// « Hausse forte 58,2 % (366) · Stable 49,1 % (171) … » pour une variante.
function mouvChipsHtml(variant) {
  if (!variant) return '';
  return MOUV_ETAT_ORDER.filter((s) => variant[s])
    .map((s) => `${esc(t(MOUV_ETAT_LABELS[s]))} ${fmtPct1(variant[s].taux)} (${fmtInt(variant[s].n)})`)
    .join(' · ');
}

function mouvExempleHtml(ex) {
  const teams = ex.home && ex.away ? `${esc(ex.home)} – ${esc(ex.away)}` : esc(t('Match'));
  const date = ex.date ? `<span class="muted">${esc(isoDayLabel(ex.date))}</span>` : '';
  const delta = isNumSafe(ex.deltaPp)
    ? `<span class="delta ${+ex.deltaPp > 0 ? 'up' : +ex.deltaPp < 0 ? 'down' : ''}">${+ex.deltaPp > 0 ? '+' : ''}${fmt1(ex.deltaPp)} ${esc(t('pts'))}</span>`
    : '';
  const inner = `<span class="ex-teams">${teams}</span>${date}${delta}`;
  return ex.fixtureId ? `<a class="mouv-ex" href="${matchHref(ex.fixtureId)}">${inner}</a>` : `<span class="mouv-ex">${inner}</span>`;
}

function mouvExemplesHtml(exemples) {
  if (!exemples?.length) return '';
  return `<span class="mouv-exemples">${exemples.map(mouvExempleHtml).join('')}</span>`;
}

// Lignes par état de mouvement : effectif, probabilité annoncée vs
// ouverture, taux de confirmation réel, exemples de matchs.
function mouvResultRowsHtml(variant) {
  const rows = MOUV_ETAT_ORDER.filter((s) => variant?.[s]).map((s) => {
    const e = variant[s];
    return `<div class="grow-row" style="cursor:default"><span class="grow"><b>${esc(t(MOUV_ETAT_LABELS[s]))}</b>`
      + `<span class="muted">${plur(e.n, 'match joué', 'matchs joués')} · ${t('annoncé')} ${fmtProbOdds(e.proba_annoncee_moyenne_pct)} (${t('ouverture')} ${fmtProbOdds(e.proba_ouverture_moyenne_pct)})</span>`
      + `${e.exemples?.length ? `<span class="muted">${t('Exemples')}</span>${mouvExemplesHtml(e.exemples)}` : ''}</span>`
      + `<span class="mrow-metric"><b>${fmtPct1(e.taux)}</b><span class="muted">${t('favori confirmé')}</span></span></div>`;
  }).join('');
  return rows || `<p class="empty">${t('Aucun match joué avec un mouvement mesurable pour cette variante.')}</p>`;
}

function calibrationBucketsHtml(entry) {
  const buckets = entry?.buckets || [];
  if (!buckets.length) return '<p class="muted">Aucune tranche exploitable pour le moment.</p>';
  const width = (v) => (isNumSafe(v) ? Math.max(0, Math.min(100, +v)) : 0);
  return buckets.map((b) => `<div class="row-between"><span><b>${esc(b.tranche)} %</b> · ${plur(b.n, 'match', 'matchs')}</span><span class="muted">annoncé ${fmtProbOdds(b.annoncePct)} · observé ${fmtPct1(b.observePct)}</span><span class="calib-bar" aria-hidden="true"><i title="annoncé" style="width:${width(b.annoncePct)}%"></i><em title="observé" style="width:${width(b.observePct)}%"></em></span></div>`).join('');
}

function leagueOddsRows(rows) {
  return rows.map((r) => `<a class="grow-row" href="${leagueHref(r.ligue)}">
    <span class="grow"><b>${esc(r.ligue)}</b>
      <span class="muted">${plur(r.n, 'match', 'matchs')} · ouverture ${fmtPct1(r.ouverture_pct)} · mouvement signé ${ppSignedText(r.mouvement_moyen_pp)} · marge ${fmtPct1(r.marge_moyenne_pct)}</span>
      <span class="muted">Bookmakers ${isNumSafe(r.bookmakers_moyens) ? fmt1(r.bookmakers_moyens) : '—'} · dispersion ${ppText(r.dispersion_moyenne_pp)}</span>
    </span></a>`).join('');
}

function leagueCalibrationDetails(rows) {
  return rows.map((r) => `<details class="small-sample">
    <summary>${esc(r.ligue)} · ${plur(r.n, 'match', 'matchs')} · écart moyen ${ppText(r.ecart_moyen_pct)}</summary>
    <p class="muted">Favori confirmé ${fmtPct1(r.taux)} · Brier ${fmtBrier(r.brier)} · <a href="${leagueHref(r.ligue)}">Voir la fiche de la ligue</a></p>
    ${calibrationBucketsHtml(r)}
  </details>`).join('');
}

// Section « Cotes et calibration » de la fiche marché : reprend les chiffres
// de l’écran Cotes pour ce marché (aucun nouveau calcul). Les cotes sont
// chargées à la demande à l’ouverture de la fiche, comme sur #/cotes.
function marketOddsSectionHtml(key) {
  const head = '<section class="section"><h2>Cotes et calibration</h2>';
  if (state.oddsError) {
    return `${head}<p class="empty">Les cotes n’ont pas pu être chargées.</p><button type="button" class="btn" data-action="odds-retry">Réessayer</button></section>`;
  }
  const o = state.odds;
  if (!o) return `${head}<p class="empty" role="status" aria-live="polite">Chargement des cotes…</p></section>`;
  const m = o.cotes?.par_marche?.[key];
  const c = o.calibration?.par_marche?.[key];
  const mr = o.mouvements_resultat?.par_marche?.[key];
  if (!m && !c && !mr) return `${head}<p class="empty">Aucune cote observée pour ce marché pour le moment.</p></section>`;
  const rows = [];
  if (m) {
    rows.push(`<div class="grow-row"><span class="grow"><b>Mouvement moyen</b><span class="muted">${plur(m.n, 'match observé', 'matchs observés')} · ouverture connue ${fmtPct1(m.ouverture_pct)}</span></span><span class="mrow-metric"><b>${ppSignedText(m.mouvement_moyen_pp)}</b><span class="muted">signé · absolu ${ppText(m.mouvement_abs_moyen_pp)}</span></span></div>`);
    rows.push(`<div class="grow-row"><span class="grow"><b>Marge moyenne</b><span class="muted">Bookmakers ${isNumSafe(m.bookmakers_moyens) ? fmt1(m.bookmakers_moyens) : '—'} · dispersion ${ppText(m.dispersion_moyenne_pp)}</span></span><span class="mrow-metric"><b>${fmtPct1(m.marge_moyenne_pct)}</b><span class="muted">ce que garde le bookmaker</span></span></div>`);
    rows.push(`<div class="grow-row"><span class="grow"><b>Favori en hausse</b><span class="muted">Part des matchs où le favori a monté entre l’ouverture et le dernier relevé</span></span><span class="mrow-metric"><b>${m.hausse_pct != null ? fmtPct1(m.hausse_pct) : '—'}</b><span class="muted">en baisse ${m.baisse_pct != null ? fmtPct1(m.baisse_pct) : '—'}</span></span></div>`);
  }
  if (mr) {
    for (const [variantKey, variantLabel] of [['avant_coup_envoi', t('Avant coup d’envoi')], ['tous_releves', t('Tous relevés')]]) {
      const chips = mouvChipsHtml(mr[variantKey]);
      if (!chips) continue;
      const exemples = mouvExemplesHtml([...(mr[variantKey]?.hausse_forte?.exemples || []), ...(mr[variantKey]?.baisse_forte?.exemples || [])].slice(0, 3));
      rows.push(`<div class="grow-row" style="cursor:default"><span class="grow"><b>Mouvements et résultats — ${esc(variantLabel)}</b><span class="muted">${chips}</span>${exemples ? `<span class="muted">${t('Exemples')}</span>${exemples}` : ''}</span><span class="mrow-metric"><span class="muted">favori confirmé par état</span></span></div>`);
    }
  }
  const schemas = (state.detector?.candidats || [])
    .filter((x) => x.famille === 'cfg-mouv' && x.marche === key)
    .sort((a, b) => (b.n || 0) - (a.n || 0)).slice(0, 3);
  for (const x of schemas) {
    rows.push(`<a class="grow-row" href="${detectorHref(x.id)}"><span class="grow"><b>${esc(detectorTitle(x))}</b><span class="muted">${plur(x.n, 'match joué', 'matchs joués')} · ${t('validation')} ${fmtPct(x.tauxValidation)} · ${t('annoncé')} ${fmtProbOdds(x.probaAnnonceeValidationPct)}</span></span><span class="mrow-metric">${detectorStatusBadge(x.statut)}</span></a>`);
  }
  if (c) {
    rows.push(`<div class="grow-row"><span class="grow"><b>Calibration</b><span class="muted">${plur(c.n, 'match évaluable', 'matchs évaluables')} · favori confirmé ${fmtPct1(c.taux)} · Brier ${fmtBrier(c.brier)} · écart moyen ${ppText(c.ecart_moyen_pct)}</span>${calibrationBucketsHtml(c)}</span></div>`);
  }
  return `${head}
    <p class="note">Même lecture que l’écran Cotes : mouvement signé entre l’ouverture et le dernier relevé, marge gardée par le bookmaker, dispersion entre bookmakers, devenir des états de mouvement sur les matchs joués (avant coup d’envoi = prédictif ; tous relevés = descriptif), schémas du Détecteur stratifiés par mouvement de ce marché, puis calibration. La « clôture » est le dernier relevé collecté, pas une clôture réelle.</p>
    <div class="card-list">${rows.join('')}</div>
    <p class="note"><a href="#/cotes">Voir tous les marchés sur l’écran Cotes</a></p>
  </section>`;
}

// Section « Cotes et mouvements » de la fiche ligue : symétrique de la
// section marché, à partir des mêmes agrégats ligue × marché.
function leagueOddsSectionHtml(name) {
  const head = '<section class="section"><h2>Cotes et mouvements</h2>';
  if (state.oddsError) {
    return `${head}<p class="empty">Les cotes n’ont pas pu être chargées.</p><button type="button" class="btn" data-action="odds-retry">Réessayer</button></section>`;
  }
  const o = state.odds;
  if (!o) return `${head}<p class="empty" role="status" aria-live="polite">Chargement des cotes…</p></section>`;
  const byMarket = new Map((o.cotes?.par_ligue_marche || []).filter((r) => r.ligue === name).map((r) => [r.marche, r]));
  const mrByMarket = new Map((o.mouvements_resultat?.par_ligue_marche || []).filter((r) => r.ligue === name).map((r) => [r.marche, r]));
  const calibByMarket = new Map((o.calibration?.par_ligue_marche || []).filter((r) => r.ligue === name).map((r) => [r.marche, r]));
  const markets = ODDS_MARKET_ORDER.filter((k) => byMarket.has(k) || mrByMarket.has(k));
  if (!markets.length) return `${head}<p class="empty">Aucune cote observée pour cette ligue pour le moment.</p></section>`;
  const rows = markets.map((k) => {
    const m = byMarket.get(k);
    const mr = mrByMarket.get(k);
    const c = calibByMarket.get(k);
    const chips = mouvChipsHtml(mr?.avant_coup_envoi);
    return `<a class="grow-row" href="${marketHref(k)}"><span class="grow"><b>${esc(marketLabel(k))}</b>`
      + `<span class="muted">${m ? `${plur(m.n, 'match observé', 'matchs observés')} · mouvement signé ${ppSignedText(m.mouvement_moyen_pp)} · marge ${fmtPct1(m.marge_moyenne_pct)}` : ''}${c ? ` · calibration : écart moyen ${ppText(c.ecart_moyen_pct)}` : ''}</span>`
      + `${chips ? `<span class="muted">${t('Avant coup d’envoi')} : ${chips}</span>` : ''}</span>`
      + `<span class="mrow-metric"><span class="muted">Voir le marché →</span></span></a>`;
  }).join('');
  return `${head}
    <p class="note">Mêmes indicateurs que l’écran Cotes, pour cette ligue : mouvement signé du favori, marge du bookmaker, calibration et devenir des états de mouvement avant le coup d’envoi sur les matchs joués.</p>
    <div class="card-list">${rows}</div>
  </section>`;
}

export function renderOdds(data) {
  return `<div class="cotes-screen">${renderOddsBody(data)}</div>`;
}

function renderOddsBody(data) {
  const o = state.odds;
  const head = `<span class="kick">Cotes · Ce que dit le marché</span>
  ${pageHead('Cotes', 'Ce que les bookmakers annoncent : ouverture, mouvement, marge et dispersion. Puis la calibration : la probabilité annoncée correspond-elle à ce qui arrive ? Outil d’analyse statistique, 18+, aucun gain garanti.')}
  ${periodNote(data)}
  ${selectorButtonHtml('odds-format-dialog', 'Format des cotes', oddsFormatLabel())}`;
  if (state.oddsError) {
    return `${head}
    <div class="empty" role="status"><p>Les cotes n’ont pas pu être chargées.</p><p>Le reste de l’Observatoire reste consultable.</p><p><button type="button" class="btn btn-primary" data-action="odds-retry">Réessayer</button></p></div>
    <p class="foot">${FOOT}</p>`;
  }
  if (!o) {
    return `${head}
    <div class="empty" role="status" aria-live="polite"><p>Chargement des cotes…</p></div>
    <p class="foot">${FOOT}</p>`;
  }
  const cotes = o.cotes || {};
  const calib = o.calibration || {};
  const byMarket = cotes.par_marche || {};
  const marketKeys = ODDS_MARKET_ORDER.filter((k) => byMarket[k]);
  const marketRows = marketKeys.map((key) => {
    const m = byMarket[key];
    return `<a class="grow-row" href="${marketHref(key)}">
      <span class="grow"><b>${esc(marketLabel(key))}</b>
        <span class="muted">${plur(m.n, 'match observé', 'matchs observés')} · mouvement signé ${ppSignedText(m.mouvement_moyen_pp)} (absolu ${ppText(m.mouvement_abs_moyen_pp)}) · ouverture connue ${fmtPct1(m.ouverture_pct)}</span>
        <span class="muted">Marge moyenne ${fmtPct1(m.marge_moyenne_pct)} · ${m.hausse_pct != null ? `favori en hausse ${fmtPct1(m.hausse_pct)} · en baisse ${fmtPct1(m.baisse_pct)}` : 'mouvement non mesurable : ouverture absente'}</span>
      </span>
      <span class="mrow-metric"><b>${ppSignedText(m.mouvement_moyen_pp)}</b><small class="muted">mouvement signé</small></span>
    </a>`;
  }).join('');
  const leagueMarket = ODDS_MARKET_ORDER.includes(state.oddsLeagueMarket) ? state.oddsLeagueMarket : '1x2';
  const leagueRowsByMarket = (cotes.par_ligue_marche || []).filter((r) => r.marche === leagueMarket);
  const leagueRows = leagueRowsByMarket.length || leagueMarket !== '1x2' ? leagueRowsByMarket : (cotes.par_ligue || []);
  const leagueHead = leagueRows.slice(0, 15);
  const leagueRest = leagueRows.slice(15);
  const leaguesHtml = leagueRows.length
    ? `<div class="card-list">${leagueOddsRows(leagueHead)}</div>
      ${leagueRest.length ? `<details class="small-sample"><summary>${esc(t('Voir les {n} autres ligues', { n: fmtInt(leagueRest.length) }))}</summary><div class="card-list">${leagueOddsRows(leagueRest)}</div></details>` : ''}`
    : '<p class="empty">Aucune ligue n’atteint 20 matchs observés pour le moment.</p>';
  const calibMarketRows = ODDS_MARKET_ORDER.filter((k) => calib.par_marche?.[k]).map((key) => {
    const c = calib.par_marche[key];
    return `<a class="grow-row" href="${marketHref(key)}">
      <span class="grow"><b>${esc(marketLabel(key))}</b>
        <span class="muted">${plur(c.n, 'match évaluable', 'matchs évaluables')} · favori confirmé ${fmtPct1(c.taux)} · Brier ${fmtBrier(c.brier)} · écart moyen ${ppText(c.ecart_moyen_pct)}</span>
        ${calibrationBucketsHtml(c)}
      </span>
      <span class="mrow-metric"><span class="muted">Voir le marché →</span></span>
    </a>`;
  }).join('');
  const calibLeaguesByMarket = (calib.par_ligue_marche || []).filter((r) => r.marche === leagueMarket);
  const calibLeagues = calibLeaguesByMarket.length || leagueMarket !== '1x2' ? calibLeaguesByMarket : (calib.par_ligue || []);
  const calibLeagueHtml = calibLeagues.length
    ? `${leagueCalibrationDetails(calibLeagues.slice(0, 5))}
       ${calibLeagues.length > 5 ? `<details class="small-sample"><summary>${esc(t('Voir la calibration des {n} autres ligues', { n: fmtInt(calibLeagues.length - 5) }))}</summary>${leagueCalibrationDetails(calibLeagues.slice(5))}</details>` : ''}`
    : '<p class="empty">Aucune ligue n’atteint 20 matchs évaluables pour le moment.</p>';
  const oddsTab = state.oddsTab === 'calib' ? 'calib' : 'cotes';
  const m1 = byMarket['1x2'];
  const kpiStripHtml = `<div class="kpi-strip">
    <section><span class="kpi-label">Marchés observés</span><span class="kpi-value">${fmtInt(marketKeys.length)}</span><span class="muted">sur 8</span></section>
    <section><span class="kpi-label">Ligues ≥20 matchs</span><span class="kpi-value">${fmtInt(leagueRows.length)}</span><span class="muted">en ${esc(marketLabel(leagueMarket))}</span></section>
    <section><span class="kpi-label">Mouvement moyen 1X2</span><span class="kpi-value">${ppSignedText(m1?.mouvement_moyen_pp)}</span><span class="muted">signé · absolu ${ppText(m1?.mouvement_abs_moyen_pp)}</span></section>
    <section><span class="kpi-label">Marge moyenne 1X2</span><span class="kpi-value">${fmtPct1(m1?.marge_moyenne_pct)}</span><span class="muted">ce que garde le bookmaker</span></section>
  </div>`;
  const mouvMarketKeys = ODDS_MARKET_ORDER.filter((k) => o.mouvements_resultat?.par_marche?.[k]);
  const mouvMarketKey = mouvMarketKeys.includes(state.oddsMouvMarket) ? state.oddsMouvMarket : (mouvMarketKeys[0] || '1x2');
  const mouvVarianteKey = state.oddsMouvVariante === 'tous' ? 'tous_releves' : 'avant_coup_envoi';
  const mouvEntry = o.mouvements_resultat?.par_marche?.[mouvMarketKey];
  const mouvSectionHtml = `<section class="section">
    <h2>Mouvements et résultats</h2>
    <p class="note">Lecture : le favori (issue la plus probable au dernier relevé) est classé selon la variation de sa probabilité entre l’ouverture et le relevé retenu ; le taux affiché est la part des matchs joués et vérifiés où ce favori s’est imposé, comparée à la probabilité moyenne annoncée. « Avant coup d’envoi » ne garde que les relevés avant le coup d’envoi (variante prédictive) ; « Tous relevés » inclut aussi les relevés tardifs des collectes après match (variante descriptive). Touchez un exemple pour ouvrir la fiche du match et sa trajectoire. Les formats décimal, fractionnel et américain convertissent la probabilité annoncée moyenne (100 ÷ probabilité), avant la marge du bookmaker.</p>
    <div class="exp-grid" role="group" aria-label="${esc(t('Variante de mouvement'))}">${fcell('odds-mouv-variante', 'avant', t('Avant coup d’envoi'), state.oddsMouvVariante === 'tous' ? 'tous' : 'avant')}${fcell('odds-mouv-variante', 'tous', t('Tous relevés'), state.oddsMouvVariante === 'tous' ? 'tous' : 'avant')}</div>
    ${selectorButtonHtml('odds-mouv-market-dialog', 'Marché des mouvements et résultats', marketLabel(mouvMarketKey))}
    ${mouvEntry ? `<div class="card-list">${mouvResultRowsHtml(mouvEntry[mouvVarianteKey])}</div>` : '<p class="empty">Aucun résultat lié à un mouvement mesurable pour le moment.</p>'}
  </section>`;
  return `${head}
  ${kpiStripHtml}
  <div class="exp-grid" role="group" aria-label="${esc(t('Écran Cotes'))}">${fcell('odds-tab', 'cotes', 'Cotes', oddsTab)}${fcell('odds-tab', 'calib', 'Calibration', oddsTab)}</div>
  ${oddsTab === 'cotes' ? `
  <section class="section">
    <h2>Mouvements et marges par marché</h2>
    <p class="note">Ouverture connue : part des matchs où la cote d’ouverture est disponible. Mouvement signé : variation moyenne, en points de %, entre la probabilité d’ouverture du favori et son dernier relevé (positive = le favori a monté en moyenne) ; l’absolu est le même écart sans signe. Marge : ce que le bookmaker garde sur la somme des issues. Dispersion : écart entre ses bookmakers sur le favori. La « clôture » est le dernier relevé collecté, pas une clôture réelle.</p>
    ${marketRows ? `<div class="card-list">${marketRows}</div>` : '<p class="empty">Aucune cote exploitable pour le moment.</p>'}
  </section>
  ${mouvSectionHtml}
  ${upcomingHtml(data, t('Prochains matchs'))}
  <section class="section">
    <h2>Par ligue (${esc(marketLabel(leagueMarket))})</h2>
    ${selectorButtonHtml('odds-league-market-dialog', 'Marché des ligues', marketLabel(leagueMarket))}
    <p class="note">Mêmes indicateurs par marché, pour les ligues d’au moins 20 matchs observés. Touchez une ligue pour ouvrir sa fiche.</p>
    ${leaguesHtml}
  </section>` : ''}
  ${oddsTab === 'calib' ? `
  <section class="section">
    <h2>Calibration par marché</h2>
    <p class="note">Lecture : quand le marché annonce une probabilité dans la tranche affichée, le favori s’est imposé selon « observé ». Écart moyen : différence moyenne, en points, entre annoncé et observé (plus il est bas, plus le marché est bien réglé).</p>
    ${calibMarketRows ? `<div class="card-list">${calibMarketRows}</div>` : '<p class="empty">Aucune calibration disponible : les résultats vérifiés manquent encore.</p>'}
  </section>
  <section class="section">
    <h2>Calibration par ligue (${esc(marketLabel(leagueMarket))})</h2>
    <p class="note">Même lecture pour le championnat : probabilité annoncée sur le favori du marché sélectionné ci-dessus et part réelle de victoires du favori. Ligues d’au moins 20 matchs évaluables.</p>
    ${calibLeagueHtml}
  </section>` : ''}
  <p class="note">Les cotes sont des informations indicatives : aucun gain n’est garanti. Les chiffres décrivent ce que le marché annonçait et ce qui est arrivé, sans conseil de pari.</p>
  <p class="foot">${FOOT}</p>`;
}

/* ---------- Détecteur de schémas (direct) ---------- */

// Pages dédiées : une URL par schéma détecté et par motif de l’Accueil.
// Les identifiants sont encodés dans le chemin (le décodage est fait par
// parseRoute), jamais dans un état local.
export const detectorHref = (id) => `#/detecteur/${enc(id)}`;
export const motifId = (m) => `${m?.code || ''}||${m?.bande || ''}||${m?.mouvement || ''}`;
export const motifHref = (m) => `#/motif/${enc(motifId(m))}`;
const detectorIdFromMotif = (m) => (m.bande ? `cfg-band||${m.code}||${m.bande}`
  : m.mouvement ? `cfg-mouv||${m.code}||${m.mouvement}` : `cfg||${m.code}`);

const DETECTOR_FAMILY = Object.freeze({
  cfg: 'Configuration',
  'cfg-band': 'Configuration × bande du favori',
  'cfg-mouv': 'Configuration × mouvement du favori',
  'ligue-marche': 'Ligue × marché',
});
const BAND_TEXT = Object.freeze({ F1: 'moins de 45 %', F2: 'de 45 % à 60 %', F3: 'plus de 60 %' });
const ppSigned = (v) => (isNumSafe(v) ? `${+v > 0 ? '+' : ''}${fmt1(v)} pt${Math.abs(+v) >= 2 ? 's' : ''}` : '—');

function detectorStatusBadge(s) {
  return s === 'valide' ? '<span class="badge good">Validé</span>'
    : s === 'validation' ? '<span class="badge warn">En validation</span>'
    : s === 'declin' ? '<span class="badge bad">En déclin</span>'
    : '<span class="badge muted">Émergent</span>';
}

export function detectorTitle(c) {
  if (!c) return 'Schéma';
  return c.famille === 'ligue-marche'
    ? `${c.ligue} · ${marketLabel(c.marche)}`
    : `${signatureLabel(c.code)}${c.bande ? ` · bande ${c.bande}` : ''}${c.mouvement ? ` · ${MOVE_LABELS[c.mouvement] || c.mouvement}` : ''}`;
}

export function motifTitle(m) {
  if (!m) return 'Motif';
  return `${signatureLabel(m.code)}${m.bande ? ` · bande ${m.bande}` : ''}${m.mouvement ? ` · ${MOVE_LABELS[m.mouvement] || m.mouvement}` : ''}`;
}

function detectorFollow(scope) {
  return followHeadButtons(scope);
}

export function renderDetector(_data) {
  if (isDelayedAccess()) {
    return `${pageHead('Détecteur', 'La détection en direct est réservée aux abonnés Pro.')}
  ${proBlockHtml('Schémas détectés en direct, ROI de validation et nouveautés des matchs suivis.')}
  <p class="foot">${FOOT}</p>`;
  }
  const d = state.detector;
  const all = Array.isArray(d?.candidats) ? d.candidats : [];
  const rows = all.slice(0, 20);
  const rest = all.slice(20);
  const rowHtml = (c) => `<a class="grow-row" href="${detectorHref(c.id)}">
      <span class="grow"><b>${esc(detectorTitle(c))}</b><span class="muted">${plur(c.n, 'joué', 'joués')} · taux découverte ${fmtPct(c.tauxDecouverte)} · validation ${fmtPct(c.tauxValidation)} (${c.nValidation}) · écart calibration ${c.ecartCalibrationValidationPct != null ? `${c.ecartCalibrationValidationPct > 0 ? '+' : ''}${fmt1(c.ecartCalibrationValidationPct)} pts` : '—'} · cote moy. ${c.coteMoyenneValidation != null ? fmtDecOdds(c.coteMoyenneValidation) : '—'}</span>${serieSparkHtml(c.serie, 'Taux par semaine')}</span>
      <span class="mrow-metric"><b class="${c.roiValidationBorneBassePct > 0 ? 'good' : ''}">${fmtRoi(c.roiValidationPct)}</b>${detectorStatusBadge(c.statut)}${c.qValue != null ? `<span class="badge muted">${fmtQ(c.qValue)}</span>` : ''}</span>
    </a>`;
  return `${pageHead('Détecteur', 'Schémas détectés en direct dans les données collectées, scorés sur leur fenêtre de validation (40 % les plus récents, aux cotes relevées à la collecte). « Émergent » est provisoire : seul un statut Validé a passé la validation temporelle, la correction FDR et un ROI prudent positif. Touchez un schéma pour ouvrir sa page dédiée.')}
  ${d ? `<p class="note">${all.length} schéma(s) affiché(s) sur ${d.testsExplored ?? '—'} testé(s)${d.avertissement ? ` · ${esc(d.avertissement)}` : ''}</p>` : ''}
  ${!d
    ? (state.detectorError
      ? `<p class="empty">Le détecteur n’a pas pu être chargé.</p><button type="button" class="btn" data-action="detector-retry">Réessayer</button>`
      : '<p class="empty">Chargement des schémas détectés…</p>')
    : rows.length
      ? `<div class="card-list">${rows.map(rowHtml).join('')}</div>
        ${rest.length ? `<details class="small-sample"><summary>${esc(t('Voir les {n} autres schémas', { n: fmtInt(rest.length) }))}</summary><div class="card-list">${rest.map(rowHtml).join('')}</div></details>` : ''}`
      : '<p class="empty">Aucun schéma détecté pour le moment : les échantillons sont encore trop petits (minimum 30 matchs par schéma). La détection tourne en continu avec la collecte.</p>'}
  <p class="foot">${FOOT}</p>`;
}

// Page dédiée d’un schéma détecté : tous ses chiffres (découverte, validation,
// calibration, série hebdomadaire) et les liens vers ses parents logiques
// (configuration ou croisement Marché × Ligue). Aucun calcul nouveau.
export function renderDetectorDetail(_data, id) {
  if (isDelayedAccess()) {
    return `${pageHead('Détecteur', 'La détection en direct est réservée aux abonnés Pro.')}
  ${proBlockHtml('Schémas détectés en direct, ROI de validation et nouveautés des matchs suivis.')}
  <p class="foot">${FOOT}</p>`;
  }
  const d = state.detector;
  if (!d) {
    return `${backLink('#/detecteur')}
    ${state.detectorError
      ? '<div class="empty" role="status"><p>Le détecteur n’a pas pu être chargé.</p><p><button type="button" class="btn btn-primary" data-action="detector-retry">Réessayer</button></p></div>'
      : '<div class="empty" role="status" aria-live="polite"><p>Chargement des schémas détectés…</p></div>'}
    <p class="foot">${FOOT}</p>`;
  }
  const c = (d.candidats || []).find((x) => String(x.id) === String(id));
  if (!c) {
    return `${backLink('#/detecteur')}
    ${pageHead('Schéma introuvable', 'Ce schéma n’est plus dans la liste du détecteur : la détection suit les données collectées.')}
    <p><a class="btn" href="#/detecteur">← Voir le détecteur</a></p>
    <p class="foot">${FOOT}</p>`;
  }
  const isLm = c.famille === 'ligue-marche';
  const market = marketLabel(c.marche);
  const family = DETECTOR_FAMILY[c.famille] || 'Schéma';
  const band = BAND_TEXT[c.bande] || c.bande;
  const moveLabel = MOVE_LABELS[c.mouvement] || c.mouvement || '';
  const sub = c.famille === 'cfg-band'
    ? `Cette configuration, limitée aux matchs où le favori ${market} avait une probabilité de ${band}.`
    : c.famille === 'cfg-mouv'
      ? `Cette configuration, limitée aux matchs où le favori ${market} était en mouvement ${String(moveLabel).toLowerCase()} entre l’ouverture et le dernier relevé.`
      : isLm
        ? `Matchs de la ligue ${c.ligue} pour le marché ${market}.`
        : 'Matchs qui partagent cette configuration (Résultat 1X2, BTTS, mi-temps, profil de buts).';
  const keySentence = c.statut === 'valide'
    ? `Schéma validé : sur les ${plur(c.nValidation, 'match de validation', 'matchs de validation')}, le favori ${market} s’est imposé ${fmtPct(c.tauxValidation)} du temps (découverte ${fmtPct(c.tauxDecouverte)}).`
    : c.statut === 'declin'
      ? `Schéma en déclin : le taux de validation (${fmtPct(c.tauxValidation)}) est nettement plus bas que celui de la découverte (${fmtPct(c.tauxDecouverte)}).`
      : c.statut === 'validation'
        ? `Schéma en validation : le taux passe de ${fmtPct(c.tauxDecouverte)} (découverte) à ${fmtPct(c.tauxValidation)} (validation, ${plur(c.nValidation, 'match', 'matchs')}).`
        : `Schéma émergent : la validation repose encore sur ${plur(c.nValidation, 'match', 'matchs')} seulement. Statut provisoire.`;
  const roiBorne = isNumSafe(c.roiValidationBorneBassePct) ? fmtRoi(c.roiValidationBorneBassePct) : '—';
  const kpis = `<div class="kpi-strip">
    <section><span class="kpi-label">Taux de validation</span><span class="kpi-value">${fmtPct(c.tauxValidation)}</span><span class="muted">${plur(c.nValidation, 'match récent', 'matchs récents')}</span></section>
    <section><span class="kpi-label">Taux de découverte</span><span class="kpi-value">${fmtPct(c.tauxDecouverte)}</span><span class="muted">${plur(c.nDecouverte, 'match ancien', 'matchs anciens')}</span></section>
    <section><span class="kpi-label">ROI de validation</span><span class="kpi-value">${fmtRoi(c.roiValidationPct)}</span><span class="muted">borne basse IC95 ${roiBorne}</span></section>
    <section><span class="kpi-label">Matchs joués</span><span class="kpi-value">${fmtInt(c.n)}</span><span class="muted">${isNumSafe(c.hits) ? fmtInt(c.hits) : '—'} confirmations du favori ${esc(market)}</span></section>
  </div>`;
  const decVal = `<section class="section">
    <h2>Découverte et validation</h2>
    <p class="note">Les matchs sont triés par date : les 60 % les plus anciens servent à découvrir le schéma, les 40 % les plus récents à le vérifier. ${glossaryLink('Comprendre la validation', 'validation-temporelle')}</p>
    <div class="card-list">
      <div class="grow-row"><span class="grow"><b>Découverte</b><span class="muted">60 % les plus anciens · ${plur(c.nDecouverte, 'match', 'matchs')}</span></span><span class="mrow-metric"><b>${fmtPct(c.tauxDecouverte)}</b><span class="muted">ROI ${fmtRoi(c.roiDecouvertePct)}</span></span></div>
      <div class="grow-row"><span class="grow"><b>Validation</b><span class="muted">40 % les plus récents · ${plur(c.nValidation, 'match', 'matchs')}</span></span><span class="mrow-metric"><b>${fmtPct(c.tauxValidation)}</b><span class="muted">ROI ${fmtRoi(c.roiValidationPct)} · borne basse ${roiBorne}</span></span></div>
      <div class="grow-row"><span class="grow"><b>Calibration (validation)</b><span class="muted">Probabilité annoncée ${fmtProbOdds(c.probaAnnonceeValidationPct)} · observé ${fmtPct(c.tauxValidation)}</span></span><span class="mrow-metric"><b>${ppSigned(c.ecartCalibrationValidationPct)}</b><span class="muted">cote moy. ${isNumSafe(c.coteMoyenneValidation) ? fmtDecOdds(c.coteMoyenneValidation) : '—'}</span></span></div>
    </div>
  </section>`;
  const weeks = (c.serie || []).filter((b) => b && isNumSafe(b.taux));
  const weekRows = weeks.map((b) => `<div class="grow-row"><span class="grow"><b>Semaine du ${esc(isoDayLabel(b.debut))}</b><span class="muted">${plur(b.n, 'match', 'matchs')}${isNumSafe(b.hits) ? ` · ${fmtInt(b.hits)} confirmation${b.hits > 1 ? 's' : ''}` : ''}</span></span><span class="mrow-metric"><b>${fmtPct(b.taux)}</b></span></div>`).join('');
  const links = [];
  if (isLm) {
    links.push([marcheLigueHref(c.marche, c.ligue), `${c.ligue} · ${market}`, 'Croisement Marché × Ligue']);
    links.push([marketHref(c.marche), market, 'Fiche du marché']);
    links.push([leagueHref(c.ligue), c.ligue, 'Fiche de la ligue']);
  } else {
    if (c.code) links.push([configHref(c.code), signatureLabel(c.code), 'Fiche de la configuration']);
    links.push([marketHref(c.marche), market, 'Fiche du marché']);
  }
  links.push(['#/detecteur', 'Tous les schémas', 'Détecteur']);
  const linksHtml = `<div class="card-list">${links.map(([href, label, detail]) => `<a class="grow-row" href="${href}"><span class="grow"><b>${esc(label)}</b><span class="muted">${esc(detail)}</span></span><span class="mrow-metric"><span class="muted">Ouvrir →</span></span></a>`).join('')}</div>`;
  return `${backLink('#/detecteur')}
  <div class="detail-head">
    <div>
      <p class="eyebrow">Détecteur · ${esc(family)}</p>
      <h1 tabindex="-1"${isLm ? '' : ' class="cfg-title"'}>${isLm ? `${esc(c.ligue)} · ${esc(market)}` : signatureBlocksHtml(c.code)}</h1>
      <p class="page-sub">${esc(sub)}</p>
      <p>${detectorStatusBadge(c.statut)} ${sampleBadge(c.n)}${c.qValue != null ? ` <span class="badge muted">${fmtQ(c.qValue)}</span>` : ''}</p>
      ${isLm ? '' : signatureLegendHtml()}
    </div>
    ${detectorFollow(isLm ? { mk: c.marche, lg: c.ligue } : { cfg: c.code })}
  </div>
  <p class="match-key">${esc(keySentence)}</p>
  ${kpis}
  ${serieSparkHtml(c.serie, 'Taux par semaine')}
  ${periodNote(_data)}
  ${decVal}
  ${weeks.length ? `<details class="comptages"><summary>Détail par semaine (${weeks.length})</summary><div class="card-list">${weekRows}</div></details>` : ''}
  <section class="section"><h2>Voir aussi</h2>${linksHtml}</section>
  <p class="note">${esc(d.avertissement || 'Détection en direct : ROI calculé sur la fenêtre de validation (40 % les plus récents), pas aux cotes de clôture. Statut « émergent » = provisoire.')} ${glossaryLink('Comprendre les schémas', 'schema-detecte')}</p>
  <p class="foot">${FOOT}</p>`;
}

// Page dédiée d’un motif de l’Accueil : significativité (q, FDR), taux de
// référence, validation temporelle et accès à la configuration et au
// schéma correspondant du Détecteur. Données déjà chargées (patterns).
export function renderMotifDetail(data, id) {
  const p = data?.patterns || {};
  const motif = (p.motifs || []).find((m) => motifId(m) === String(id));
  if (!motif) {
    return `${backLink('#/')}
    ${pageHead('Motif introuvable', 'Ce motif n’est plus dans les données chargées ou n’a jamais été observé.')}
    <p><a class="btn" href="#/">← Retour à l’accueil</a></p>
    <p class="foot">${FOOT}</p>`;
  }
  const band = BAND_TEXT[motif.bande] || motif.bande;
  const moveLabel = MOVE_LABELS[motif.mouvement] || motif.mouvement || '';
  const sub = motif.bande
    ? `Configuration limitée aux matchs où le favori Résultat (1X2) avait une probabilité de ${band}.`
    : motif.mouvement
      ? `Configuration limitée aux matchs où le favori Résultat (1X2) était en mouvement ${String(moveLabel).toLowerCase()} entre l’ouverture et le dernier relevé.`
      : 'Matchs qui partagent cette configuration (Résultat 1X2, BTTS, mi-temps, profil de buts).';
  const ref = p.referenceTauxPct;
  const keySentence = motif.significant
    ? `Ce motif s’écarte du reste des matchs au-delà du hasard après correction FDR (${fmtQ(motif.qValue)}).`
    : `Ce motif n’est pas retenu : l’écart au reste des matchs peut être un simple hasard (${fmtQ(motif.qValue)}).`;
  const kpis = `<div class="kpi-strip">
    <section><span class="kpi-label">Taux de confirmation</span><span class="kpi-value">${fmtPct(motif.taux)}</span><span class="muted">${plur(motif.n, 'match joué', 'matchs joués')} · ${isNumSafe(motif.hits) ? fmtInt(motif.hits) : '—'} confirmation${motif.hits > 1 ? 's' : ''}</span></section>
    <section><span class="kpi-label">Taux de référence (tous matchs)</span><span class="kpi-value">${isNumSafe(ref) ? fmtPct(ref) : '—'}</span><span class="muted">1X2, tous matchs confondus</span></section>
    <section><span class="kpi-label">Validation</span><span class="kpi-value">${fmtPct(motif.tauxValidation)}</span><span class="muted">${plur(motif.nValidation, 'match récent', 'matchs récents')} · découverte ${fmtPct(motif.tauxDecouverte)} (${plur(motif.nDecouverte, 'match', 'matchs')})</span></section>
    <section><span class="kpi-label">q (FDR)</span><span class="kpi-value">${fmtQ(motif.qValue)}</span><span class="muted">${motif.significant ? 'Écart au-delà du hasard' : 'Écart non établi au-delà du hasard'}</span></section>
  </div>`;
  const links = [
    [configHref(motif.code), signatureLabel(motif.code), 'Fiche de la configuration'],
    [detectorHref(detectorIdFromMotif(motif)), 'Schéma en direct', 'Détecteur de schémas'],
    ['#/', 'Accueil', 'Résultats vérifiés'],
  ];
  const linksHtml = `<div class="card-list">${links.map(([href, label, detail]) => `<a class="grow-row" href="${href}"><span class="grow"><b>${esc(label)}</b><span class="muted">${esc(detail)}</span></span><span class="mrow-metric"><span class="muted">Ouvrir →</span></span></a>`).join('')}</div>`;
  return `${backLink('#/')}
  <div class="detail-head">
    <div>
      <p class="eyebrow">Motif · Configuration${motif.bande ? ' × bande du favori' : motif.mouvement ? ' × mouvement du favori' : ''}</p>
      <h1 tabindex="-1" class="cfg-title">${signatureBlocksHtml(motif.code)}</h1>
      <p class="page-sub">${esc(sub)}</p>
      <p>${motif.significant ? '<span class="badge good">Motif significatif</span>' : '<span class="badge muted">Motif non retenu</span>'} ${sampleBadge(motif.n)} <span class="badge muted">${fmtQ(motif.qValue)}</span></p>
      ${signatureLegendHtml()}
    </div>
    ${followHeadButtons({ cfg: motif.code })}
  </div>
  <p class="match-key">${esc(keySentence)}</p>
  ${kpis}
  <p class="note">Un motif = une configuration dont le taux de confirmation s’écarte du reste des matchs au-delà du hasard, après correction des comparaisons multiples (FDR). Minimum 100 matchs évaluables. ${glossaryLink('Comprendre les motifs', 'motif')}</p>
  ${periodNote(data)}
  <section class="section"><h2>Voir aussi</h2>${linksHtml}</section>
  <p class="note">Un motif décrit des résultats passés. Ce n’est pas une promesse de gain futur.</p>
  <p class="foot">${FOOT}</p>`;
}

/* ---------- Réglages ---------- */

export function glossaryHtml() {
  const rows = [
    ['Configuration', 'Groupe de matchs partageant la même signature. C’est l’unité d’analyse de l’Observatoire.'],
    ['Marché', 'L’un des huit marchés observés : Résultat (1X2), BTTS, Mi-temps, Plus/Moins de 1,5 / 2,5 / 3,5 buts, Mi-temps / fin et Score exact.'],
    ['Favori', 'Issue la plus probable d’un marché, d’après la probabilité consensuelle. Pour le Résultat (1X2), c’est ce favori qui est comparé au score final.'],
    ['Taux de confirmation', 'Part des matchs joués où le favori du marché Résultat (1X2) correspond au score final. Calculé uniquement sur les matchs évaluables (favori présent).'],
    ['IC95 / Fiabilité', 'Intervalle de confiance à 95 % du taux (méthode de Wilson). La borne basse sert au tri « Fiabilité » : un taux élevé sur peu de matchs a une borne basse faible et ne passe plus devant un taux solide sur beaucoup de matchs.'],
    ['Précision (Brier)', 'Erreur quadratique entre probabilités annoncées et issues réelles : plus elle est basse, plus les probabilités étaient justes. L’app affiche le Brier multiclasse quand il est calculable (toutes issues), sinon le Brier du favori — sans étiquette qualitative, car les échelles diffèrent selon les marchés.'],
    ['ROI simulé', 'Simulation à mise fixe de 1 unité sur les résultats passés, sur cotes de clôture à défaut de cote enregistrée. Affiché dès qu’il est calculable, mais neutralisé et marqué non concluant sous 50 paris cotés. Ce n’est pas un gain garanti.'],
    ['Meilleur marché', 'Marché au ROI simulé le plus élevé du périmètre affiché (configuration, ligue, zone), parmi les 8 marchés testés. C’est un choix du meilleur résultat après coup : il reste indicatif et n’est pas mis en avant sous 50 paris cotés.'],
    ['Signature', 'Combinaison des favoris de 4 blocs : Résultat (1/X/2), BTTS (Oui/Non), Mi-temps (1/X/2) et profil de buts (G1 à G4). « ? » = bloc non observé sur ce match.'],
    ['Marge', 'Regroupement défini par 1 à 3 blocs connus de la signature, les autres restant libres (« * » : tous les matchs, quel que soit ce bloc). Plus large qu’une configuration, moins précis.'],
    ['Profil de buts (G1–G4)', 'Direction favorite des lignes Plus/Moins de 1,5, 2,5 et 3,5 buts. G1 = moins de partout, G4 = plus de partout.'],
    ['Couverture', 'Part des matchs d’une configuration pour lesquels les huit marchés sont observés ; se lit aussi marché par marché.'],
    ['Relevé (snapshot)', 'État des cotes d’un match à un passage de collecte. L’historique des relevés permet de suivre l’évolution des probabilités entre l’ouverture et la clôture (onglet Mouvements).'],
    ['Convergences', 'Sur un match, nombre de marchés où tous les bookmakers désignent le même favori (lecture des marchés, fiche match).'],
    ['Cote d’ouverture', 'Première cote relevée pour un match. La « clôture » affichée est le dernier relevé collecté, pas une clôture réelle.'],
    ['Probabilité implicite', 'Probabilité d’une issue déduite des cotes du marché (100 divisé par la cote), marge du bookmaker incluse. Sur la fiche match, elle est lue au dernier relevé.'],
    ['Mouvement', 'Écart, en points de %, entre la probabilité d’ouverture du favori et son dernier relevé. Signé : +2 points veut dire que le favori a monté de 2 points en moyenne ; l’absolu est le même écart sans signe.'],
    ['État de mouvement du favori', 'Classement de cette variation : hausse forte/faible, stable, baisse faible/forte. L’écran Cotes montre, pour chaque état, la part des matchs et le taux réel de confirmation du favori.'],
    ['Avant coup d’envoi', 'Variante prédictive du mouvement : seuls les relevés situés avant le coup d’envoi sont gardés. La variante « tous relevés » inclut aussi les relevés tardifs des collectes après match (descriptive).'],
    ['Marge bookmaker', 'Ce que le bookmaker garde : somme des probabilités implicites de toutes les issues, moins 100. Une marge de 5 % veut dire que la somme des cotes vaut 105 %.'],
    ['Dispersion', 'Écart, en points de %, entre la probabilité la plus haute et la plus basse donnée par les bookmakers sur une même issue. Plus elle est haute, plus les bookmakers ne sont pas d’accord.'],
    ['Calibration', 'Compare la probabilité annoncée par le marché à la fréquence réelle : quand le marché dit 70 %, le favori s’impose-t-il 70 % du temps ? L’écart moyen résume cette différence en points.'],
    ['Zone', 'Regroupement géographique des ligues par préfixe avant « : » (ex. « FRANCE » pour « FRANCE: Ligue 1 »). Une ligue sans préfixe est sa propre zone.'],
    ['Motif', 'Configuration dont le taux de confirmation s’écarte du reste des matchs au-delà du hasard, après correction des comparaisons multiples (FDR). Minimum 100 matchs évaluables.'],
    ['Schéma détecté', 'Piste détectée en direct dans les données : une configuration, une configuration limitée à une bande ou à un mouvement du favori, ou un marché d’une ligue. Chaque schéma a sa page dédiée avec ses chiffres de découverte et de validation.'],
    ['Validation temporelle', 'Découpage des matchs d’un schéma en deux : découverte sur les 60 % les plus anciens, validation sur les 40 % les plus récents. Un schéma n’est retenu que si le taux de validation confirme celui de la découverte.'],
    ['Bande du favori (F1–F3)', 'Force du favori Résultat (1X2) selon sa probabilité : F1 moins de 45 %, F2 de 45 % à 60 %, F3 plus de 60 %.'],
    ['Statut d’un schéma', 'Émergent : échantillon de validation encore trop petit (statut provisoire). En validation : assez de matchs de validation, conditions pas toutes réunies. Validé : validation temporelle, correction FDR et ROI prudent positif. En déclin : taux de validation en baisse de plus de 20 points face à la découverte.'],
    ['Petit échantillon', 'Moins de 20 matchs joués évaluables : le taux peut varier fortement d’un match à l’autre. À interpréter avec prudence.'],
    ['Tendance à confirmer', 'De 20 à 99 matchs joués évaluables : au-dessus du petit échantillon, sous le seuil exploitable — un signal à confirmer, pas une recommandation.'],
    ['Échantillon exploitable', 'Au moins 100 matchs joués évaluables : les classements peuvent être lus comme des tendances établies, toujours sans garantie de gain.'],
    ['Confirmé / Infirmé', 'Issue du favori Résultat (1X2) après le score final. « Non évaluable » = favori absent ou score manquant : le match ne pèse pas dans le taux.'],
  ];
  return `<h2>Comprendre les chiffres</h2>${rows.map(([t, d]) => `<div class="gloss-row" id="gloss-${termSlug(t)}" tabindex="-1"><b>${esc(t)}</b><p class="muted">${esc(d)}</p></div>`).join('')}<p class="foot">${FOOT}</p>`;
}

function adminPromoHtml() {
  const codes = Array.isArray(state.adminPromoCodes) ? state.adminPromoCodes : null;
  const rows = codes === null
    ? '<p class="muted">Chargement des codes promo…</p>'
    : (codes.length ? codes.map((c) => {
      const label = c.type === 'percent' ? `−${c.value} %` : `${c.value} jours offerts`;
      const uses = c.maxUses > 0 ? `${c.uses}/${c.maxUses}` : `${c.uses}/∞`;
      const exp = c.expiresAt ? ` · expire le ${esc(String(c.expiresAt).slice(0, 10))}` : '';
      const action = c.status === 'active'
        ? `<button type="button" class="btn" data-action="admin-promo-disable" data-value="${esc(c.code)}">Désactiver</button>`
        : '<span class="muted">Désactivé</span>';
      return `<div class="row-between"><span><b>${esc(c.code)}</b> — ${esc(label)} · ${esc(uses)} utilisation(s)${exp}</span>${action}</div>`;
    }).join('') : '<p class="muted">Aucun code promo pour le moment.</p>');
  const draft = state.adminPromoDraft || {};
  return `<h3>Codes promo</h3>
  <div class="row-between"><label for="promo-admin-code">Code</label><input id="promo-admin-code" class="admin-input" type="text" autocomplete="off" spellcheck="false" placeholder="BIENVENUE20" value="${esc(draft.code || '')}"></div>
  <div class="row-between"><label for="promo-admin-type">Type</label><select id="promo-admin-type" class="admin-input"><option value="percent"${draft.type === 'free_days' ? '' : ' selected'}>Réduction (%)</option><option value="free_days"${draft.type === 'free_days' ? ' selected' : ''}>Jours gratuits</option></select></div>
  <div class="row-between"><label for="promo-admin-value">Valeur (% ou jours)</label><input id="promo-admin-value" class="admin-input" type="number" min="1" step="1" placeholder="20" value="${esc(draft.value ?? '')}"></div>
  <div class="row-between"><label for="promo-admin-max">Plafond global (0 = illimité)</label><input id="promo-admin-max" class="admin-input" type="number" min="0" step="1" value="${esc(draft.maxUses ?? 0)}"></div>
  <div class="row-between"><label for="promo-admin-expires">Expiration (optionnel)</label><input id="promo-admin-expires" class="admin-input" type="date" value="${esc(draft.expiresAt || '')}"></div>
  <div class="chip-row"><button type="button" class="btn btn-primary" data-action="admin-promo-create" ${state.adminBusy ? 'disabled' : ''}>Créer le code</button></div>
  ${rows}`;
}
function adminAffiliatesHtml() {
  const list = Array.isArray(state.adminAffiliates) ? state.adminAffiliates : null;
  if (list === null) return '<h3>Affiliations</h3><p class="muted">Chargement…</p>';
  if (!list.length) return '<h3>Affiliations</h3><p class="muted">Aucune affiliation pour le moment.</p>';
  const rows = list.map((a) => {
    const pending = (Number(a.pendingStars) || 0) + (Number(a.pendingUsd) || 0);
    const btn = pending > 0
      ? `<button type="button" class="btn btn-primary" data-action="admin-affiliate-settle" data-value="${esc(a.affiliateId)}">Solder</button>`
      : '<span class="muted">Soldé</span>';
    return `<div class="row-between"><span><b>${esc(a.code || a.affiliateId)}</b> · ${fmtInt(a.filleuls || 0)} filleul(s) · en attente : ${fmtInt(a.pendingStars || 0)} Stars / ${fmtUsd(a.pendingUsd || 0)} · versées : ${fmtInt(a.paidStars || 0)} Stars / ${fmtUsd(a.paidUsd || 0)}</span>${btn}</div>`;
  }).join('');
  return `<h3>Affiliations — commissions 20 % (180 jours)</h3>${rows}`;
}
function adminPanelHtml() {
  const info = state.adminInfo;
  if (info?.isAdmin) {
    const ov = state.adminOverview;
    const src = ov?.source || {};
    const tiles = ov
      ? [
          ['État', src.active ? 'Actif' : 'Désactivé'],
          ['Dernier statut HTTP', src.lastStatus ?? 'aucun appel'],
          ['Appels (isolate courant)', fmtInt(src.calls ?? '—')],
          ['Blocage jusqu’à', src.blockedUntil || 'Aucun'],
          ['Géo', `${esc(src.geo || '—')}${src.subdivision ? ` · subdivision ${esc(src.subdivision)}` : ''}`],
          ['Délai entre appels', src.delayMs != null ? `${src.delayMs} ms` : '—'],
        ]
      : [];
    return `<div>
    ${ov
      ? `<div class="kpis kpis-3">${tiles.map(([l, v]) => `<div class="kpi"><span class="kpi-label">${esc(l)}</span><b>${v}</b></div>`).join('')}</div>
        <p class="muted">Détail réservé à l’administration : statut de la source de collecte, hors de la vue des utilisateurs.</p>
        <div class="row-between"><label for="admin-date">Date à collecter</label>
          <input id="admin-date" name="admin-date" class="admin-input" type="date" aria-label="${esc(t('Date à collecter'))}" value="${esc(state.adminDate || '')}"></div>
        <div class="chip-row">
          <button type="button" class="btn btn-primary" data-action="admin-collect" ${state.adminBusy ? 'disabled' : ''}>${state.adminBusy ? 'Collecte en cours…' : 'Lancer une collecte (un lot)'}</button>
          <button type="button" class="btn" data-action="admin-reload" ${state.adminBusy ? 'disabled' : ''}>Actualiser</button>
          <button type="button" class="btn" data-action="admin-logout">Se déconnecter (admin)</button>
        </div>`
      : `<p class="muted">Chargement du diagnostic…</p><button type="button" class="btn" data-action="admin-reload">Actualiser</button>`}
    ${adminPromoHtml()}
    ${adminAffiliatesHtml()}
  </div>`;
  }
  const configured = info?.admin_configured !== false;
  return `<div>
    <p class="muted">Diagnostic de la collecte et déclenchement manuel, réservés à l’administrateur.</p>
    <form id="admin-login-form" novalidate>
      <div class="row-between"><label for="admin-passcode">Code administrateur</label>
        <input id="admin-passcode" name="admin-passcode" class="admin-input" type="password" spellcheck="false" aria-label="${esc(t('Code administrateur'))}" autocomplete="current-password" value="${esc(state.adminPasscodeDraft || '')}"${state.adminError ? ' aria-invalid="true" aria-describedby="admin-passcode-error"' : ''}></div>
      ${state.adminError ? `<p class="error-text" id="admin-passcode-error" role="alert">${esc(state.adminError)}</p>` : ''}
      <button type="submit" class="btn" data-action="admin-login" ${state.adminBusy ? 'disabled' : ''}>${state.adminBusy ? 'Connexion…' : configured ? 'Se connecter' : 'Initialiser l’accès admin'}</button>
    </form>
    ${configured ? '' : '<p class="note">Aucun accès administrateur configuré : le premier code saisi (8 caractères minimum) l’initialisera.</p>'}
  </div>`;
}

// Page dédiée #/admin : jamais liée depuis l'interface publique
// (accès par URL directe uniquement), jamais verrouillée par
// l'abonnement Pro (rendue avant le contrôle dans renderPage).
// Le panneau reste protégé par le code administrateur côté serveur.
export function renderAdminPage() {
  return `<span class="kick">Administration</span>
  ${pageHead('Administration', 'Diagnostic de la collecte et déclenchement manuel, réservés à l’administrateur.')}
  <section class="sx">${adminPanelHtml()}</section>
  <p class="foot"><a href="#/espace">← Retour au Profil</a></p>`;
}

export function renderAlerts(data) {
  if (isDelayedAccess()) {
    return `${pageHead('Suivis et alertes', 'Les alertes Telegram sont réservées aux abonnés Pro.')}
  ${proBlockHtml('Alertes Telegram, suivis et temps réel des matchs.')}
  <p class="foot">${FOOT}</p>`;
  }
  const a = state.alertsInfo;
  return `${pageHead('Suivis et alertes', 'Recevez les nouveautés de vos suivis sur Telegram.')}
  <section class="sx">
    <h2>Alertes Telegram</h2><div>
    ${a == null
      ? (state.alertsError
        ? `<p class="muted">Le statut des alertes n’a pas pu être chargé (réseau ou serveur). Vos suivis locaux ne sont pas affectés.</p><button type="button" class="btn" data-action="alerts-reload">Réessayer</button>`
        : state._alertsTried
          ? `<p class="muted">Les alertes s’activent dans la Mini App Telegram — ce navigateur ne peut pas lier le chat.</p><div class="alert-steps"><ol><li aria-current="step">Ouvrir le bot <a class="btn btn-small" href="${TELEGRAM_BOT_ALERTS_URL}" target="_blank" rel="noopener">Ouvrir le bot Telegram</a> — le lien envoie /alertes et lie votre chat</li><li>Ouvrir Truevalue depuis Telegram</li><li>Revenir ici : le statut se met à jour tout seul</li></ol></div>`
          : `<p class="muted">Statut des alertes non chargé.</p><button type="button" class="btn" data-action="alerts-reload">Charger le statut</button>`)
      : `<p>${a.actif ? '<span class="badge good">Activées</span>' : '<span class="badge muted">Désactivées</span>'}</p>
      ${a.chat_id_connu === false
        ? `<div class="alert-steps"><p><b>Pour recevoir les alertes de vos suivis :</b></p><ol>
          <li aria-current="step">Ouvrir le bot <a class="btn btn-small" href="${TELEGRAM_BOT_ALERTS_URL}" target="_blank" rel="noopener">Lier mon chat Telegram</a> — le lien envoie /alertes automatiquement</li>
          <li>Revenir ici : le statut se met à jour tout seul</li>
        </ol></div>`
        : ''}
      ${a.chat_id_connu === false && !a.actif
        ? '<button type="button" class="btn" disabled>Activer les alertes</button><p class="muted">L’activation se fait via le bouton du bot ci-dessus ; le statut se met à jour au retour.</p>'
        : `<button type="button" class="btn ${a.actif ? '' : 'btn-primary'}" data-action="alerts-toggle">${a.actif ? 'Désactiver les alertes' : 'Activer les alertes'}</button>`}
      <button type="button" class="btn" data-action="alerts-reload">Actualiser le statut</button>
      ${a.actif && a.chat_id_connu !== false ? '<button type="button" class="btn" data-action="alerts-test">Envoyer un message test</button>' : ''}
      ${a.dernier_envoi?.at ? `<p class="muted">Dernier envoi : ${esc(dayLabel(Date.parse(a.dernier_envoi.at)) || '')} ${esc(timeLabel(Date.parse(a.dernier_envoi.at)) || '')}</p>` : ''}
      ${!state.follows.length ? '<p class="note">Aucun suivi pour le moment : même activées, les alertes ne partiront pas. Ajoutez un suivi (configuration, marché, ligue ou zone) pour recevoir ses nouveautés.</p>' : ''}
      <p class="muted">Alertes sur les nouveautés de vos suivis uniquement (configuration, marché ou ligue), dans la limite fixée ci-dessous.</p>
      <div class="row-between"><span>Plafond par jour</span>
        <span class="chips">${chip('alerts-cap', '5', '5', String(a.regles?.dailyCap ?? state.prefs.cap))}${chip('alerts-cap', '10', '10', String(a.regles?.dailyCap ?? state.prefs.cap))}</span></div>
      <p class="muted">Au maximum, par jour.</p>
      <div class="row-between"><span>Heures calmes (22 h – 8 h)</span>
        <span class="quiet-state"><span class="muted">${(a.regles?.quietHours ?? state.prefs.quiet) ? 'Activées' : 'Désactivées'}</span><button type="button" class="switch ${(a.regles?.quietHours ?? state.prefs.quiet) ? 'on' : ''}" data-action="alerts-quiet" role="switch" aria-checked="${a.regles?.quietHours ?? state.prefs.quiet}" aria-label="${esc(t('Heures calmes'))}"></button></span></div>`}
    </div></section>
  ${renderFollows(data, true)}
  <p class="foot">${FOOT}</p>`;
}

const LANG_OPTIONS = [['auto', 'Auto'], ['en', 'English'], ['fr', 'Français'], ['ru', 'Русский'], ['es', 'Español']];
const THEME_OPTIONS = [['auto', 'Automatique'], ['light', 'Clair'], ['dark', 'Sombre']];
const currentOptionLabel = (options, value, fallback) => (options.find(([v]) => v === value) || [fallback, fallback])[1];

export function langDialogHtml() {
  return selectorListDialogHtml({ title: 'Langue', options: LANG_OPTIONS, current: state.prefs.lang || 'auto', action: 'lang' });
}

export function themeDialogHtml() {
  return selectorListDialogHtml({ title: 'Apparence', options: THEME_OPTIONS, current: state.prefs.theme || 'auto', action: 'theme' });
}

export function renderSettings(embedded = false) {
  return `${embedded ? '' : pageHead('Réglages', 'Apparence et informations.')}
  <section class="sx">
    <h2>Langue</h2><div>
    ${selectorButtonHtml('lang-dialog', 'Langue', currentOptionLabel(LANG_OPTIONS, state.prefs.lang || 'auto', 'Auto'))}
    </div></section>
  <section class="sx">
    <h2>Apparence</h2><div>
    ${selectorButtonHtml('theme-dialog', 'Apparence', currentOptionLabel(THEME_OPTIONS, state.prefs.theme || 'auto', 'Automatique'))}
    </div>
  </section>
  <section class="sx">
    <h2>Aide et informations</h2><div>
    <div class="link-list">
      <button type="button" class="link-row" data-action="glossary">Comprendre les chiffres <span aria-hidden="true">›</span></button>
      <a class="link-row" href="/about">À propos <span aria-hidden="true">›</span></a>
      <a class="link-row" href="/contact">Contact <span aria-hidden="true">›</span></a>
      <a class="link-row" href="/privacy">Confidentialité <span aria-hidden="true">›</span></a>
      <a class="link-row" href="/terms">CGU <span aria-hidden="true">›</span></a>
    </div>
    </div></section>
  <section class="panel panel-danger">
    <h2>Mes données</h2>
    <p class="muted">Supprime sur cet appareil : vos suivis et votre thème (retour au mode automatique). Votre langue est conservée.</p>
    ${state.confirmClear
      ? `<p class="alert alert-bad">Confirmer la suppression ?</p><div class="chip-row"><button type="button" class="btn btn-danger-solid" data-action="clear-confirm">Oui, tout supprimer</button><button type="button" class="btn" data-action="clear-cancel">Annuler</button></div>`
      : `<button type="button" class="btn btn-danger" data-action="clear-start">Supprimer mes données locales</button>`}
  </section>
  ${embedded ? '' : `<p class="foot">${FOOT}</p>`}`;
}

export function renderEspace(data) {
  if (isDelayedAccess()) {
    return `<span class="kick">Profil · Vos suivis</span>
  ${pageHead('Profil', 'Vos suivis, votre langue et l’administration — tout au même endroit.')}
  ${proSpaceHtml()}
  ${proBlockHtml('Les suivis, les alertes Telegram et le temps réel des matchs sont réservés aux abonnés Pro.')}
  ${renderSettings(true)}`;
  }
  return `<span class="kick">Profil · Vos suivis</span>
  ${pageHead('Profil', 'Vos suivis, votre langue et l’administration — tout au même endroit.')}
  ${proSpaceHtml()}
  ${renderFollows(data, true)}
  ${renderSettings(true)}`;
}
