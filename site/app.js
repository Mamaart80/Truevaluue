import { api, authenticateTelegram } from './modules/api.js';
import { state, toggleFollow, addLabCompare, removeLabCompare, resetLabFiltres, resetLabMatchFiltres } from './modules/state.js';
import { initSheet, openSheet, closeSheet } from './modules/ui/sheet.js';
import { toast } from './modules/ui/toast.js';
import { esc, FOOT } from './modules/ui/format.js';
import { renderEcarts, renderDetail, markOnboard } from './modules/views/ecarts.js';
import { renderMatchs, matchList } from './modules/views/matchs.js';
import { renderBilan } from './modules/views/bilan.js';
import { renderLabV2, openLabDetail, refreshLabList } from './modules/views/labV2.js';

let currentDetail = null;
let searchTimer = null;

// Change d'onglet du Lab : les filtres de la vue quittée ne doivent jamais
// rester actifs quand on y revient depuis une autre vue.
function setLabVue(vue) {
  if (state.labVue === 'matchs' && vue !== 'matchs') resetLabMatchFiltres();
  state.labVue = vue;
  state.labQuery = '';
  state.labShowAll = false;
}

function applyTheme(tg) {
  const root = document.documentElement;
  const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  if (tg?.themeParams?.bg_color) {
    root.style.setProperty('--bg', tg.themeParams.bg_color);
  }
  if (tg?.themeParams?.text_color) {
    root.style.setProperty('--tx', tg.themeParams.text_color);
  }
  if (tg?.colorScheme) root.dataset.theme = tg.colorScheme;
  else if (dark) root.dataset.theme = 'dark';
}

async function initTelegram() {
  const tg = window.Telegram?.WebApp;
  if (!tg) return;
  state.isTelegram = true;
  try {
    tg.ready();
    tg.expand();
    applyTheme(tg);
    await authenticateTelegram(tg.initData);
  } catch {
    // Mini App indisponible : l'interface reste utilisable dans le navigateur.
  }
}

function view() {
  if (state.tab === 'ma') return renderMatchs();
  if (state.tab === 'bi') return renderBilan();
  if (state.tab === 'lv2') return renderLabV2();
  return renderEcarts();
}

function render() {
  document.getElementById('app').innerHTML = view();
  const activeTab = state.tab === 'lv2' ? state.originTab : state.tab;
  document.querySelectorAll('#nv button').forEach((b) => {
    const active = b.dataset.tab === activeTab;
    b.classList.toggle('on', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
}

async function load() {
  state.loading = true;
  state.error = null;
  render();
  try {
    const common = api.sources().then((s) => {
      state.data.sources = s;
    });
    if (state.tab === 'ec') {
      await Promise.all([common, api.ecarts(state.type).then((d) => { state.data.ec = d; })]);
    } else if (state.tab === 'ma') {
      await Promise.all([common, api.matchs(state.query).then((d) => { state.data.ma = d; })]);
    } else if (state.tab === 'bi') {
      await Promise.all([common, api.bilan().then((d) => { state.data.bi = d; })]);
    } else if (state.tab === 'lv2') {
      const loaders = {
        general: () => api.labOverview(),
        configurations: () => api.labConfigurations(state.labFiltres),
        performance: () => api.labPerformance({ minN: state.labFiltres.minN, market: state.labFiltres.market }),
        convergences: () => api.labConvergences(),
        contradictions: () => api.labContradictions(),
        movements: () => api.labMovements(),
        matchs: () => api.labMatches({ tri: state.labMatchTri, date: state.labMatchDate, league: state.labMatchLeague, source: state.labMatchSource, limit: 200 }),
        patterns: () => api.labPatterns(),
        compare: () => api.labCompare(state.labCompare),
      };
      await Promise.all([
        common,
        (loaders[state.labVue] || loaders.general)().then((d) => { state.data.lv2 = d; }),
      ]);
    } else {
      await common;
    }
  } catch (err) {
    state.error = err?.message || 'Erreur réseau.';
  } finally {
    state.loading = false;
    render();
  }
}

function go(tab) {
  if (tab === 'lv2' && state.tab !== 'lv2') {
    state.originTab = state.tab;
  }
  if (tab !== 'lv2') {
    resetLabMatchFiltres();
    state.labQuery = '';
    state.labShowAll = false;
  }
  state.tab = tab;
  window.scrollTo(0, 0);
  load();
}

async function openDetail(id) {
  openSheet('<p class="sm">Chargement du détail…</p>');
  try {
    currentDetail = await api.ecart(id);
    openSheet(renderDetail(currentDetail));
  } catch (err) {
    openSheet(`<div class="bn down" role="alert">${esc(err?.message || 'Détail indisponible.')}</div><button type="button" class="btn" data-retry-detail="1">Réessayer</button>`);
  }
}

function share(id) {
  const d = currentDetail;
  if (!d || (id && d.id !== id)) return;
  const text = `${d.match?.home} – ${d.match?.away} · ${d.issue} : Betfair ${d.betfair_pct ?? '—'} % contre Polymarket ${d.polymarket_pct ?? '—'} % (valeur nette ${d.valeur_nette_pts ?? '—'} pts). 18+ · aucun gain garanti.`;
  const url = new URL('https://t.me/share/url');
  url.searchParams.set('text', text);
  window.open(url.toString(), '_blank', 'noopener,noreferrer');
  if (navigator.share) {
    navigator.share({ text }).catch(() => {});
    return;
  }
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => toast('Texte copié.'), () => toast('Partage indisponible.'));
    return;
  }
  toast('Partage indisponible.');
}

function glossary() {
  const rows = [
    ['Probabilité Betfair', 'Cote convertie en probabilité, marge du bookmaker retirée (méthode proportionnelle).'],
    ['Prix Polymarket', 'Prix de l’issue : 55 ¢ équivaut à 55 %.'],
    ['Écart', 'Probabilité Betfair sans marge moins prix Polymarket, en points.'],
    ['Valeur nette', 'Écart moins le spread Polymarket (coût d’achat et de vente), en points.'],
    ['Niveau', 'Fort ≥ 4 pts nets, Moyen ≥ 2, Faible < 2. Limité si la liquidité Polymarket est sous 5 000 $. Ce n’est pas une probabilité de gain.'],
    ['Mouvement Betfair', 'Variation depuis l’ouverture, jamais sur 24 h. Seul Polymarket expose un changement 24 h.'],
    ['Intensité', 'Écart entre le favori et le second d’un marché : équilibre, faible, modérée, forte, extrême.'],
    ['Signature', 'Combinaison des favoris de 4 blocs : résultat, BTTS, mi-temps, profil de buts. 72 combinaisons.'],
    ['Confirmé / Infirmé / Remboursé', 'Issue du signal après le score final. Les signaux ne sont pas des paris.'],
    ['Convergence', 'Betfair et Polymarket désignent la même issue comme favorite sur un marché : accord d’analyse, pas un écart exploitable.'],
    ['Score de Brier', 'Mesure de précision d’une probabilité après le match. Plus bas = plus précis.'],
  ];
  openSheet(`<div class="mt">Glossaire</div>${rows.map(([t, d]) => `<div class="rw" style="display:block"><b>${esc(t)}</b><div class="sm">${esc(d)}</div></div>`).join('')}${FOOT}`);
}

async function alertSheet() {
  openSheet('<p class="sm">Chargement des alertes…</p>');
  try {
    const a = await api.alertes();
    const tg = window.Telegram?.WebApp;
    openSheet(`<div class="mt">Alertes Telegram</div>
      <div class="sm">État : ${a.actif ? 'activées' : 'désactivées'} · valeur nette ≥ ${a.regles?.netMinPp ?? 4} pts · liquidité ≥ ${a.regles?.pmMinLiquidityUsd ?? 5000} $ · plafond ${a.regles?.dailyCap ?? 10}/jour.</div>
      <button type="button" class="btn" data-alertes-set="1">${a.actif ? 'Désactiver' : 'Activer'}</button>
      <p class="sm">${esc(tg ? ' Les alertes sont liées à votre compte Telegram.' : ' Ouvrez cette page depuis Telegram pour gérer les alertes.')}</p>${FOOT}`);
    alertSheetState = a.actif;
  } catch (err) {
    openSheet(`<div class="bn down" role="alert">${esc(err?.message || 'Alertes indisponibles.')}</div>${FOOT}`);
  }
}
let alertSheetState = false;

document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.sheetClose) return closeSheet();
  if (b.dataset.tab) return go(b.dataset.tab);
  if (b.dataset.type) {
    state.type = b.dataset.type;
    return load();
  }
  if (b.dataset.sort) {
    state.sort = b.dataset.sort;
    return render();
  }
  if (b.dataset.lv2) {
    setLabVue(b.dataset.lv2);
    return load();
  }
  if (b.dataset.lv2Compare) {
    const code = b.dataset.lv2Compare;
    if (!addLabCompare(code) && !state.labCompare.includes(code)) toast('Le comparateur est limité à 6 codes.');
    closeSheet();
    setLabVue('compare');
    return load();
  }
  if (b.dataset.lv2Code) {
    closeSheet();
    resetLabFiltres();
    setLabVue('configurations');
    state.labQuery = b.dataset.lv2Code;
    return load();
  }
  if (b.dataset.lv2Market) {
    closeSheet();
    resetLabFiltres();
    state.labFiltres.market = b.dataset.lv2Market;
    setLabVue(b.dataset.lv2View || 'configurations');
    return load();
  }
  if (b.dataset.lv2Detail) return openLabDetail(b.dataset.lv2Detail);
  if (b.dataset.lv2Remove) {
    removeLabCompare(b.dataset.lv2Remove);
    return load();
  }
  if (b.dataset.lv2Reset) {
    resetLabFiltres();
    state.labQuery = '';
    state.labShowAll = false;
    return load();
  }
  if (b.dataset.lv2More) {
    state.labShowAll = !state.labShowAll;
    return render();
  }
  if (b.dataset.ob) {
    markOnboard();
    return render();
  }
  if (b.dataset.retry) return load();
  if (b.dataset.retryDetail && currentDetail) return openDetail(currentDetail.id);
  if (b.dataset.id) return openDetail(b.dataset.id);
  if (b.dataset.follow) {
    // Le suivi local d'un match n'a pas d'effet sur les alertes globales :
    // celles-ci se gèrent uniquement depuis la feuille « Gérer mes alertes ».
    const on = toggleFollow(b.dataset.follow);
    toast(on ? 'Suivi activé.' : 'Suivi désactivé.');
    if (currentDetail) openSheet(renderDetail(currentDetail));
    return render();
  }
  if (b.dataset.share) return share(b.dataset.share);
  if (b.dataset.alertes) return alertSheet();
  if (b.dataset.alertesSet) {
    try {
      const r = await api.setAlertes(!alertSheetState);
      toast(r.actif ? 'Alertes activées.' : 'Alertes désactivées.');
      await alertSheet();
    } catch (err) {
      toast(err.message);
    }
    return;
  }
  if (b.id === 'bh') return glossary();
  if (b.id === 'br') {
    await load();
    toast('Données actualisées.');
  }
});

document.addEventListener('change', (e) => {
  const filter = e.target?.dataset?.labFilter;
  if (filter) {
    state.labFiltres[filter] = e.target.value;
    return load();
  }
  const matchFilter = e.target?.dataset?.labMatchFilter;
  if (matchFilter === 'tri') state.labMatchTri = e.target.value;
  else if (matchFilter === 'date') state.labMatchDate = e.target.value;
  else if (matchFilter === 'league') state.labMatchLeague = e.target.value;
  else if (matchFilter === 'source') state.labMatchSource = e.target.value;
  else return;
  state.labShowAll = false;
  load();
});

document.addEventListener('input', (e) => {
  if (e.target.dataset?.labQuery !== undefined) {
    state.labQuery = e.target.value;
    return refreshLabList();
  }
  if (e.target.id !== 'q') return;
  state.query = e.target.value;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    try {
      state.data.ma = await api.matchs(state.query);
      document.getElementById('ml').innerHTML = matchList(state.data.ma.matchs);
    } catch (err) {
      toast(err.message);
    }
  }, 180);
});

initSheet();
initTelegram().finally(load);
