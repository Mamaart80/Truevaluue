// Point d'entrée de la nouvelle interface (Observatoire uniquement).
// Navigation par ancres (#/...) : chaque écran est une URL partageable,
// le bouton retour du navigateur fonctionne.

import { state, saveFollows, savePrefs, applyTheme } from './modules/state.js';
import { api, authenticateTelegram, getAdminToken } from './modules/api.js';
import {
  loadObservatoire, toggleFollow, syncFollows, loadMatchesPage, loadFollowPage, marketLabel,
} from './modules/core.js';
import { toast, openDialog, closeDialog, dialogOpen, initKeyboard } from './modules/ui.js';
import { currentLang, setLang, translateHtml } from './modules/i18n.js';
import {
  renderHome, renderConfigurationDetail, renderMarketDetail, renderLeagueDetail,
  renderMatchDetail, renderEspace, renderExplorer, renderZoneDetail,
  glossaryHtml, loadingHtml, errorHtml, notFoundHtml,
} from './modules/views.js';

// Trois onglets : Observatoire (accueil façon ancien design), Explorer
// (regroupements dynamiques) et Profil (langue, suivis, alertes, admin).
const NAV = Object.freeze([
  ['home', 'Observatoire', '#/', '<path d="M9 3h6M10 3v6L4 19a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 7h6a1.5 1.5 0 0 1 1.5 1.5V12"/>'],
  ['explorer', 'Explorer', '#/explorer', '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5-2z"/>'],
  ['espace', 'Profil', '#/espace', '<path d="M12 21s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.5-7 10-7 10z"/>'],
]);

const TITLES = {
  home: 'Truevalue — Observatoire des marchés',
  espace: 'Profil — Observatoire',
  explorer: 'Explorer — Observatoire',
  zone: 'Zone — Observatoire',
  configuration: 'Configuration — Observatoire',
  marche: 'Marché — Observatoire',
  ligue: 'Ligue — Observatoire',
  match: 'Match — Observatoire',
  introuvable: 'Introuvable — Observatoire',
};

// Titre propre par fiche (entité comprise quand elle est connue).
function titleFor(name, param, data) {
  const fallback = TITLES[name] || TITLES.home;
  if (!data) return fallback;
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
  return fallback;
}

function parseRoute() {
  // Lancement Mini App Telegram : le client ajoute tgWebAppData,
  // tgWebAppVersion, tgWebAppPlatform… au fragment. Ces paramètres ne
  // sont pas une route : sans ce filtre, toute ouverture depuis
  // Telegram tombait sur la page Introuvable.
  const raw = String(location.hash || '#/').replace(/^#\/?/, '')
    .split('&').filter((part) => !/^tgWebApp\w*=/.test(part)).join('&');
  const [head, ...rest] = raw.split('/');
  const param = rest.length ? decodeURIComponent(rest.join('/')) : null;
  // Les anciennes routes (configurations, marches, ligues, explorer,
  // suivis, reglages) restent acceptées comme alias des trois ecrans.
  const aliases = {
    '': 'home', configuration: 'configuration', marche: 'marche', ligue: 'ligue',
    match: 'match', espace: 'espace', explorer: 'explorer', matchs: 'home', zone: 'zone',
    configurations: 'explorer', marches: 'explorer', ligues: 'explorer',
    suivis: 'espace', reglages: 'espace',
  };
  const presets = { configurations: 'cfg', marches: 'mk', ligues: 'lg' };
  // Route inconnue : page explicite, pas de repli silencieux sur l'accueil.
  const name = aliases[head] || 'introuvable';
  return { name, param, expGroup: presets[head] || null };
}

let lastRouteKey = '';
// Retour contextuel : route précédente de la session (les fiches ouvertes
// en lien direct retombent sur leur page parente logique, data-href).
let lastHash = typeof window !== 'undefined' ? window.location.hash || '#/' : '#/';
let backInProgress = false;

function renderNav() {
  const nav = document.getElementById('nav');
  if (!nav) return;
  const active = state.route.name;
  const activeTab = ['marche', 'ligue', 'zone'].includes(active) ? 'explorer' : ['configuration', 'match'].includes(active) ? 'home' : active;
  nav.innerHTML = translateHtml(NAV.map(([id, label, href, icon]) =>
    `<a href="${href}" class="${activeTab === id ? 'on' : ''}" ${activeTab === id ? 'aria-current="page"' : ''}>
      <svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg><span>${label}</span>
      ${id === 'espace' && state.follows.length ? `<span class="nav-badge">${state.follows.length}</span>` : ''}
    </a>`).join(''));
  const badge = document.getElementById('follow-count');
  if (badge) badge.textContent = state.follows.length ? String(state.follows.length) : '';
  // Chrome statique (index.html) : marque et pied légal suivent la langue.
  const brandSub = document.querySelector('.brand-text small');
  if (brandSub) {
    if (!brandSub.dataset.fr) brandSub.dataset.fr = brandSub.textContent;
    brandSub.textContent = translateHtml(brandSub.dataset.fr);
  }
  document.querySelectorAll('.legal-footer a').forEach((a) => {
    if (!a.dataset.fr) a.dataset.fr = a.textContent;
    a.textContent = translateHtml(a.dataset.fr);
  });
}

/* ---------- Chargements à la demande (pages serveur) ---------- */

let detailPageInflight = null;

async function ensureDetailPage(kind, param, append = false) {
  const when = kind === 'cfg' ? (state.detailWhen || 'past') : 'all';
  const league = kind === 'cfg' ? (state.detailLeague || 'all') : 'all';
  const key = `${kind}:${param}|${when}|${league}`;
  const current = state.detailPage;
  if (!append && current?.key === key) return;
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
    if (state.detailPage?.key === key) state.detailPage.loading = false;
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
    state.configMovements = { code, items: [], total: 0, loading: false };
  }
  if (state.route.name === 'configuration' && state.route.param === code && state.detailTab === 'mouvements') {
    renderPage(true);
  }
}

async function ensureMatchMovements(id) {
  if (!id || state.matchMovements?.fixtureId === id) return;
  state.matchMovements = { fixtureId: id, items: [], loading: true };
  try {
    const payload = await api.movements({ fixtureId: id, limit: 20 });
    state.matchMovements = { fixtureId: id, items: Array.isArray(payload?.items) ? payload.items : [], loading: false };
  } catch {
    state.matchMovements = { fixtureId: id, items: [], loading: false };
  }
  if (state.route.name === 'match' && state.route.param === id) renderPage(true);
}

async function ensureMatchDetail(id) {
  if (!id || state.matchDetailLoading === id || state.matchMissing?.[id]) return;
  state.matchDetailLoading = id;
  try {
    const page = await loadMatchesPage({ fixtureId: id, limit: 1 });
    if (page.matchs[0] && state.data) {
      state.data.matches = [page.matchs[0], ...state.data.matches.filter((x) => x.id !== page.matchs[0].id)];
    } else if (state.data) {
      state.matchMissing = { ...(state.matchMissing || {}), [id]: true };
    }
  } catch {
    // Échec réseau : marquer introuvable pour cette session (pas de boucle
    // de réessais à chaque rendu) ; un rechargement retentera.
    state.matchMissing = { ...(state.matchMissing || {}), [id]: true };
  } finally {
    if (state.matchDetailLoading === id) state.matchDetailLoading = null;
  }
  if (state.route.name === 'match' && state.route.param === id) renderPage(true);
}

async function ensureFollowPages() {
  if (!state.data || state._followPagesLoading) return;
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

function renderPage(preserveScroll = false) {
  // Une sheet ouverte appartient à la page qui l'a ouverte : toute
  // navigation (onglet, retour navigateur, lien profond) la referme.
  if (dialogOpen()) closeDialog();
  const app = document.getElementById('app');
  if (!app) return;
  const scrollY = preserveScroll ? window.scrollY : 0;
  const { name, param } = state.route;
  let html;
  if (!state.data && !state.error) html = loadingHtml();
  else if (!state.data && state.error) html = errorHtml(state.error);
  else {
    const data = state.data;
    if (name === 'configuration' && state.detailTab === 'matchs') ensureDetailPage('cfg', param);
    if (name === 'configuration' && state.detailTab === 'mouvements') ensureConfigMovements(param);
    if (name === 'ligue') ensureDetailPage('league', param);
    if (name === 'zone') ensureDetailPage('zone', param);
    if (name === 'match' && param && !data.matches.find((x) => x.id === param)) ensureMatchDetail(param);
    if (name === 'match' && param) ensureMatchMovements(param);
    switch (name) {
      case 'configuration': html = renderConfigurationDetail(data, param); break;
      case 'marche': html = renderMarketDetail(data, param); break;
      case 'ligue': html = renderLeagueDetail(data, param); break;
      case 'zone': html = renderZoneDetail(data, param); break;
      case 'match': html = param ? renderMatchDetail(data, param) : notFoundHtml('Ce match'); break;
      case 'explorer': html = renderExplorer(data); break;
      case 'espace': html = renderEspace(data); break;
      case 'introuvable': html = notFoundHtml('Cette page'); break;
      default: html = renderHome(data);
    }
  }
  document.documentElement.lang = currentLang();
  app.innerHTML = translateHtml(html);
  renderNav();
  document.title = translateHtml(titleFor(name, param, state.data));
  const routeKey = `${name}:${param || ''}`;
  if (!preserveScroll) {
    window.scrollTo(0, 0);
    app.querySelector('h1')?.focus({ preventScroll: true });
  } else {
    window.scrollTo(0, scrollY);
  }
  if (routeKey !== lastRouteKey) {
    lastRouteKey = routeKey;
    state.detailTab = 'marches';
    state.detailWhen = 'past';
    state.detailLeague = 'all';
    state.matchMore = false;
  }
  if ((name === 'espace' || name === 'home') && !state.alertsInfo && !state._alertsLoading && !state._alertsTried) loadAlerts();
  if (name === 'espace') ensureFollowPages();
  if (name === 'espace') ensureAdmin();
}

async function ensureData(force = false) {
  if (state.loading) return;
  state.loading = true;
  if (force) state.error = null;
  try {
    state.data = await loadObservatoire(force);
    state.loadedAt = Date.now();
    syncFollows();
  } catch (err) {
    state.error = err?.message || 'Données indisponibles.';
  } finally {
    state.loading = false;
    renderPage(true);
  }
}

async function refreshAdminOverview() {
  state._adminOverviewTried = true;
  state.adminOverview = await api.adminOverview().catch(() => null);
  if (!state.adminDate) state.adminDate = new Date().toISOString().slice(0, 10);
}

async function ensureAdmin() {
  if (state._adminLoading) return;
  if (state.adminInfo && !state.adminInfo.isAdmin) return;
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
    state.adminInfo = { isAdmin: false, admin_configured: Boolean(pub?.admin_configured) };
  } finally {
    state._adminLoading = false;
  }
  if (state.route.name === 'espace') renderPage(true);
}

async function loadAlerts() {
  state._alertsTried = true;
  state._alertsLoading = true;
  try {
    state.alertsInfo = await api.alertes();
  } catch {
    state.alertsInfo = null;
  } finally {
    state._alertsLoading = false;
    if (state.route.name === 'espace' || state.route.name === 'home') renderPage(true);
  }
}

/* ---------- Actions ---------- */

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const { action, value } = el.dataset;

  if (action === 'refresh') {
    await ensureData(true);
    toast(state.error ? 'Actualisation impossible.' : 'Données actualisées.');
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
  if (action === 'old-seg') { state.oldSeg = value; return renderPage(true); }
  if (action === 'lang') { setLang(value); return renderPage(true); }
  if (action === 'close-dialog') return closeDialog();
  if (action === 'glossary') return openDialog(glossaryHtml(), 'Comprendre les chiffres');

  if (action === 'exp-reset') {
    state.expMin = '0';
    state.expSort = 't';
    return renderPage(true);
  }
  if (action === 'exp-toggle') { state.expOpen = !state.expOpen; return renderPage(true); }
  if (action === 'exp-group') { state.expGroup = value; return renderPage(true); }
  if (action === 'exp-sort') { state.expSort = value; return renderPage(true); }
  if (action === 'exp-min') { state.expMin = value; return renderPage(true); }
  if (action === 'tab') { state.detailTab = el.dataset.tab || value; return renderPage(true); }
  if (action === 'detail-when') { state.detailWhen = value; state.detailPage = null; return renderPage(true); }
  if (action === 'detail-league') { state.detailLeague = value; state.detailPage = null; return renderPage(true); }
  if (action === 'match-when') { state.matchWhen = value; state.matchMore = false; return renderPage(true); }
  if (action === 'match-league') { state.matchLeague = value; state.matchMore = false; return renderPage(true); }
  if (action === 'match-more') {
    const kind = state.route.name === 'ligue' ? 'league' : state.route.name === 'zone' ? 'zone' : 'cfg';
    ensureDetailPage(kind, state.route.param, true);
    return;
  }

  if (action === 'follow') {
    const added = toggleFollow({
      cfg: el.dataset.cfg || null,
      mk: el.dataset.mk || null,
      lg: el.dataset.lg || null,
    });
    if (added && !state.alertsInfo && !state._alertsLoading) await loadAlerts();
    if (!added) toast('Suivi retiré.');
    else if (state.alertsInfo && state.alertsInfo.chat_id_connu === false) toast('Suivi ajouté. Pour être notifié : envoyez /alertes au bot Telegram, puis activez les alertes dans Profil.');
    else if (state.alertsInfo?.actif) toast('Suivi ajouté — vos alertes sont actives.');
    else toast('Suivi ajouté. Activez les alertes dans Profil pour être notifié.');
    return renderPage(true);
  }
  if (action === 'follow-remove') {
    state.follows = state.follows.filter((f) => f.k !== el.dataset.k);
    saveFollows();
    syncFollows();
    toast('Suivi retiré.');
    return renderPage(true);
  }
  if (action === 'follow-mode') {
    const f = state.follows.find((x) => x.k === el.dataset.k);
    if (f) {
      f.mode = f.mode === 'none' ? 'all' : 'none';
      saveFollows();
      syncFollows();
      renderPage(true);
    }
    return;
  }

  if (action === 'theme') {
    state.prefs.theme = value;
    savePrefs();
    applyTheme();
    return renderPage(true);
  }
  if (action === 'admin-login') {
    const passcode = document.getElementById('admin-passcode')?.value || '';
    if (!passcode) { toast('Saisissez le code administrateur.'); return; }
    state.adminBusy = true;
    renderPage(true);
    try {
      if (state.adminInfo?.admin_configured === false) await api.adminClaim(passcode);
      else await api.adminLogin(passcode);
      state.adminInfo = { isAdmin: true, admin_configured: true };
      state._adminOverviewTried = false;
      await refreshAdminOverview();
      toast('Session administrateur ouverte.');
    } catch (err) {
      toast(err?.message || 'Connexion administrateur impossible.');
    } finally {
      state.adminBusy = false;
      renderPage(true);
    }
    return;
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
      toast(err?.message || 'Collecte impossible.');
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
      if (r.regles) {
        state.prefs.cap = r.regles.dailyCap;
        state.prefs.quiet = Boolean(r.regles.quietHours);
        savePrefs();
      }
      toast(r.actif ? 'Alertes activées.' : 'Alertes désactivées.');
    } catch (err) {
      toast(err?.message || 'Action indisponible hors Telegram.');
    }
    return renderPage(true);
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
      toast('Plafond non enregistré.');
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
      toast('Réglage non enregistré.');
    }
    return renderPage(true);
  }
  if (action === 'clear-start') { state.confirmClear = true; return renderPage(true); }
  if (action === 'clear-cancel') { state.confirmClear = false; return renderPage(true); }
  if (action === 'clear-confirm') {
    api.setAlertes(false).catch(() => null);
    state.follows = [];
    state.prefs = { theme: 'auto', cap: 10, quiet: false };
    state.confirmClear = false;
    saveFollows();
    savePrefs();
    applyTheme();
    syncFollows();
    toast('Données locales supprimées.');
    return renderPage(true);
  }
});

window.addEventListener('hashchange', () => {
  const newHash = window.location.hash || '#/';
  if (!backInProgress && newHash !== lastHash) state._prevHash = lastHash;
  backInProgress = false;
  lastHash = newHash;
  state.route = parseRoute();
  if (state.route.expGroup) state.expGroup = state.route.expGroup;
  renderPage(false);
});

/* ---------- Démarrage ---------- */

async function initTelegram() {
  const tg = window.Telegram?.WebApp;
  applyTheme();
  if (!tg) return;
  state.isTelegram = true;
  try {
    tg.ready();
    tg.expand();
    if (tg.themeParams?.bg_color) document.documentElement.style.setProperty('--bg', tg.themeParams.bg_color);
    if (tg.themeParams?.text_color) document.documentElement.style.setProperty('--tx', tg.themeParams.text_color);
    if (tg.colorScheme) document.documentElement.dataset.theme = tg.colorScheme;
    await authenticateTelegram(tg.initData);
  } catch {
    // Mini App indisponible : l'interface reste utilisable dans le navigateur.
  }
}

initKeyboard();
state.route = parseRoute();
if (state.route.expGroup) state.expGroup = state.route.expGroup;
renderPage(false);
initTelegram().finally(() => ensureData(false));
