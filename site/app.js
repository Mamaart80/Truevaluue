// Point d'entrée de la nouvelle interface (Observatoire uniquement).
// Navigation par ancres (#/...) : chaque écran est une URL partageable,
// le bouton retour du navigateur fonctionne.

import { state, saveFollows, savePrefs, applyTheme, isDelayedAccess } from './modules/state.js';
import { api, authenticateTelegram, getAdminToken, getToken } from './modules/api.js';
import {
  loadObservatoire, saveFollowDraft, syncFollows, loadMatchesPage, loadFollowPage, loadMarges, loadOdds, loadDetector, marketLabel, followTitle,
  crossMatchesParams, crossPageKey, importServerFollows, DATA_TTL_MS,
} from './modules/core.js';
import { toast, openDialog, closeDialog, dialogOpen, initKeyboard } from './modules/ui.js';
import { currentLang, locale, setLang, translateHtml, translateText, t } from './modules/i18n.js';
import {
  renderHome, renderConfigurationDetail, renderMarginalDetail, renderCrossDetail, renderMarketDetail, renderLeagueDetail,
  renderMatchDetail, renderEspace, renderAlerts, renderExplorer, renderZoneDetail, renderOdds, renderDetector,
  renderDetectorDetail, renderMotifDetail, detectorTitle, motifId, motifTitle,
  publicDelayBannerHtml, renderAdminPage, TELEGRAM_APP_URL, TELEGRAM_BOT_ALERTS_URL,
  glossaryHtml, loadingHtml, errorHtml, notFoundHtml,
  explorerListHtml, followDialogHtml, oddsFormatDialogHtml,
  expGroupDialogHtml, expSortDialogHtml, expMinDialogHtml,
  oddsLeagueMarketDialogHtml, oddsMouvMarketDialogHtml, langDialogHtml, themeDialogHtml,
} from './modules/views.js';

// Quatre onglets : Accueil (résultats), Cotes (ce que dit le marché),
// Explorer (registre complet) et Détecteur (schémas en direct). Les suivis
// et alertes (#/alertes) restent accessibles par la cloche en haut à
// droite, le Profil (#/espace) par l'icône profil.
const NAV = Object.freeze([
  ['home', 'Accueil', '#/', '<path d="M9 3h6M10 3v6L4 19a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 7h6a1.5 1.5 0 0 1 1.5 1.5V12"/>'],
  ['cotes', 'Cotes', '#/cotes', '<path d="M4 19V5M4 19h16M8 15l4-5 3 3 4-6"/>'],
  ['explorer', 'Explorer', '#/explorer', '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5-2z"/>'],
  ['detecteur', 'Détecteur', '#/detecteur', '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2"/><path d="M12 12 16.5 7.5"/>'],
]);

const TITLES = {
  home: 'Truevalue — Accueil',
  espace: 'Profil — Observatoire',
  alertes: 'Alertes — Observatoire',
  cotes: 'Cotes — Observatoire',
  detecteur: 'Détecteur — Observatoire',
  explorer: 'Explorer — Observatoire',
  zone: 'Zone — Observatoire',
  configuration: 'Configuration — Observatoire',
  marge: 'Configuration marginale — Observatoire',
  croisement: 'Croisement — Observatoire',
  marche: 'Marché — Observatoire',
  ligue: 'Ligue — Observatoire',
  match: 'Match — Observatoire',
  motif: 'Motif — Observatoire',
  admin: 'Administration — Observatoire',
  introuvable: 'Introuvable — Observatoire',
};

// Titre propre par fiche (entité comprise quand elle est connue).
function titleFor(name, param, data, route = null) {
  const fallback = TITLES[name] || TITLES.home;
  if (!data) return fallback;
  if (name === 'marge' && param) return `${param} — Configuration marginale`;
  if (name === 'croisement' && route?.crossType) {
    const { crossType, crossA, crossB } = route;
    if (crossType === 'config-ligue') return `${crossA} × ${crossB} — Truevalue`;
    if (crossType === 'config-marche') return `${crossA} × ${marketLabel(crossB)} — Truevalue`;
    if (crossType === 'marche-ligue') return `${marketLabel(crossA)} × ${crossB} — Truevalue`;
    if (crossType === 'zone-marche') return `${crossA} × ${marketLabel(crossB)} — Truevalue`;
    return fallback;
  }
  if (name === 'configuration' && param) return `${param} — Truevalue`;
  if (name === 'marche' && param) {
    // Nom fixe du marché (jamais la direction Plus/Moins, qui depend du favori).
    const m = data.markets.find((x) => x.key === param);
    return m ? `${marketLabel(param)} — Truevalue` : fallback;
  }
  if (name === 'ligue' && param) return `${param} — Truevalue`;
  if (name === 'zone' && param) return `${param} — Observatoire`;
  if (name === 'match' && param) {
    const m = data.matches.find((x) => x.id === param);
    return m ? `${m.home} – ${m.away} — Truevalue` : fallback;
  }
  if (name === 'motif' && param) {
    const m = (data.patterns?.motifs || []).find((x) => motifId(x) === param);
    return m ? `${motifTitle(m)} — Motif` : fallback;
  }
  if (name === 'detecteur' && param) {
    const c = (state.detector?.candidats || []).find((x) => String(x.id) === String(param));
    return c ? `${detectorTitle(c)} — Détecteur` : 'Détecteur — Observatoire';
  }
  return fallback;
}

function parseRoute() {
  // Lancement Mini App Telegram : le client ajoute tgWebAppData,
  // tgWebAppVersion, tgWebAppPlatform… au fragment. Ces paramètres ne
  // sont pas une route : sans ce filtre, toute ouverture depuis
  // Telegram tombait sur la page Introuvable.
  const raw = String(location.hash || '#/').replace(/^#\/?/, '')
    .split('&').filter((part) => !/^tgWebApp\w*=/.test(part)).join('&');
  const [pathPart, queryPart] = raw.split('?');
  const [head, ...rest] = pathPart.split('/');
  const param = rest.length ? decodeURIComponent(rest.join('/')) : null;
  let query = {};
  try { query = Object.fromEntries(new URLSearchParams(queryPart || '')); } catch { query = {}; }
  const pick = (v, allowed) => (allowed.includes(v) ? v : null);
  // Les anciennes routes (configurations, marches, ligues, explorer,
  // suivis, reglages) restent acceptées comme alias des trois ecrans.
  const aliases = {
    '': 'home', configuration: 'configuration', marge: 'marge', marche: 'marche', ligue: 'ligue',
    cotes: 'cotes', detecteur: 'detecteur', match: 'match', espace: 'espace', alertes: 'alertes', explorer: 'explorer', matchs: 'home', zone: 'zone',
    motif: 'motif', admin: 'admin',
    configurations: 'explorer', marches: 'explorer', ligues: 'explorer',
    suivis: 'espace', reglages: 'espace',
    'config-ligue': 'croisement', 'config-marche': 'croisement', 'marche-ligue': 'croisement', 'zone-marche': 'croisement',
  };
  const presets = { configurations: 'cfg', marches: 'mk', ligues: 'lg' };
  // Route inconnue : page explicite, pas de repli silencieux sur l'accueil.
  let name = aliases[head] || 'introuvable';
  // Pages dédiées : une marge vit sous /marge/<code> (l'ancien lien
  // /configuration/<code avec *> y est aiguillé), un croisement sous
  // /<type>/<a>/<b> avec chaque segment décodé séparément (un `%2F` dans
  // une ligue ne crée donc pas de faux segment).
  const dec = (s) => { try { return decodeURIComponent(s); } catch { return String(s || ''); } };
  let crossType = null;
  let crossA = null;
  let crossB = null;
  if (name === 'croisement') {
    crossType = head;
    crossA = dec(rest[0] || '');
    crossB = dec(rest.slice(1).join('/'));
  } else if (name === 'configuration' && param && param.includes('*')) {
    name = 'marge';
  }
  return {
    name,
    param,
    crossType,
    crossA,
    crossB,
    expGroup: presets[head] || pick(query.group, ['cfg', 'cfg3', 'cfg2', 'cfg1', 'mk', 'lg', 'zone', 'zone-mk', 'mk-lg', 'cfg-mk', 'cfg-lg']),
    // Panneau admin : jamais lié depuis l'interface publique. Il existe
    // uniquement sur la page dédiée non publiée #/admin — toujours
    // protégé par le code administrateur côté serveur.
    expSort: pick(query.sort, ['ic', 't', 'br', 'roi', 'n']),
    expMin: pick(query.min, ['0', '5', '10', '20', '100']),
    seg: pick(query.seg, ['cfg', 'mk', 'lg', 'ma']),
    tab: pick(query.tab, ['apercu', 'marches', 'ligues', 'matchs', 'mouvements', 'configurations', 'signature']),
    q: query.q != null ? String(query.q).slice(0, 100) : null,
  };
}

// Seuils et tris de départ par groupe de l'Explorer (parité avec views.js).
// Un seuil explicite dans l'URL (`?min=`) reste toujours prioritaire.
const EXPLORER_DEFAULT_MIN = { mk: '20', lg: '10', zone: '20', cfg: '100', 'cfg-lg': '5', 'mk-lg': '10' };
const EXPLORER_SORT_WITH_MIN = { 'cfg-lg': 'n', 'mk-lg': 'n' };

function applyRouteState() {
  const r = state.route || {};
  if (r.expGroup) state.expGroup = r.expGroup;
  if (r.expSort) state.expSort = r.expSort;
  if (r.expMin) state.expMin = r.expMin;
  // Arrivée directe sur un croisement : l'Explorer de retour montre le
  // même groupe que la ligne cliquée.
  const crossGroup = { 'config-ligue': 'cfg-lg', 'config-marche': 'cfg-mk', 'marche-ligue': 'mk-lg', 'zone-marche': 'zone-mk' }[r.crossType];
  if (crossGroup) state.expGroup = crossGroup;
  // Deux croisements fins ont leurs propres défauts (voir plus bas) :
  // Config. × Ligue (≥5 joués) et Marché × Ligue (≥10 joués, le seuil
  // du ROI). Sans choix explicite dans l'URL, on démarre trié par
  // volume au palier du groupe ; un `?min=` / `?sort=` explicite reste
  // respecté tel quel.
  const fineDefault = { 'cfg-lg': '5', 'mk-lg': '10' }[state.expGroup];
  const primaryGroup = ['cfg', 'mk', 'lg', 'zone'].includes(state.expGroup);
  const groupDefault = EXPLORER_DEFAULT_MIN[state.expGroup];
  if (fineDefault) {
    if (!r.expMin) state.expMin = fineDefault;
    if (!r.expSort) state.expSort = 'n';
  } else if (groupDefault && r.expGroup && !r.expMin) {
    // Groupe choisi explicitement sans seuil : appliquer son seuil de départ.
    state.expMin = groupDefault;
    if (!r.expSort) state.expSort = 'ic';
  } else if (!primaryGroup && !r.expMin && state.expMin === '100') {
    // Croisements : les seuils restent plus bas pour laisser des lignes.
    state.expMin = '20';
  } else if (state.expMin === '5') {
    // « ≥5 » n'est proposé que pour les croisements fins : ne pas laisser
    // ce palier fuiter vers les autres groupes, qui afficheraient alors
    // un seuil sans option sélectionnée.
    state.expMin = EXPLORER_DEFAULT_MIN[state.expGroup] || '20';
  }
  if (r.tab) state.detailTab = r.tab;
  if (r.q != null) {
    if (r.name === 'explorer') state.expQuery = r.q;
  } else if (r.name === 'explorer') {
    state.expQuery = '';
  }
}

function syncHashQuery(patch) {
  try {
    const hash = window.location.hash || '#/';
    const [path, qs] = hash.split('?');
    const params = new URLSearchParams(qs || '');
    for (const [k, v] of Object.entries(patch)) {
      if (v == null || v === '') params.delete(k);
      else params.set(k, v);
    }
    const str = params.toString();
    window.history.replaceState(null, '', `${path}${str ? `?${str}` : ''}`);
    lastHash = window.location.hash || '#/';
  } catch { /* historique indisponible : l'état reste en mémoire */ }
}

function saveExplorerPrefs() {
  try {
    localStorage.setItem('tv_exp2', JSON.stringify({ expGroup: state.expGroup, expSort: state.expSort, expMin: state.expMin, expOpen: state.expOpen !== false }));
  } catch { /* stockage refusé : préférences de session seulement */ }
}

function loadExplorerPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem('tv_exp2') || '{}');
    if (saved.expGroup) state.expGroup = saved.expGroup;
    if (saved.expSort) state.expSort = saved.expSort;
    if (saved.expMin) state.expMin = saved.expMin;
    if (typeof saved.expOpen === 'boolean') state.expOpen = saved.expOpen;
  } catch { /* préférences illisibles : valeurs par défaut */ }
}

let lastRouteKey = '';
// Retour contextuel : route précédente de la session (les fiches ouvertes
// en lien direct retombent sur leur page parente logique, data-href).
let lastHash = typeof window !== 'undefined' ? window.location.hash || '#/' : '#/';
let backInProgress = false;
const scrollStore = new Map();

function chromeDate() {
  const el = document.getElementById('ui-date');
  if (!el) return;
  const d = new Date();
  try { el.textContent = new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'short' }).format(d); }
  catch { el.textContent = d.toLocaleDateString(); }
  el.removeAttribute('aria-hidden');
}
function chromeTicker(data) {
  const a = document.getElementById('tick-a'); const b = document.getElementById('tick-b');
  if (!a || !b) return;
  // Bandeau neutre : plus de classement de configuration (qui mettait en
  // avant un petit échantillon) ni de mention légale noyée dans les chiffres.
  const motifs = (data?.patterns?.motifs || []).filter((m) => m.significant).length;
  // Bandeau neutre : les compteurs restent dans les KPI de l'accueil, pas
  // répétés ici (et sans écart de formatage).
  const parts = ['Résultats vérifiés, échantillons affichés'];
  if (motifs) parts.push(`${motifs} motif${motifs > 1 ? 's' : ''} significatif${motifs > 1 ? 's' : ''}`);
  parts.push('18+ · Aucun gain garanti');
  const txt = translateText(parts.join('  ✦  ') + '  ✦  ');
  if (a.textContent !== txt) { a.textContent = txt; b.textContent = txt; }
}
function renderNav() {
  const nav = document.getElementById('nav');
  if (!nav) return;
  const active = state.route.name;
  // Les fiches n'ont pas d'onglet propre : l'onglet actif reste celui de
  // la section d'ou l'on vient (Accueil, Cotes, Explorer ou Détecteur).
  // Sans visite anterieure, marche/ligue/zone tombent sur Explorer et
  // configuration/match sur Accueil, comme avant.
  if (['home', 'explorer', 'cotes', 'detecteur'].includes(active)) {
    state.navSection = active;
    try { sessionStorage.setItem('tv_nav_section', active); } catch { /* session non persistee */ }
  }
  const detailParent = ['marche', 'ligue', 'zone'].includes(active) ? 'explorer' : 'home';
  const activeTab = ['home', 'explorer', 'cotes', 'detecteur'].includes(active) ? active
    : ['configuration', 'match', 'marche', 'ligue', 'zone', 'motif'].includes(active)
      ? (['home', 'explorer', 'cotes', 'detecteur'].includes(state.navSection) ? state.navSection : detailParent)
      : active;
  nav.innerHTML = translateHtml(NAV.map(([id, label, href, icon]) =>
    `<a href="${href}" class="${activeTab === id ? 'on' : ''}" ${activeTab === id ? 'aria-current="page"' : ''}>
      <svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg><span>${label}</span>
    </a>`).join(''));
  const alertsBtn = document.getElementById('alerts-btn');
  if (alertsBtn) {
    const onAlerts = active === 'alertes';
    alertsBtn.classList.toggle('on', onAlerts);
    if (onAlerts) alertsBtn.setAttribute('aria-current', 'page');
    else alertsBtn.removeAttribute('aria-current');
  }
  const alertsBadge = document.getElementById('alerts-badge');
  if (alertsBadge) {
    alertsBadge.textContent = state.follows.length ? String(state.follows.length) : '';
    alertsBadge.hidden = !state.follows.length;
  }
  const profileBtn = document.getElementById('profile-btn');
  if (profileBtn) {
    const onProfile = active === 'espace';
    profileBtn.classList.toggle('on', onProfile);
    if (onProfile) profileBtn.setAttribute('aria-current', 'page');
    else profileBtn.removeAttribute('aria-current');
  }
  // La bulle du nombre de suivis ne vit que sur la cloche : la même bulle
  // sur le profil doublait l'information sur deux icônes voisines.
  const badge = document.getElementById('follow-count');
  if (badge) badge.textContent = state.follows.length ? String(state.follows.length) : '';
  // Chrome statique (index.html) : marque et pied légal suivent la langue.
  const brandSub = document.querySelector('.brand-text small');
  if (brandSub) {
    if (!brandSub.dataset.fr) brandSub.dataset.fr = brandSub.textContent;
    brandSub.textContent = translateHtml(brandSub.dataset.fr);
  }
  const skipLink = document.querySelector('.skip-link');
  if (skipLink) {
    if (!skipLink.dataset.fr) skipLink.dataset.fr = skipLink.textContent;
    skipLink.textContent = translateText(skipLink.dataset.fr);
  }
  document.querySelectorAll('.topbar [aria-label]').forEach((el) => {
    if (!el.dataset.frLabel) el.dataset.frLabel = el.getAttribute('aria-label');
    el.setAttribute('aria-label', t(el.dataset.frLabel));
  });
  chromeDate();
  chromeTicker(state.data);
}

/* ---------- Chargements à la demande (pages serveur) ---------- */

let detailPageInflight = null;

async function ensureDetailPage(kind, param, append = false) {
  const when = kind === 'cfg' ? (state.detailWhen || 'past') : 'all';
  const league = kind === 'cfg' ? (state.detailLeague || 'all') : 'all';
  const key = `${kind}:${param}|${when}|${league}`;
  const current = state.detailPage;
  if (!append && current?.key === key && !current.error) return;
  const offset = append && current?.key === key ? current.matchs.length : 0;
  const inflightKey = `${key}|${offset}`;
  if (detailPageInflight === inflightKey) return;
  detailPageInflight = inflightKey;
  if (!append) state.detailPage = { key, matchs: [], total: 0, counts: null, leagues: [], loading: true };
  try {
    const page = await loadMatchesPage({
      signature: kind === 'cfg' ? param : undefined,
      zone: kind === 'zone' ? param : undefined,
      // Fiche ligue : le filtre ligue est le paramètre de la route. Sans
      // lui, la page servie etait la page globale (compteurs et matchs
      // de toutes les ligues sur la fiche ligue).
      league: kind === 'league' ? param : league === 'all' ? undefined : league,
      market: kind === 'market' ? param : undefined,
      when,
      tri: when === 'up' ? 'date-asc' : 'date-desc',
      limit: 20,
      offset,
    });
    const base = state.detailPage?.key === key ? state.detailPage.matchs : [];
    const seen = new Set(base.map((m) => `${m.id}|${m.day}`));
    state.detailPage = {
      key,
      matchs: [...base, ...page.matchs.filter((m) => !seen.has(`${m.id}|${m.day}`))],
      total: page.total,
      counts: page.counts,
      leagues: page.leagues,
      loading: false,
    };
  } catch {
    if (state.detailPage?.key === key) {
      state.detailPage = { ...state.detailPage, loading: false, error: true };
    }
  } finally {
    if (detailPageInflight === inflightKey) detailPageInflight = null;
  }
  renderPage(true);
}

// Matchs paginés d'un croisement : mêmes filtres serveur que le périmètre
// de la ligne (signature/marché/ligue/zone combinés), côté joués.
async function ensureCrossPage(type, a, b, append = false) {
  if (!type || !a || !b) return;
  const key = crossPageKey(type, a, b);
  const current = state.detailPage;
  if (!append && current?.key === key && !current.error) return;
  const offset = append && current?.key === key ? current.matchs.length : 0;
  const inflightKey = `${key}|${offset}`;
  if (detailPageInflight === inflightKey) return;
  detailPageInflight = inflightKey;
  if (!append) state.detailPage = { key, matchs: [], total: 0, counts: null, leagues: [], loading: true };
  try {
    const page = await loadMatchesPage({
      ...crossMatchesParams(type, a, b),
      tri: 'date-desc',
      limit: 20,
      offset,
    });
    const base = state.detailPage?.key === key ? state.detailPage.matchs : [];
    const seen = new Set(base.map((m) => `${m.id}|${m.day}`));
    state.detailPage = {
      key,
      matchs: [...base, ...page.matchs.filter((m) => !seen.has(`${m.id}|${m.day}`))],
      total: page.total,
      counts: page.counts,
      leagues: page.leagues,
      loading: false,
    };
  } catch {
    if (state.detailPage?.key === key) {
      state.detailPage = { ...state.detailPage, loading: false, error: true };
    }
  } finally {
    if (detailPageInflight === inflightKey) detailPageInflight = null;
  }
  renderPage(true);
}

async function ensureConfigMovements(code) {
  if (!code || state.configMovements?.code === code) return;
  state.configMovements = { code, items: [], total: 0, loading: true };
  try {
    const payload = await api.movements({ code, limit: 20 });
    state.configMovements = {
      code,
      items: Array.isArray(payload?.items) ? payload.items : [],
      total: payload?.total || 0,
      loading: false,
    };
  } catch {
    state.configMovements = { code, items: [], total: 0, loading: false, error: true };
  }
  if (state.route.name === 'configuration' && state.route.param === code && state.detailTab === 'mouvements') {
    renderPage(true);
  }
}

async function ensureMatchMovements(id) {
  if (!id || state.matchMovements?.fixtureId === id) return;
  state.matchMovements = { fixtureId: id, items: [], loading: true };
  try {
    const payload = await api.movements({ fixtureId: id, vue: 'detail', limit: 100 });
    state.matchMovements = { fixtureId: id, items: Array.isArray(payload?.items) ? payload.items : [], loading: false };
  } catch {
    state.matchMovements = { fixtureId: id, items: [], loading: false, error: true };
  }
  if (state.route.name === 'match' && state.route.param === id) renderPage(true);
}

async function ensureMatchDetail(id) {
  if (!id || state.matchDetailLoading === id || state.matchMissing?.[id] || state.matchFailed?.[id]) return;
  state.matchDetailLoading = id;
  try {
    const page = await loadMatchesPage({ fixtureId: id, limit: 1 });
    if (page.matchs[0] && state.data) {
      state.matchFailed = { ...(state.matchFailed || {}), [id]: false };
      state.data.matches = [page.matchs[0], ...state.data.matches.filter((x) => x.id !== page.matchs[0].id)];
    } else if (state.data) {
      state.matchMissing = { ...(state.matchMissing || {}), [id]: true };
    }
  } catch {
    // Échec réseau : pas de boucle de réessais à chaque rendu, mais ne pas
    // déclarer le match introuvable — un échec de chargement n'est pas un
    // résultat vide. Le bouton « Réessayer » relance la demande.
    state.matchFailed = { ...(state.matchFailed || {}), [id]: true };
  } finally {
    if (state.matchDetailLoading === id) state.matchDetailLoading = null;
  }
  if (state.route.name === 'match' && state.route.param === id) renderPage(true);
}

async function ensureFollowPages() {
  if (!state.data || state._followPagesLoading || isDelayedAccess()) return;
  const missing = state.follows.filter((f) => !state.followPages?.[f.k] && !state.followPagesFailed?.[f.k]);
  if (!missing.length) return;
  state._followPagesLoading = true;
  try {
    await Promise.all(missing.map(async (f) => {
      try {
        state.followPages[f.k] = await loadFollowPage(f);
      } catch {
        // Repli local dans la vue ; marqué échoué pour ne pas boucler.
        state.followPagesFailed = { ...(state.followPagesFailed || {}), [f.k]: true };
      }
    }));
  } finally {
    state._followPagesLoading = false;
  }
  if (state.route.name === 'espace') renderPage(true);
}

// Notes explicatives longues repliées derrière un résumé « Comment lire ces
// chiffres » : moins de texte au même niveau, les avertissements courts et
// les blocs Pro/alertes/dialogues restent visibles tels quels.
function foldLongNotes(root) {
  if (!root) return;
  const skip = '.dialog, .pro-lock, .pro-lock-screen, .alert, #sheet-root';
  for (const p of [...root.querySelectorAll('p.note, p.section-sub')]) {
    if (p.closest(skip) || p.matches('.pro-note, .period-note, .home-proof')) continue;
    if (p.textContent.trim().length < 220 || p.querySelector('button:not(.link-btn):not(.help-btn)')) continue;
    const details = document.createElement('details');
    details.className = 'note-fold';
    const summary = document.createElement('summary');
    const label = document.createElement('span');
    label.className = 'fold-label';
    label.textContent = t('Comment lire ces chiffres');
    const hint = document.createElement('span');
    hint.className = 'toggle-pill';
    const closed = document.createElement('span');
    closed.className = 'toggle-word-open';
    closed.textContent = t('Dérouler');
    const open = document.createElement('span');
    open.className = 'toggle-word-close';
    open.textContent = t('Replier');
    const caret = document.createElement('span');
    caret.className = 'fold-caret';
    caret.setAttribute('aria-hidden', 'true');
    hint.append(closed, open, caret);
    summary.append(label, hint);
    const body = document.createElement('div');
    body.className = 'note-fold-body';
    body.append(...p.childNodes);
    details.append(summary, body);
    p.replaceWith(details);
  }
}

function renderPage(preserveScroll = false) {
  // Une sheet ouverte appartient à la page qui l'a ouverte : toute
  // navigation (onglet, retour navigateur, lien profond) la referme.
  if (dialogOpen()) closeDialog();
  const app = document.getElementById('app');
  if (!app) return;
  const scrollY = preserveScroll ? window.scrollY : 0;
  const { name, param } = state.route;
  let html;
  // Page admin dédiée (#/admin, jamais liée dans l'interface) : rendue
  // avant le chargement des données — l'administrateur doit pouvoir se
  // connecter même sans abonnement. Les visiteurs non-Pro voient
  // l'Observatoire retardé de 48 h (bandeau ajouté plus bas), jamais un
  // écran de verrouillage total.
  if (name === 'admin') html = renderAdminPage();
  else if (!state.data && !state.error) html = loadingHtml();
  else if (!state.data && state.error) html = errorHtml(state.error);
  else {
    const data = state.data;
    if (name === 'marche' || name === 'ligue') ensureOdds(true);
    else if (name === 'cotes') ensureOdds(false);
    if (name === 'detecteur' || name === 'marche') ensureDetector();
    // Marges hors démarrage : uniquement les écrans qui les lisent.
    if (name === 'explorer' && ['cfg1', 'cfg2', 'cfg3'].includes(state.expGroup)) ensureMarges();
    if (name === 'marge') ensureMarges();
    if (state.follows.some((f) => f.cfg && String(f.cfg).includes('*'))) ensureMarges();
    if ((name === 'configuration' || name === 'marge') && state.detailTab === 'matchs') ensureDetailPage('cfg', param);
    if ((name === 'configuration' || name === 'marge') && state.detailTab === 'mouvements') ensureConfigMovements(param);
    if (name === 'croisement') ensureCrossPage(state.route.crossType, state.route.crossA, state.route.crossB);
    if (name === 'marche' && state.detailTab === 'matchs') ensureDetailPage('market', param);
    if (name === 'ligue') ensureDetailPage('league', param);
    if (name === 'zone') ensureDetailPage('zone', param);
    if (name === 'match' && param && !data.matches.find((x) => x.id === param)) ensureMatchDetail(param);
    if (name === 'match' && param) ensureMatchMovements(param);
    switch (name) {
      case 'configuration': html = renderConfigurationDetail(data, param); break;
      case 'marge': html = renderMarginalDetail(data, param); break;
      case 'croisement': html = renderCrossDetail(data, state.route.crossType, state.route.crossA, state.route.crossB); break;
      case 'marche': html = renderMarketDetail(data, param); break;
      case 'ligue': html = renderLeagueDetail(data, param); break;
      case 'zone': html = renderZoneDetail(data, param); break;
      case 'match': html = param ? renderMatchDetail(data, param) : notFoundHtml('Ce match'); break;
      case 'explorer': html = renderExplorer(data); break;
      case 'cotes': html = renderOdds(data); break;
      case 'motif': html = param ? renderMotifDetail(data, param) : notFoundHtml('Ce motif'); break;
      case 'detecteur': html = param ? renderDetectorDetail(data, param) : renderDetector(data); break;
      case 'espace': html = renderEspace(data); break;
      case 'alertes': html = renderAlerts(data); break;
      case 'introuvable': html = notFoundHtml('Cette page'); break;
      default: html = renderHome(data);
    }
  }
  if (name !== 'admin' && html && isDelayedAccess()) html = publicDelayBannerHtml() + html;
  document.documentElement.lang = currentLang();
  // Restauration du focus clavier après re-render en place (preserveScroll) :
  // capturer le contrôle activé avant remplacement du DOM, le refocaliser
  // sur son équivalent après rendu plutôt que de retomber sur <body>.
  let focusCapture = null;
  if (preserveScroll) {
    const ae = document.activeElement;
    if (ae && app.contains(ae) && ae.dataset?.action) {
      focusCapture = {
        action: ae.dataset.action,
        value: ae.dataset.value || '',
        tab: ae.dataset.tab || '',
        k: ae.dataset.k || '',
        cfg: ae.dataset.cfg || '',
        mk: ae.dataset.mk || '',
        lg: ae.dataset.lg || '',
        zone: ae.dataset.zone || '',
        text: (ae.textContent || '').trim(),
      };
    } else if (ae && app.contains(ae) && ae.id && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA')) {
      // Champs de formulaire (promo admin, recherche…) : restaurer le
      // focus par id, curseur compris, lors des re-rendus résiduels.
      focusCapture = {
        id: ae.id,
        selectionStart: Number.isInteger(ae.selectionStart) ? ae.selectionStart : null,
        selectionEnd: Number.isInteger(ae.selectionEnd) ? ae.selectionEnd : null,
      };
    }
  }
  app.innerHTML = translateHtml(html);
  foldLongNotes(app);
  renderNav();
  document.title = translateHtml(titleFor(name, param, state.data, state.route));
  const routeKey = `${name}:${param || ''}`;
  if (!preserveScroll) {
    window.scrollTo(0, 0);
    app.querySelector('h1')?.focus({ preventScroll: true });
  } else {
    window.scrollTo(0, scrollY);
    if (focusCapture?.id) {
      const el = document.getElementById(focusCapture.id);
      el?.focus({ preventScroll: true });
      if (el && typeof el.setSelectionRange === 'function' && focusCapture.selectionStart !== null) {
        try {
          const len = String(el.value || '').length;
          el.setSelectionRange(Math.min(focusCapture.selectionStart, len), Math.min(focusCapture.selectionEnd ?? focusCapture.selectionStart, len));
        } catch { /* type de champ sans sélection restaurable */ }
      }
    } else if (focusCapture) {
      const candidates = [...app.querySelectorAll(`[data-action="${CSS.escape(focusCapture.action)}"]`)]
        .filter((el) => (el.dataset.value || '') === focusCapture.value
          && (el.dataset.tab || '') === focusCapture.tab
          && (el.dataset.k || '') === focusCapture.k
          && (el.dataset.cfg || '') === focusCapture.cfg
          && (el.dataset.mk || '') === focusCapture.mk
          && (el.dataset.lg || '') === focusCapture.lg
          && (el.dataset.zone || '') === focusCapture.zone);
      const byText = candidates.length > 1 ? candidates.find((el) => (el.textContent || '').trim() === focusCapture.text) : null;
      (byText || candidates[0])?.focus({ preventScroll: true });
    }
  }
  if (routeKey !== lastRouteKey) {
    lastRouteKey = routeKey;
          state.detailTab = state.route.tab || (['marche', 'ligue', 'zone', 'match'].includes(name) ? 'apercu' : 'marches');
    state.detailWhen = 'past';
    state.detailLeague = 'all';
    state.matchMore = false;
  }
  syncTelegramBackButton();
  // Attendre le statut d'accès : pour un visiteur non-Pro (paiements actifs),
  // /api/v2/alertes est verrouillé (403) — inutile de le tenter.
  if ((name === 'espace' || name === 'home' || name === 'alertes') && state.proInfo && !isDelayedAccess() && !state.alertsInfo && !state._alertsLoading && !state._alertsTried) loadAlerts();
  // Statut absent : lecture initiale. Statut non-Pro connu : relecture à
  // chaque navigation, pour récupérer après une auth Telegram réussie ou
  // un échec transitoire (429, lenteur) sans fermer/rouvrir l'app.
  if (!state._proLoading && (!state.proInfo || (!state.proInfo.isPro && !state.proInfo.isAdmin))) loadProInfo();
  if (name === 'espace' || name === 'alertes') ensureFollowPages();
  if (name === 'admin') ensureAdmin();
}

function setRefreshBusy(busy) {
  const btn = document.getElementById('refresh-btn');
  if (!btn) return;
  btn.disabled = busy;
  btn.setAttribute('aria-busy', String(busy));
}

async function loadProInfo() {
  // Garde d'ordre : au démarrage, la lecture lancée avant l'auth Telegram
  // (non authentifiée, parfois lente) peut finir après celle post-auth
  // (authentifiée) et l'écraser — verrouillage Pro figé toute la session.
  // Seule la dernière lecture commencée a le droit d'écrire l'état.
  const epoch = (state._proEpoch = (state._proEpoch || 0) + 1);
  state._proLoading = true;
  try {
    const info = await api.authStatus();
    if (epoch !== state._proEpoch) return;
    const prev = state.proInfo?.isPro;
    const monthlyFallback = Number(info?.pro_price_stars) || 2000;
    const plans = Array.isArray(info?.pro_plans)
      ? info.pro_plans.filter((p) => p && p.id && Number(p.priceStars) >= 1 && Number(p.days) >= 1)
          .map((p) => ({ id: String(p.id), days: Number(p.days), priceStars: Number(p.priceStars) }))
      : [];
    state.proInfo = {
      isPro: info?.is_pro !== false,
      isAdmin: Boolean(info?.is_admin),
      paymentsEnabled: Boolean(info?.payments_enabled),
      billingConfigured: Boolean(info?.billing_configured),
      priceStars: monthlyFallback,
      plans: plans.length ? plans : [
        { id: 'weekly', days: 7, priceStars: 500 },
        { id: 'monthly', days: 30, priceStars: monthlyFallback },
        { id: 'annual', days: 365, priceStars: 15000 },
      ],
      expiresAt: info?.subscription_expires_at || null,
      graceUntil: info?.subscription_grace_until || null,
      affiliateCode: info?.affiliate_code || null,
      nowPaymentsEnabled: Boolean(info?.nowpayments_enabled),
      cryptoPlans: Array.isArray(info?.crypto_plans)
        ? info.crypto_plans.filter((p) => p && p.id && Number(p.priceUsd) > 0 && Number(p.days) >= 1)
            .map((p) => ({ id: String(p.id), days: Number(p.days), priceUsd: Number(p.priceUsd) }))
        : [],
      usage: info?.usage && typeof info.usage === 'object'
        ? { telegram_opens: Number(info.usage.telegram_opens) || 0, alerts_sent: Number(info.usage.alerts_sent) || 0 }
        : null,
      authenticated: Boolean(info?.authenticated),
    };
    if (state.proInfo.authenticated) loadAffiliateInfo();
    if (state.proInfo.isPro !== prev) {
      // Statut Pro changé (paiement, expiration, preview admin) : le droit
      // d'accès aux données change (temps réel ↔ retard 48 h), on vide le
      // cache client et on recharge selon le nouveau statut.
      if (prev !== undefined) {
        state.data = null;
        state.loadedAt = null;
        state.odds = null;
        state.oddsFull = false;
        state.oddsLoadedAt = null;
        state.oddsError = false;
        ensureData(true);
      } else if (!state.proInfo.isPro || state.data) renderPage(true);
    }
  } catch {
    if (epoch === state._proEpoch) state.proInfo = null;
  } finally {
    if (epoch === state._proEpoch) state._proLoading = false;
  }
}

async function ensureData(force = false) {
  if (state.loading) return false;
  state.loading = true;
  setRefreshBusy(true);
  if (force) state.error = null;
  if (force) state.margesError = false;
  if (force) { state.odds = null; state.oddsFull = false; state.oddsLoadedAt = null; state.oddsError = false; }
  try {
    state.data = await loadObservatoire(force);
    // loadedAt est posé par loadObservatoire uniquement lors d'un
    // vrai fetch — jamais sur un retour cache (sinon le TTL ne
    // périme jamais et l'écran reste figé sur son premier load).
    syncFollows();
  } catch (err) {
    state.error = err?.message || 'Données indisponibles.';
  } finally {
    state.loading = false;
    setRefreshBusy(false);
    renderPage(true);
  }
  return !state.error;
}

// Cotes et calibration : même chargement à la demande que les marges.
// Une lecture périmée (TTL écoulé) est relue au retour sur l'écran ; un
// échec n'est pas retenté en boucle (bouton « Réessayer »).
async function ensureDetector() {
  const stale = !state.detector || !state.detectorLoadedAt || Date.now() - state.detectorLoadedAt >= DATA_TTL_MS;
  if (!stale || state.detectorLoading || state.detectorError) return;
  state.detectorLoading = true;
  try {
    await loadDetector();
  } catch {
    state.detectorError = true;
  } finally {
    state.detectorLoading = false;
  }
  if (state.route.name === 'detecteur' || state.route.name === 'marche') renderPage(true);
}

// L'écran Cotes charge la version légère (sans le détail mouvement ×
// ligue, réservé aux fiches marché / ligue) : le reste arrive seulement
// quand une fiche en a besoin.
async function ensureOdds(full = false) {
  const fresh = state.odds && state.oddsLoadedAt && Date.now() - state.oddsLoadedAt < DATA_TTL_MS;
  if (fresh && (!full || state.oddsFull === true)) return;
  if (state.oddsLoading || state.oddsError) return;
  state.oddsLoading = true;
  try {
    await loadOdds(full);
  } catch {
    state.oddsError = true;
  } finally {
    state.oddsLoading = false;
  }
  if (state.route.name === 'cotes' || state.route.name === 'marche' || state.route.name === 'ligue') renderPage(true);
}

// Les marges (groupes de blocs) ne font pas partie du démarrage : elles
// sont demandées au premier écran qui les affiche (Explorer cfg1/2/3,
// dialogue Suivre, fiche marginale, suivi marginal), puis l'écran est
// redessiné. Un échec n'est pas retenté en boucle : l'écran propose
// « Réessayer » (action marges-retry).
async function ensureMarges() {
  if (!state.data || state.data.margesLoaded || state.margesLoading || state.margesError) return;
  state.margesLoading = true;
  try {
    await loadMarges();
  } catch {
    state.margesError = true;
  } finally {
    state.margesLoading = false;
  }
  if (dialogOpen()) refreshFollowDialog(); else renderPage(true);
}

async function refreshAdminOverview() {
  state._adminOverviewTried = true;
  state.adminOverview = await api.adminOverview().catch(() => null);
  state.adminPromoCodes = await api.adminPromoCodes().catch(() => null);
  state.adminAffiliates = await api.adminAffiliates().catch(() => null);
  if (!state.adminDate) state.adminDate = new Date().toISOString().slice(0, 10);
}

async function loadAffiliateInfo() {
  try {
    state.affiliateInfo = await api.affiliateMe();
  } catch {
    state.affiliateInfo = null;
  }
  if (state.route?.name === 'espace' || state.route?.name === 'admin') renderPage(true);
}

async function ensureAdmin() {
  if (state._adminLoading) return;
  // Statut connu seulement : un échec de lecture (ex. 429 passager) ne
  // fige pas admin_configured=false, sinon l'écran bascule en mode
  // initialisation piégée (claim 409 en production) toute la session.
  if (state.adminInfo && !state.adminInfo.isAdmin && typeof state.adminInfo.admin_configured === 'boolean') return;
  if (state.adminInfo?.isAdmin && (state.adminOverview || state._adminOverviewTried)) return;
  state._adminLoading = true;
  try {
    if (getAdminToken()) {
      try {
        const st = await api.adminStatus();
        if (st.is_admin) {
          state.adminInfo = { isAdmin: true, admin_configured: st.admin_configured };
          await refreshAdminOverview();
          return;
        }
      } catch {
        // Token admin invalide ou expiré : on retombe sur le formulaire.
      }
      api.adminLogout();
    }
    const pub = await api.authStatus().catch(() => null);
    state.adminInfo = {
      isAdmin: false,
      admin_configured: typeof pub?.admin_configured === 'boolean' ? pub.admin_configured : undefined,
    };
  } finally {
    state._adminLoading = false;
  }
  if (state.route.name === 'espace' || state.route.name === 'admin') renderPage(true);
}

async function loadAlerts() {
  state._alertsTried = true;
  state._alertsLoading = true;
  try {
    state.alertsInfo = await api.alertes();
    state.alertsError = false;
    // Appareil neuf : le périmètre serveur devient la liste locale au
    // lieu d'être écrasé au prochain boot (voir syncFollows).
    importServerFollows(state.alertsInfo?.regles?.followedObservatoire);
  } catch {
    state.alertsInfo = null;
    // Sans session Telegram (navigateur), /alertes répond 401 : ce n'est
    // pas une panne, c'est l'état « Mini App requise ». Avec un token,
    // l'échec est un vrai échec de chargement à signaler comme tel.
    state.alertsError = Boolean(getToken());
  } finally {
    state._alertsLoading = false;
    if (state.route.name === 'espace' || state.route.name === 'home' || state.route.name === 'alertes') renderPage(true);
  }
}

// Brouillon du dialogue « Personnaliser le suivi » (state.followDraft).
// Depuis Profil (data-k) : on édite le suivi existant (périmètre, mode,
// intensité). Depuis une fiche ou une ligne Explorer : le périmètre de
// la fiche/ligne pré-remplit le choix, modifiable avant enregistrement.
function draftFromFollow(f) {
  return {
    oldKey: f.k, cfg: f.cfg || null, mk: f.mk || null, lg: f.lg || null,
    zone: f.zone || null, mode: f.mode === 'none' ? 'none' : 'all',
    min: ['all', 'mid', 'low', 'high'].includes(f.min) ? f.min : 'all',
  };
}

function draftFromDataset(el) {
  return {
    oldKey: null, cfg: el.dataset.cfg || null, mk: el.dataset.mk || null,
    lg: el.dataset.lg || null, zone: el.dataset.zone || null,
    mode: 'all', min: 'all',
  };
}

function openFollowDialog() {
  if (!state.data) return;
  openDialog(followDialogHtml(state.data, state.followDraft), 'Personnaliser le suivi');
}

function refreshFollowDialog() {
  openFollowDialog();
  const root = document.getElementById('sheet-root');
  const field = root?.querySelector(`[data-follow-field="${document.activeElement?.dataset?.followField || ''}"]`);
  field?.focus({ preventScroll: true });
}

function toastRemovedWithUndo(removed, index) {
  toast(removed ? `Suivi retiré : ${followTitle(removed)}.` : 'Suivi retiré.', 'info', {
    label: 'Annuler',
    fn: () => {
      if (!removed || state.follows.some((f) => f.k === removed.k)) return;
      const at = Math.max(0, Math.min(index, state.follows.length));
      state.follows.splice(at, 0, removed);
      saveFollows();
      syncFollows();
      toast('Suivi restauré.');
      renderPage(true);
    },
  });
}

async function doAdminLogin() {
  if (state.adminBusy) return;
  const passcode = document.getElementById('admin-passcode')?.value || '';
  if (!passcode) {
    state.adminPasscodeDraft = '';
    state.adminError = 'Saisissez le code administrateur.';
    renderPage(true);
    document.getElementById('admin-passcode')?.focus();
    return;
  }
  state.adminPasscodeDraft = passcode;
  state.adminError = null;
  state.adminBusy = true;
  renderPage(true);
  try {
    // Statut inconnu (lecture initiale en échec, ex. 429) : le relire avant
    // de choisir login/claim plutôt que de supposer « non configuré ».
    let configured = state.adminInfo?.admin_configured;
    if (configured !== true && configured !== false) {
      const pub = await api.authStatus().catch(() => null);
      configured = typeof pub?.admin_configured === 'boolean' ? pub.admin_configured : undefined;
      if (configured !== undefined) state.adminInfo = { isAdmin: false, admin_configured: configured };
    }
    if (configured === false) {
      try {
        await api.adminClaim(passcode);
      } catch (err) {
        // Accès déjà configuré (amorçage env en production) malgré un
        // statut lu en échec plus tôt : retenter une fois en connexion.
        if (err?.status !== 409) throw err;
        state.adminInfo = { isAdmin: false, admin_configured: true };
        await api.adminLogin(passcode);
      }
    } else {
      try {
        await api.adminLogin(passcode);
      } catch (err) {
        // Rien n'est configuré (login refusé 403) : initialiser avec ce code.
        if (err?.status !== 403) throw err;
        await api.adminClaim(passcode);
      }
    }
    state.adminInfo = { isAdmin: true, admin_configured: true };
    state._adminOverviewTried = false;
    state.adminPasscodeDraft = '';
    state.adminError = null;
    await refreshAdminOverview();
    toast('Session administrateur ouverte.');
  } catch (err) {
    state.adminError = err?.message || 'Connexion administrateur impossible.';
    toast(state.adminError, 'error');
  } finally {
    state.adminBusy = false;
    renderPage(true);
    if (state.adminError) document.getElementById('admin-passcode')?.focus();
  }
}

/* ---------- Actions ---------- */

document.addEventListener('submit', (e) => {
  if (e.target?.id === 'admin-login-form') {
    e.preventDefault();
    doAdminLogin();
  }
});

function toggleSigBlock(block) {
  const wrap = block.closest('.sig-blocks');
  const detail = wrap?.querySelector('.sig-block-detail');
  if (!wrap || !detail) return;
  const label = block.dataset.sigLabel || '';
  const willOpen = !(detail.hidden === false && detail.textContent === label);
  wrap.querySelectorAll('.sig-block').forEach((b) => b.setAttribute('aria-expanded', b === block && willOpen ? 'true' : 'false'));
  if (!detail.hidden && detail.textContent === label) {
    detail.hidden = true;
    detail.textContent = '';
  } else {
    detail.textContent = label;
    detail.hidden = false;
  }
}

document.addEventListener('click', (e) => {
  const block = e.target.closest?.('.sig-block');
  if (block) {
    e.preventDefault();
    toggleSigBlock(block);
  }
});

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const { action, value } = el.dataset;

  if (action === 'refresh') {
    if (state.loading) {
      toast('Actualisation déjà en cours…');
      return;
    }
    await ensureData(true);
    toast(state.error ? 'Actualisation impossible.' : 'Données actualisées.', state.error ? 'error' : 'info');
    return;
  }
  if (action === 'back') {
    e.preventDefault();
    const fallback = el.dataset.href || '#/';
    const prev = state._prevHash;
    backInProgress = true;
    window.location.hash = prev && prev !== window.location.hash ? prev : fallback;
    return;
  }
  if (action === 'exp-more') {
    state.expMore = true;
    renderPage(true);
    document.querySelectorAll('#exp-list .grow-row')[30]?.focus({ preventScroll: true });
    return;
  }
  if (action === 'lang') { setLang(value); return renderPage(true); }
  if (action === 'odds-league-market') { state.oddsLeagueMarket = value; return renderPage(true); }
  if (action === 'detector-retry') {
    state.detectorError = false;
    state.detectorLoadedAt = null;
    ensureDetector();
    return;
  }
  if (action === 'odds-retry') {
    state.oddsError = false;
    state.oddsLoadedAt = null;
    ensureOdds(state.route.name === 'marche' || state.route.name === 'ligue');
    return;
  }
  if (action === 'close-dialog') return closeDialog();
  if (action === 'glossary') {
    openDialog(glossaryHtml(), 'Comprendre les chiffres');
    const term = el.dataset.term;
    if (term) {
      requestAnimationFrame(() => {
        const target = document.getElementById(`gloss-${term}`);
        target?.scrollIntoView({ block: 'start' });
        target?.focus({ preventScroll: true });
      });
    }
    return;
  }

  if (action === 'exp-toggle') { state.expOpen = state.expOpen === false; saveExplorerPrefs(); return renderPage(true); }
  if (action === 'exp-advanced') { state.expAdvancedOpen = state.expAdvancedOpen !== true; return renderPage(true); }
  if (action === 'odds-tab') { state.oddsTab = value === 'calib' ? 'calib' : 'cotes'; return renderPage(true); }
  if (action === 'odds-mouv-market') { state.oddsMouvMarket = value; return renderPage(true); }
  if (action === 'odds-mouv-variante') { state.oddsMouvVariante = value === 'tous' ? 'tous' : 'avant'; return renderPage(true); }
  if (action === 'odds-format-dialog') { openDialog(oddsFormatDialogHtml(), 'Format des cotes'); return; }
  if (action === 'odds-league-market-dialog') { openDialog(oddsLeagueMarketDialogHtml(), 'Marché des ligues'); return; }
  if (action === 'odds-mouv-market-dialog') { openDialog(oddsMouvMarketDialogHtml(), 'Marché des mouvements et résultats'); return; }
  if (action === 'exp-group-dialog') { openDialog(expGroupDialogHtml(state.data), 'Regrouper par'); return; }
  if (action === 'exp-sort-dialog') { openDialog(expSortDialogHtml(), 'Trier par'); return; }
  if (action === 'exp-min-dialog') { openDialog(expMinDialogHtml(), 'Échantillon minimum'); return; }
  if (action === 'lang-dialog') { openDialog(langDialogHtml(), 'Langue'); return; }
  if (action === 'theme-dialog') { openDialog(themeDialogHtml(), 'Apparence'); return; }
  if (action === 'odds-format') { state.prefs.oddsFormat = ['decimal', 'fractional', 'american'].includes(value) ? value : 'pct'; savePrefs(); return renderPage(true); }
  if (action === 'exp-reset') {
    state.expGroup = 'mk';
    state.expMin = EXPLORER_DEFAULT_MIN.mk;
    state.expSort = 'ic';
    state.expQuery = '';
    state.expUpcoming = false;
    state.expMore = false;
    state.expOpen = true;
    syncHashQuery({ group: state.expGroup, sort: state.expSort, min: state.expMin, q: null });
    saveExplorerPrefs();
    return renderPage(true);
  }
  if (action === 'exp-shortcut') {
    if (value === 'upcoming') {
      state.expUpcoming = !state.expUpcoming;
    } else if (value === 'taux') {
      state.expSort = 't'; state.expMin = state.expMin === '100' ? '100' : '20'; state.expUpcoming = false;
    } else if (value === 'roi') {
      state.expSort = 'roi'; state.expMin = '20'; state.expUpcoming = false;
    } else if (value === 'solide') {
      state.expMin = '100'; state.expSort = 'ic'; state.expUpcoming = false;
    }
    state.expMore = false;
    syncHashQuery({ sort: state.expSort, min: state.expMin });
    saveExplorerPrefs();
    return renderPage(true);
  }
  if (action === 'pro-plan') {
    if (value) state.proPlan = value;
    return renderPage(true);
  }
  if (action === 'pro-subscribe') {
    if (state.proBusy) return;
    // Visiteur hors Telegram : le paiement Stars exige une session Telegram.
    if (state.proInfo?.paymentsEnabled && state.proInfo.authenticated === false) {
      window.open(TELEGRAM_APP_URL, '_blank', 'noopener');
      return;
    }
    state.proBusy = true;
    renderPage(true);
    try {
      const body = await api.checkout(state.proPlan, state.proPromoApplied?.code);
      state.proInfo = null;
      state._proLoading = false;
      if (!body?.invoice_url) throw new Error('Facture indisponible.');
      const tgWa = window.Telegram?.WebApp;
      if (tgWa?.openInvoice) tgWa.openInvoice(body.invoice_url, (status) => {
        if (status === 'paid') { toast('Paiement reçu. Activez Pro après actualisation du statut.'); loadProInfo(); }
      });
      else window.location.href = body.invoice_url;
      toast('Ouverture du paiement Telegram Stars…', 'info');
    } catch (err) {
      toast(err?.message || 'Abonnement indisponible pour le moment.', 'error');
    } finally {
      state.proBusy = false;
      renderPage(true);
    }
    return;
  }
  if (action === 'pro-subscribe-crypto') {
    if (state.proBusy) return;
    state.proBusy = true;
    renderPage(true);
    try {
      const body = await api.cryptoCheckout(state.proPlan, state.proPromoApplied?.code);
      if (!body?.invoice_url) throw new Error('Facture crypto indisponible.');
      const tgWa = window.Telegram?.WebApp;
      if (tgWa?.openLink) tgWa.openLink(body.invoice_url);
      else window.open(body.invoice_url, '_blank', 'noopener');
      toast('Ouverture du paiement crypto… Après le paiement, revenez ici : l’accès s’active automatiquement une fois le paiement terminé.', 'info');
    } catch (err) {
      toast(err?.message || 'Paiement crypto indisponible pour le moment.', 'error');
    } finally {
      state.proBusy = false;
      renderPage(true);
    }
    return;
  }
  if (action === 'promo-apply') {
    if (state.proBusy) return;
    const code = (document.getElementById('promo-code-input')?.value || '').trim();
    if (!code) { toast('Saisissez un code promo.', 'error'); return; }
    state.proPromoDraft = code;
    state.proBusy = true;
    renderPage(true);
    try {
      const v = await api.promoValidate(code);
      if (v.type === 'free_days') {
        const r = await api.promoRedeem(code);
        state.proPromoDraft = '';
        state.proPromoApplied = null;
        toast(`Code échangé : ${r.days} jours offerts, Pro jusqu’au ${new Date(r.expires_at).toLocaleDateString('fr-FR')}.`);
        await loadProInfo();
      } else {
        state.proPromoApplied = { code: v.code, type: 'percent', percent: v.percent };
        toast(`Code ${v.code} appliqué : −${v.percent} % à la prochaine facture.`, 'info');
      }
    } catch (err) {
      toast(err?.message || 'Code promo refusé.', 'error');
    } finally {
      state.proBusy = false;
      renderPage(true);
    }
    return;
  }
  if (action === 'promo-clear') {
    state.proPromoApplied = null;
    state.proPromoDraft = '';
    return renderPage(true);
  }
  if (action === 'affiliate-claim') {
    if (state.proBusy) return;
    const code = (document.getElementById('affiliate-code-input')?.value || '').trim();
    if (!code) { toast('Saisissez un code affilié.', 'error'); return; }
    state.proBusy = true;
    renderPage(true);
    try {
      const r = await api.affiliateClaim(code);
      toast(r.attributed ? 'Parrainage enregistré : vos paiements des 180 prochains jours commissionneront votre parrain.' : 'Vous étiez déjà rattaché à un parrain.');
      await loadAffiliateInfo();
    } catch (err) {
      toast(err?.message || 'Code affilié refusé.', 'error');
    } finally {
      state.proBusy = false;
      renderPage(true);
    }
    return;
  }
  if (action === 'admin-promo-create') {
    if (state.adminBusy) return;
    const payload = {
      code: document.getElementById('promo-admin-code')?.value || '',
      type: document.getElementById('promo-admin-type')?.value || 'percent',
      value: Number(document.getElementById('promo-admin-value')?.value),
      maxUses: Number(document.getElementById('promo-admin-max')?.value || 0),
      expiresAt: document.getElementById('promo-admin-expires')?.value || null,
    };
    captureAdminPromoDraft();
    state.adminBusy = true;
    renderPage(true);
    try {
      await api.adminCreatePromo(payload);
      state.adminPromoDraft = {};
      toast(`Code promo ${String(payload.code).trim().toUpperCase()} créé.`);
      await refreshAdminOverview();
    } catch (err) {
      toast(err?.message || 'Création du code promo impossible.', 'error');
    } finally {
      state.adminBusy = false;
      renderPage(true);
    }
    return;
  }
  if (action === 'admin-promo-disable') {
    if (state.adminBusy || !value) return;
    state.adminBusy = true;
    renderPage(true);
    try {
      await api.adminDisablePromo(value);
      toast(`Code ${value} désactivé.`);
      await refreshAdminOverview();
    } catch (err) {
      toast(err?.message || 'Désactivation impossible.', 'error');
    } finally {
      state.adminBusy = false;
      renderPage(true);
    }
    return;
  }
  if (action === 'admin-affiliate-settle') {
    if (state.adminBusy || !value) return;
    state.adminBusy = true;
    renderPage(true);
    try {
      const r = await api.adminSettleAffiliate(value);
      toast(`Affilié soldé : ${r.settled.settledCount} commission(s), ${r.settled.stars} Stars et ${Number(r.settled.usd || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $ versés.`);
      await refreshAdminOverview();
    } catch (err) {
      toast(err?.message || 'Versement impossible.', 'error');
    } finally {
      state.adminBusy = false;
      renderPage(true);
    }
    return;
  }
  if (action === 'exp-group') {
    state.expGroup = value;
    state.expMore = false;
    const patch = { group: value };
    // Croisements fins : Config. × Ligue ≥5, Marché × Ligue ≥10, tri
    // volume par défaut (voir applyRouteState). Les autres groupes
    // gardent leurs réglages, sauf le palier ≥5 réservé à ces deux-ci.
    const fineMin = EXPLORER_SORT_WITH_MIN[value] ? EXPLORER_DEFAULT_MIN[value] : null;
    if (fineMin) {
      state.expMin = fineMin; state.expSort = EXPLORER_SORT_WITH_MIN[value];
      patch.min = fineMin; patch.sort = state.expSort;
    } else {
      const defMin = EXPLORER_DEFAULT_MIN[value] || '20';
      state.expMin = defMin; state.expSort = 'ic';
      patch.min = defMin; patch.sort = 'ic';
    }
    syncHashQuery(patch);
    saveExplorerPrefs();
    return renderPage(true);
  }
  if (action === 'exp-sort') { state.expSort = value; state.expMore = false; syncHashQuery({ sort: value }); saveExplorerPrefs(); return renderPage(true); }
  if (action === 'exp-min') { state.expMin = value; state.expMore = false; syncHashQuery({ min: value }); saveExplorerPrefs(); return renderPage(true); }
  if (action === 'tab') { state.detailTab = el.dataset.tab || value; syncHashQuery({ tab: state.detailTab }); return renderPage(true); }
  if (action === 'detail-when') { state.detailWhen = value; state.detailPage = null; return renderPage(true); }
  if (action === 'detail-league') { state.detailLeague = value; state.detailPage = null; return renderPage(true); }
  if (action === 'match-when') { state.matchWhen = value; state.matchMore = false; return renderPage(true); }
  if (action === 'match-league') { state.matchLeague = value; state.matchMore = false; return renderPage(true); }
  if (action === 'match-more') {
    if (state.route.name === 'croisement') {
      ensureCrossPage(state.route.crossType, state.route.crossA, state.route.crossB, true);
      return;
    }
    const kind = state.route.name === 'ligue' ? 'league' : state.route.name === 'zone' ? 'zone' : state.route.name === 'marche' ? 'market' : 'cfg';
    ensureDetailPage(kind, state.route.param, true);
    return;
  }
  if (action === 'detail-retry') {
    if (state.route.name === 'croisement') {
      if (state.detailPage?.error && state.detailPage.matchs?.length) {
        return ensureCrossPage(state.route.crossType, state.route.crossA, state.route.crossB, true);
      }
      state.detailPage = null;
      return ensureCrossPage(state.route.crossType, state.route.crossA, state.route.crossB);
    }
    const kind = state.route.name === 'ligue' ? 'league' : state.route.name === 'zone' ? 'zone' : state.route.name === 'marche' ? 'market' : 'cfg';
    // Échec sur « Afficher plus » : conserver les matchs déjà affichés et
    // retenter l'append ; échec sur la première page : repartir de zéro.
    if (state.detailPage?.error && state.detailPage.matchs?.length) {
      return ensureDetailPage(kind, state.route.param, true);
    }
    state.detailPage = null;
    return ensureDetailPage(kind, state.route.param);
  }
  if (action === 'detail-reset') {
    state.detailWhen = 'past';
    state.detailLeague = 'all';
    state.detailPage = null;
    return renderPage(true);
  }
  if (action === 'marges-retry') {
    state.margesError = false;
    return ensureMarges();
  }
  if (action === 'movements-retry') {
    if (state.route.name === 'configuration') {
      state.configMovements = null;
      return ensureConfigMovements(state.route.param);
    }
    if (state.route.name === 'match') {
      state.matchMovements = null;
      return ensureMatchMovements(state.route.param);
    }
    return;
  }
  if (action === 'match-retry') {
    state.matchFailed = { ...(state.matchFailed || {}), [state.route.param]: false };
    state.matchMissing = { ...(state.matchMissing || {}), [state.route.param]: false };
    return ensureMatchDetail(state.route.param);
  }

// Le bouton « Suivre » (data-action="follow-edit") ouvre toujours la
  // carte : périmètre de la fiche/ligne pré-rempli (data-cfg/mk/lg/zone),
  // ou suivi existant édité (data-k, depuis Profil).
  if (action === 'follow-edit') {
    if (isDelayedAccess()) {
      toast('Les suivis et alertes Telegram sont réservés aux abonnés Pro.', 'info', { label: 'Voir Pro', href: '#/espace' });
      return;
    }
    haptic('light');
    const existing = el.dataset.k ? state.follows.find((f) => f.k === el.dataset.k) : null;
    state.followDraft = existing ? draftFromFollow(existing) : draftFromDataset(el);
    if (!state.alertsInfo && !state._alertsLoading) await loadAlerts();
    const hadFocus = dialogOpen();
    if (hadFocus) refreshFollowDialog(); else openFollowDialog();
    // Le sélecteur « Configuration » liste aussi les marges : on complète
    // la liste en arrière-plan, sans fermer la carte déjà ouverte.
    ensureMarges();
    return;
  }
  if (action === 'follow-draft-mode') {
    if (state.followDraft) state.followDraft.mode = value;
    return refreshFollowDialog();
  }
  if (action === 'follow-draft-min') {
    if (state.followDraft) state.followDraft.min = value;
    return refreshFollowDialog();
  }
  if (action === 'follow-save') {
    const saved = saveFollowDraft(state.followDraft);
    if (!saved) {
      toast('Choisissez au moins un critère (configuration, marché, ligue ou zone).', 'error');
      return;
    }
    const wasEdit = Boolean(state.followDraft?.oldKey);
    state.followDraft = null;
    closeDialog();
    // Accusé serveur avant toute promesse sur les alertes : un échec de
    // synchronisation est dit tel quel (réessay auto à la réouverture).
    const syncRes = await syncFollows();
    const syncFailed = Boolean(getToken()) && !syncRes;
    if (saved.mode === 'none') toast(syncFailed ? `Suivi enregistré sans alerte : ${followTitle(saved)}. Synchronisation avec le serveur échouée, réessay à la réouverture.` : `Suivi enregistré sans alerte : ${followTitle(saved)}.`);
    else if (syncFailed) toast(`Suivi enregistré localement : ${followTitle(saved)}. Synchronisation des alertes échouée, réessay à la réouverture.`, 'error');
    else if (state.alertsInfo?.actif) toast(`Suivi enregistré : ${followTitle(saved)}. Vos alertes sont actives.`);
    else if (state.alertsInfo?.chat_id_connu === false) toast('Suivi enregistré. Ouvrez le bot pour lier votre chat et activer les alertes.', 'info', { label: 'Ouvrir le bot', href: TELEGRAM_BOT_ALERTS_URL });
    else toast(wasEdit ? 'Suivi mis à jour.' : 'Suivi ajouté. Activez les alertes dans la page Alertes pour être notifié.', 'info', { label: 'Ouvrir Alertes', href: '#/alertes' });
    return renderPage(true);
  }
  if (action === 'follow-delete') {
    const removed = state.follows.find((f) => f.k === state.followDraft?.oldKey);
    const removedIndex = removed ? state.follows.indexOf(removed) : -1;
    if (removed) {
      state.follows = state.follows.filter((f) => f.k !== removed.k);
      saveFollows();
      syncFollows();
    }
    state.followDraft = null;
    closeDialog();
    if (removed) toastRemovedWithUndo(removed, removedIndex);
    return renderPage(true);
  }
  if (action === 'follow-remove') {
    const removed = state.follows.find((f) => f.k === el.dataset.k);
    const removedIndex = state.follows.indexOf(removed);
    state.follows = state.follows.filter((f) => f.k !== el.dataset.k);
    saveFollows();
    syncFollows();
    toastRemovedWithUndo(removed, removedIndex);
    return renderPage(true);
  }
  if (action === 'theme') {
    state.prefs.theme = value;
    savePrefs();
    applyTheme();
    return renderPage(true);
  }
  if (action === 'admin-login') {
    // Bouton de type submit : le listener submit ci-dessous pilote la
    // tentative (clic + Entrée passent par le même chemin).
    if (el.type === 'submit') return;
    return doAdminLogin();
  }
  if (action === 'admin-logout') {
    api.adminLogout();
    state.adminInfo = null;
    state.adminOverview = null;
    state._adminOverviewTried = false;
    toast('Session administrateur fermée.');
    return ensureAdmin();
  }
  if (action === 'admin-reload') {
    state.adminInfo = null;
    state.adminOverview = null;
    state._adminOverviewTried = false;
    return ensureAdmin();
  }
  if (action === 'admin-collect') {
    const date = document.getElementById('admin-date')?.value || state.adminDate || '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { toast('Choisissez une date de collecte valide.'); return; }
    state.adminDate = date;
    state.adminBusy = true;
    renderPage(true);
    try {
      const r = await api.adminCollect(date);
      toast(`Collecte ${r.date} : ${r.observations} observations, ${r.appels} appels${r.termine ? ' — jour terminé.' : ` — suite à partir de ${r.suite ?? '?'}.`}`);
      await refreshAdminOverview();
      await ensureData(true);
    } catch (err) {
      toast(err?.message || 'Collecte impossible.', 'error');
    } finally {
      state.adminBusy = false;
      renderPage(true);
    }
    return;
  }
  if (action === 'alerts-reload') { state._alertsTried = false; return loadAlerts(); }
  if (action === 'alerts-toggle') {
    try {
      const r = await api.setAlertes(!state.alertsInfo?.actif);
      state.alertsInfo = { ...state.alertsInfo, actif: Boolean(r.actif), regles: r.regles || state.alertsInfo?.regles };
      // Réactivation : réaffirmer le périmètre local auprès du serveur.
      if (r.actif) await syncFollows();
      if (r.regles) {
        state.prefs.cap = r.regles.dailyCap;
        state.prefs.quiet = Boolean(r.regles.quietHours);
        savePrefs();
      }
      haptic('light');
      toast(r.actif ? 'Alertes activées.' : 'Alertes désactivées.');
    } catch (err) {
      toast(err?.message || 'Action indisponible hors Telegram.', 'error');
    }
    return renderPage(true);
  }
  if (action === 'alerts-test') {
    try {
      await api.testAlertes();
      toast('Message test envoyé : vérifiez votre chat Telegram.');
    } catch (err) {
      toast(err?.message || 'Message test non délivré.', 'error');
    }
    return;
  }
  if (action === 'alerts-cap') {
    const previous = state.prefs.cap;
    state.prefs.cap = Number(value);
    savePrefs();
    try {
      const r = await api.setAlertRules({ dailyCap: state.prefs.cap });
      if (r?.regles) state.alertsInfo = { ...state.alertsInfo, regles: r.regles };
    } catch {
      state.prefs.cap = previous;
      savePrefs();
      toast('Plafond non enregistré.', 'error');
    }
    return renderPage(true);
  }
  if (action === 'alerts-quiet') {
    const previous = state.prefs.quiet;
    state.prefs.quiet = !previous;
    savePrefs();
    try {
      const r = await api.setAlertRules({ quietHours: state.prefs.quiet });
      if (r?.regles) state.alertsInfo = { ...state.alertsInfo, regles: r.regles };
    } catch {
      state.prefs.quiet = previous;
      savePrefs();
      toast('Réglage non enregistré.', 'error');
    }
    return renderPage(true);
  }
  if (action === 'clear-start') { state.confirmClear = true; return renderPage(true); }
  if (action === 'clear-cancel') { state.confirmClear = false; return renderPage(true); }
  if (action === 'clear-confirm') {
    state.follows = [];
    state.prefs = { ...state.prefs, theme: 'auto', cap: 10, quiet: false };
    state.confirmClear = false;
    saveFollows();
    savePrefs();
    applyTheme();
    syncFollows();
    toast('Données locales supprimées.');
    return renderPage(true);
  }
});

// Brouillon du formulaire promo admin : photographié à chaque
// saisie pour survivre aux re-rendus de page (busy, erreurs,
// listes rafraîchies) au lieu d'être perdu avec le DOM remplacé.
function captureAdminPromoDraft() {
  if (!document.getElementById('promo-admin-code')) return;
  state.adminPromoDraft = {
    code: document.getElementById('promo-admin-code')?.value || '',
    type: document.getElementById('promo-admin-type')?.value || 'percent',
    value: document.getElementById('promo-admin-value')?.value || '',
    maxUses: document.getElementById('promo-admin-max')?.value || '0',
    expiresAt: document.getElementById('promo-admin-expires')?.value || '',
  };
}

document.addEventListener('input', (e) => {
  const id = e.target?.id;
  if (id?.startsWith('promo-admin-')) captureAdminPromoDraft();
  if (id === 'exp-search') {
    state.expQuery = e.target.value;
    state.expMore = false;
    syncHashQuery({ q: e.target.value || null });
    const list = document.getElementById('exp-list');
    if (list && state.data) {
      list.innerHTML = translateHtml(explorerListHtml(state.data));
      const live = document.getElementById('exp-count-live');
      if (live) live.textContent = list.querySelector('.result-count')?.textContent || '';
    }
  }
});

document.addEventListener('change', (e) => {
  if (e.target?.id?.startsWith('promo-admin-')) {
    captureAdminPromoDraft();
    return;
  }
  if (e.target?.id === 'detail-league-select') {
    state.detailLeague = e.target.value || 'all';
    state.detailPage = null;
    renderPage(true);
    return;
  }
  // Listes du dialogue « Personnaliser le suivi » : le brouillon suit le
  // choix, puis le dialogue se redessine (compteur de matchs à venir).
  const field = e.target?.dataset?.followField;
  if (field && state.followDraft) {
    const key = { 'follow-cfg': 'cfg', 'follow-mk': 'mk', 'follow-lg': 'lg', 'follow-zone': 'zone' }[field];
    if (key) {
      state.followDraft[key] = e.target.value || null;
      refreshFollowDialog();
    }
  }
});

window.addEventListener('hashchange', () => {
  const newHash = window.location.hash || '#/';
  let restoreY = null;
  if (newHash !== lastHash) {
    scrollStore.set(lastHash, window.scrollY);
    if (scrollStore.has(newHash)) restoreY = scrollStore.get(newHash);
    if (!backInProgress) {
      state._prevHash = lastHash;
      try { sessionStorage.setItem('tv_prev_hash', lastHash); } catch { /* session non persistée */ }
    }
  }
  backInProgress = false;
  lastHash = newHash;
  state.route = parseRoute();
  applyRouteState();
  renderPage(false);
  if (restoreY != null) window.scrollTo(0, restoreY);
  // Fraîcheur : navigation vers un écran de données = revalidation
  // soumise au TTL (60 s, voir loadObservatoire) — plus de premier
  // instantané servi indéfiniment pendant une longue session.
  if (state.route.name !== 'admin' && state.route.name !== 'introuvable') ensureData(false);
});

// Rafraîchissement périodique + retour au premier plan : même TTL
// côté loadObservatoire, donc au plus un refetch par minute écran
// visible, aucun quand l'onglet est caché. Contrôle toutes les 30 s
// pour que le premier refetch suive le TTL de près (≤ ~90 s).
// Page admin exclue (comme le hashchange ci-dessus) : aucun rendu
// d'arrière-plan pendant la saisie des formulaires administrateur.
// Retour dans l'app après un passage par le bot Telegram : recharge le
// statut des alertes si le chat n'était pas encore lié (ou si le statut
// n'avait pas pu être lu), pour que l'activation se reflète tout seul.
function reloadAlertsOnReturn() {
  if (state.route.name !== 'alertes' && state.route.name !== 'home') return;
  if (!state.proInfo || isDelayedAccess() || state._alertsLoading) return;
  if (state.alertsInfo == null || state.alertsInfo.chat_id_connu === false) {
    state._alertsTried = false;
    loadAlerts();
  }
}
setInterval(() => {
  if (document.visibilityState === 'visible' && !state.loading && state.route.name !== 'admin' && state.route.name !== 'introuvable') ensureData(false);
}, 30_000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.route.name !== 'admin' && state.route.name !== 'introuvable') {
    ensureData(false);
    reloadAlertsOnReturn();
  }
});

/* ---------- Démarrage ---------- */

let telegramWebApp = null;
let telegramBackButton = null;

function syncTelegramBackButton() {
  if (!telegramBackButton) return;
  const mainTabs = ['home', 'explorer', 'espace'];
  if (mainTabs.includes(state.route.name)) telegramBackButton.hide?.();
  else telegramBackButton.show?.();
}

function haptic(kind = 'light') {
  try { telegramWebApp?.HapticFeedback?.impactOccurred(kind); } catch { /* vibrations indisponibles */ }
}

async function initTelegram() {
  const tg = window.Telegram?.WebApp;
  applyTheme();
  // Hors vraie Mini App (script Telegram chargé dans un navigateur sans
  // initData), son thème par défaut ne doit pas écraser la préférence.
  if (!tg?.initData) return;
  state.isTelegram = true;
  telegramWebApp = tg;
  try {
    tg.ready();
    tg.expand();
    // Les couleurs Telegram ne s'appliquent pas : l'app garde son propre
    // fond partout (navigateur et Telegram identiques).
    if (tg.BackButton) {
      telegramBackButton = tg.BackButton;
      tg.BackButton.onClick?.(() => {
        const sectionFallback = { home: '#/', explorer: '#/explorer', cotes: '#/cotes', detecteur: '#/detecteur' }[state.navSection] || '#/';
        const detailFallback = ['home', 'explorer', 'cotes', 'detecteur'].includes(state.navSection) ? sectionFallback : '#/explorer';
        const fallbacks = { configuration: sectionFallback, marge: '#/explorer', croisement: '#/explorer', match: sectionFallback, marche: detailFallback, ligue: detailFallback, zone: detailFallback, admin: '#/espace' };
        const prev = state._prevHash;
        backInProgress = true;
        window.location.hash = prev && prev !== window.location.hash ? prev : (fallbacks[state.route.name] || '#/');
      });
      syncTelegramBackButton();
    }
    const auth = await authenticateTelegram(tg.initData);
    if (auth) state.proInfo = { isPro: auth.is_pro !== false, isAdmin: false, paymentsEnabled: Boolean(auth.payments_enabled), billingConfigured: false, priceStars: Number(auth.pro_price_stars) || 2000, plans: Array.isArray(auth.pro_plans) ? auth.pro_plans : undefined, expiresAt: auth.subscription_expires_at || null, graceUntil: auth.subscription_grace_until || null, nowPaymentsEnabled: Boolean(auth.nowpayments_enabled), cryptoPlans: Array.isArray(auth.crypto_plans) ? auth.crypto_plans : [], usage: auth.usage && typeof auth.usage === 'object' ? { telegram_opens: Number(auth.usage.telegram_opens) || 0, alerts_sent: Number(auth.usage.alerts_sent) || 0 } : null, authenticated: true };
    loadProInfo();
  } catch {
    // Mini App indisponible : l'interface reste utilisable dans le navigateur.
  }
}

initKeyboard();
try { state._prevHash = sessionStorage.getItem('tv_prev_hash') || null; } catch { state._prevHash = null; }
try { const ns = sessionStorage.getItem('tv_nav_section'); if (['home', 'explorer', 'cotes', 'detecteur'].includes(ns)) state.navSection = ns; } catch { /* valeurs par defaut */ }
loadExplorerPrefs();
state.route = parseRoute();
applyRouteState();
renderPage(false);
initTelegram().finally(() => ensureData(false));
