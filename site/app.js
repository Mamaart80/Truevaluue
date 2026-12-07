import { api, authenticateTelegram } from './modules/api.js';
import { state, saveProfile, applyTheme, badgeCount } from './modules/state.js';
import { initSheet, openSheet, closeSheet, closeCard } from './modules/ui/sheet.js';
import { toast } from './modules/ui/toast.js';
import { esc, FOOT } from './modules/ui/format.js';
import { renderEcarts, renderDetail } from './modules/views/ecarts.js';
import { renderResultDetail } from './modules/views/resultats.js';
import { renderObservatoire, cfgSheet, mkSheet, lgSheet } from './modules/views/observatoire.js';
import { renderProfil, docSheet, deleteAll } from './modules/views/profil.js';
import * as follows from './modules/follows.js';
import { loadSources, loadEcarts, loadEcartDetail, loadBilan, loadResultats, loadLab } from './modules/data.js';
import { translateHtml, setLang, t, currentLang } from './modules/i18n.js';

const ICONS = Object.freeze({
  ec: '<path d="M3 17l5-5 4 4 8-9"/><path d="M15 7h5v5"/>',
  lab: '<path d="M9 3h6M10 3v6L4 19a1.5 1.5 0 0 0 1.3 2h13.4A1.5 1.5 0 0 0 20 19l-6-10V3"/>',
  pf: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
});
const TABS = Object.freeze([['ec', 'Écarts'], ['lab', 'Observatoire'], ['pf', 'Profil']]);
let alertState = false;

function render() {
  const app = document.getElementById('app');
  const nav = document.getElementById('nav');
  if (!app || !nav) return;
  app.innerHTML = translateHtml(state.tab === 'lab' ? renderObservatoire() : state.tab === 'pf' ? renderProfil() : renderEcarts());
  nav.innerHTML = TABS.map(([id, label]) => `<button type="button" data-t="${id}" class="${state.tab === id ? 'on' : ''}" ${state.tab === id ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id]}</svg>${t(label)}</button>`).join('');
  const e = document.getElementById('bfn');
  const n = badgeCount();
  if (e) {
    e.textContent = n || '';
    e.style.display = n ? 'grid' : 'none';
  }
}
state.rerender = render;

const DESCRIPTION =
  'Analyse statistique : Truevalue compare Betfair et Polymarket et suit les résultats. Réservé aux majeurs (18+), à but informatif, sans gain garanti.';

function applyStatic() {
  document.documentElement.lang = currentLang();
  document.title = t('Truevalue — Analyse statistique');
  document.querySelector('meta[name="description"]')?.setAttribute('content', t(DESCRIPTION));
  document.querySelector('meta[property="og:description"]')?.setAttribute('content', t(DESCRIPTION));
  document.querySelector('meta[name="twitter:description"]')?.setAttribute('content', t(DESCRIPTION));
  const labels = { '#bh': 'Glossaire', '#br': 'Actualiser', '[data-a="fw"]': 'Mes suivis', '[data-a="al"]': 'Alertes' };
  for (const [selector, key] of Object.entries(labels)) {
    document.querySelector(selector)?.setAttribute('aria-label', t(key));
  }
  const foot = ['À propos', 'Contact', 'Confidentialité', 'CGU'];
  document.querySelectorAll('#ft a').forEach((a, i) => { a.textContent = t(foot[i]); });
}

const LOADERS = Object.freeze({
  ec: (force) => loadEcarts(force),
  bi: (force) => loadBilan(state.per, force),
  rs: (force) => loadResultats(force),
  lab: (force) => loadLab(force),
});

async function ensure(section, force = false) {
  const loader = LOADERS[section];
  if (!loader) return;
  if (!force && state.loading[section]) return;
  state.loading[section] = true;
  if (force) state.error[section] = null;
  render();
  try {
    state.data[section] = await loader(force);
  } catch (err) {
    state.error[section] = err?.message || 'Données indisponibles.';
  } finally {
    state.loading[section] = false;
    render();
  }
}

async function go(tab) {
  state.tab = tab;
  window.scrollTo(0, 0);
  await loadTab();
}

async function loadTab() {
  if (state.tab === 'ec') {
    const section = state.eseg === 'rs' ? 'rs' : state.eseg === 'bi' ? 'bi' : 'ec';
    await Promise.all([loadSources().then((s) => { state.data.sources = s; }), ensure(section)]);
  } else if (state.tab === 'lab') {
    await Promise.all([loadSources().then((s) => { state.data.sources = s; }), ensure('lab')]);
  } else {
    render();
  }
}

async function refreshAll() {
  await Promise.all([
    loadSources().then((s) => { state.data.sources = s; }),
    ensure('ec', true),
    ensure('rs', true),
    ensure('bi', true),
    ensure('lab', true),
  ]);
  render();
  toast('Données actualisées.');
}

function setEseg(seg) {
  state.eseg = seg;
  state.emore = false;
  loadTab();
}

async function openDetail(id, from) {
  if (from === 'rs') {
    const m = (state.cache.rs?.items || []).find((x) => x.id === id);
    if (m) openSheet(renderResultDetail(m), { label: 'Détail du résultat' });
    return;
  }
  if (from === 'bi') {
    const m = (state.cache.bi[state.per]?.F || []).find((x) => x.id === id);
    if (m) openSheet(renderResultDetail({ ...m, st: 'ft', src: 'Observatoire', res: m.res }), { label: 'Détail du signal' });
    return;
  }
  openSheet('<p class="sm">Chargement du détail…</p>');
  try {
    const m = await loadEcartDetail(id);
    state.re = () => openSheet(renderDetail(m), { label: 'Détail de l’écart' });
    state.re();
  } catch (err) {
    openSheet(`<div class="bn down" role="alert">${esc(err?.message || 'Détail indisponible.')}</div><button type="button" class="cta s" data-retry-detail="1">Réessayer</button>`);
  }
}

function glossary() {
  const rows = [
    ['Écart', 'Probabilité Betfair sans marge moins prix Polymarket, en points.'],
    ['Valeur nette', 'Écart moins le spread Polymarket (coût d’achat et de vente).'],
    ['Niveau', 'Fort ≥ 4 pts nets, Moyen ≥ 2, Faible < 2. Limité si la liquidité Polymarket est sous 5 000 $. Ce n’est pas une probabilité de gain.'],
    ['Précision', 'Qualité des probabilités : jauge pleine = Brier faible. Le score exact figure dans les fiches.'],
    ['ROI simulé', 'Simulation à mise fixe de 1 unité sur des résultats passés. Très instable sur petit échantillon, aucun gain garanti.'],
    ['Brier', 'Mesure de précision d’une probabilité. Plus bas = plus précis.'],
    ['Signature', 'Combinaison des favoris de 4 blocs : résultat, BTTS, mi-temps, profil de buts.'],
    ['Profil de buts', 'Favori de chaque ligne Plus de / Moins de 1,5, 2,5 et 3,5 buts. G1 à G4 résument ces trois directions.'],
    ['En jeu / FT', 'Match en cours avec sa minute de jeu / match terminé.'],
    ['Source du score', 'ESPN en priorité, à défaut la source de données de l’Observatoire.'],
    ['Confirmé / Infirmé / Remboursé', 'Issue du signal après le score final. Les remboursés sont exclus du calcul.'],
  ];
  openSheet(`<h2 style="margin:0 0 8px">Glossaire</h2>${rows.map(([t, d]) => `<div class="row" style="display:block"><b>${esc(t)}</b><div class="sm">${esc(d)}</div></div>`).join('')}${FOOT}`, { label: 'Glossaire' });
}

async function alertSheet() {
  openSheet('<p class="sm">Chargement des alertes…</p>', { label: 'Alertes Telegram' });
  try {
    const a = await api.alertes();
    alertState = Boolean(a.actif);
    const tg = window.Telegram?.WebApp;
    openSheet(`<h2 style="margin:0">Alertes Telegram</h2><p class="sm">État : ${alertState ? 'activées' : 'désactivées'} · valeur nette ≥ ${a.regles?.netMinPp ?? 4} pts · liquidité ≥ ${a.regles?.pmMinLiquidityUsd ?? 5000} $ · plafond ${a.regles?.dailyCap ?? 10}/jour · nouvelles signatures Observatoire incluses.</p>${alertState && a.chat_id_connu === false ? '<p class="sm">Aucun chat Telegram lié pour l’instant : envoyez /alertes à @truvaluebot, sinon rien ne peut vous être livré.</p>' : ''}<button type="button" class="btn" data-alertes-set="1">${alertState ? 'Désactiver' : 'Activer'}</button><p class="sm">${esc(tg ? 'Les alertes sont liées à votre compte Telegram.' : 'Ouvrez cette page depuis Telegram pour gérer les alertes.')}</p>${FOOT}`, { label: 'Alertes Telegram' });
  } catch (err) {
    openSheet(`<div class="bn down" role="alert">${esc(err?.message || 'Alertes indisponibles.')}</div>${FOOT}`);
  }
}

// Synchronise les suivis locaux au serveur : le moteur d'alerte filtre
// alors les écarts (matchs suivis + seuil) et les nouveautés Observatoire
// (configuration/marché/ligue + niveau) au lieu de tout envoyer à tous.
function syncAlertFollows() {
  const followedMatches = state.mf
    .filter((f) => f.mode !== 'none' && !(f.mode === 'custom' && f.ev?.th === false))
    .map((f) => ({ key: f.id, th: f.mode === 'custom' ? (f.th ?? 2) : 0 }));
  const followedObservatoire = state.fw
    .filter((f) => f.mode !== 'none')
    .map((f) => ({
      cfg: f.cfg || null,
      mk: f.mk || null,
      lg: f.lg != null ? (state.cache.lab?.LG?.[f.lg]?.[0] ?? null) : null,
      min: f.min || 'all',
    }));
  return api
    .setAlertRules({ onlyFollowedMatches: true, onlyFollowedObservatoire: true, followedMatches, followedObservatoire })
    .catch(() => {});
}
state.syncAlertFollows = syncAlertFollows;

function applyTelegramTheme(tg) {
  const root = document.documentElement;
  if (tg?.themeParams?.bg_color) root.style.setProperty('--bg', tg.themeParams.bg_color);
  if (tg?.themeParams?.text_color) root.style.setProperty('--tx', tg.themeParams.text_color);
  if (tg?.colorScheme) root.dataset.theme = tg.colorScheme;
  else applyTheme();
}

async function initTelegram() {
  const tg = window.Telegram?.WebApp;
  if (!tg) {
    applyTheme();
    return;
  }
  state.isTelegram = true;
  try {
    tg.ready();
    tg.expand();
    applyTelegramTheme(tg);
    await authenticateTelegram(tg.initData);
  } catch {
    // Mini App indisponible : l'interface reste utilisable dans le navigateur.
  }
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;

  if (d.sheetClose || d.fclose) return closeCard();
  if (d.t) return go(d.t);
  if (d.es) return setEseg(d.es);
  if (d.per) { state.per = d.per; state.emore = false; return ensure('bi', true); }
  if (d.lv) { state.lv = d.lv; return render(); }
  if (d.emore) { state.emore = true; return render(); }
  if (d.rf) { state.rf = d.rf; state.rx = {}; return render(); }
  if (d.rg) { state.rg = d.rg; state.rx = {}; return render(); }
  if (d.rx) { state.rx[d.rx] = true; return render(); }
  if (d.seg) { state.lseg = d.seg; return render(); }
  if (d.so) { state.so = d.so; return render(); }

  // Filtres de la vue Matchs de l'Observatoire.
  if (d.lmlg !== undefined) { state.lm.lg = d.lmlg; state.lm.more = false; return render(); }
  if (d.lmw) { state.lm.when = d.lmw; state.lm.more = false; return render(); }
  if (d.lmdate) { state.lm.date = d.lmdate; state.lm.more = false; return render(); }
  if (d.lmmore) { state.lm.more = true; return render(); }

  // Suivis Lab (carte de réglages par-dessus la fiche).
  if (d.fc) {
    const [c, m, l] = d.fc.split('|');
    return follows.openCardFc(c === '*' ? null : c, m === '*' ? null : m, l === '*' ? null : +l);
  }
  if (d.fm) { state.fd.mode = d.fm; return follows.drawCard(); }
  if (d.fe) { state.fd.ev[d.fe] = !state.fd.ev[d.fe]; return follows.drawCard(); }
  if (d.fn) { state.fd.min = d.fn; return follows.drawCard(); }
  if (d.fsave) return follows.saveF();
  if (d.fdel) return follows.delF();
  if (d.fs) { state.fs = d.fs; return openSheet(follows.fwSheet(), { label: 'Mes suivis' }); }
  if (d.fo) {
    const f = state.fw.find((x) => x.k === d.fo);
    if (!f) return;
    if (f.cfg) return openSheet(cfgSheet(f.cfg, { tab: f.lg != null ? 'ma' : 'mk', lg: f.lg ?? 'all' }), { label: 'Configuration' });
    return openSheet(f.lg != null ? lgSheet(f.lg) : mkSheet(f.mk), { label: 'Détail du suivi' });
  }

  // Suivis de matchs.
  if (d.mf) return follows.openMF(d.mf);
  if (d.mfk !== undefined) {
    const k = d.mfk;
    const m = (state.cache.ec?.matches || []).find((x) => x.id === state.md?.id);
    if (k === '') state.md.mk = [];
    else {
      state.md.mk = state.md.mk.includes(k) ? state.md.mk.filter((x) => x !== k) : [...state.md.mk, k];
      if (m && state.md.mk.length === m.mk.length) state.md.mk = [];
    }
    return follows.drawMF();
  }
  if (d.mfm) { state.md.mode = d.mfm; return follows.drawMF(); }
  if (d.mfe) { state.md.ev[d.mfe] = !state.md.ev[d.mfe]; return follows.drawMF(); }
  if (d.mft) { state.md.th = Number(d.mft); return follows.drawMF(); }
  if (d.mfs) return follows.saveMF();
  if (d.mfd) return follows.delMF();

  // Fiches de l'Observatoire.
  if (d.cfg) return openSheet(cfgSheet(d.cfg, { tab: d.cft || 'mk', lg: d.cfl ?? 'all', when: d.cfw || 'up' }), { label: 'Configuration' });
  if (d.mk) return openSheet(mkSheet(d.mk), { label: 'Marché' });
  if (d.lg) return openSheet(lgSheet(Number(d.lg)), { label: 'Ligue' });
  if (d.cst) {
    state.cs.tab = d.cst;
    if (d.cl !== undefined) state.cs.lg = d.cl;
    if (d.cw) state.cs.when = d.cw;
    state.cs.more = false;
    return openSheet(cfgSheet(state.cs.code), { label: 'Configuration' });
  }
  if (d.cw) { state.cs.when = d.cw; state.cs.more = false; return openSheet(cfgSheet(state.cs.code), { label: 'Configuration' }); }
  if (d.cl !== undefined) { state.cs.lg = d.cl; state.cs.more = false; return openSheet(cfgSheet(state.cs.code), { label: 'Configuration' }); }
  if (d.cmore) { state.cs.more = true; return openSheet(cfgSheet(state.cs.code), { label: 'Configuration' }); }

  if (d.id) return openDetail(d.id, d.from);
  if (d.retry) return refreshAll();
  if (d.retryDetail && state.re) return state.re();

  if (d.lang) {
    setLang(d.lang);
    applyStatic();
    render();
    if (document.body.classList.contains('o')) state.re?.();
    return;
  }
  if (d.pft) { state.pf.theme = d.pft; saveProfile(); applyTheme(); return render(); }
  if (d.pf) {
    // Les réglages de notifications sont synchronisés au serveur (sinon
    // l'interrupteur ne ferait que changer une préférence locale).
    state.pf[d.pf] = !state.pf[d.pf];
    saveProfile();
    const view = state.pf[d.pf];
    if (d.pf === 'al') {
      api.setAlertes(view).catch((err) => {
        state.pf.al = !view;
        saveProfile();
        toast(err?.message || 'Alertes indisponibles hors Telegram.');
        render();
      });
    } else if (d.pf === 'quiet') {
      api.setAlertRules({ quietHours: view }).catch(() => {
        state.pf.quiet = !view;
        saveProfile();
        render();
      });
    }
    return render();
  }
  if (d.pfc) {
    const previousCap = state.pf.cap;
    state.pf.cap = Number(d.pfc);
    saveProfile();
    const cap = state.pf.cap;
    api.setAlertRules({ dailyCap: cap }).catch(() => {
      state.pf.cap = previousCap;
      saveProfile();
      render();
    });
    return render();
  }
  if (d.doc) return openSheet(docSheet(d.doc), { label: 'Information' });
  if (d.pa) {
    const x = d.pa;
    if (x === 'mf') return openSheet(follows.mfSheet(), { label: 'Matchs suivis' });
    if (x === 'fw') { state.fs = 'up'; return openSheet(follows.fwSheet(), { label: 'Mes suivis' }); }
    if (x === 'gloss') return glossary();
    if (x === 'exp') return toast('Export demandé : le fichier sera envoyé sur Telegram.');
    if (x === 'del') return openSheet(docSheet('del'), { label: 'Suppression' });
    if (x === 'delok') { api.setAlertes(false).catch(() => {}); deleteAll(); return render(); }
    return toast('Bientôt disponible.');
  }

  if (b.id === 'bh') return glossary();
  if (b.id === 'br') return refreshAll();
  const a = d.a;
  if (a === 'al') return alertSheet();
  if (a === 'cl') return closeSheet();
  if (a === 'fw') {
    if (state.tab === 'lab') { state.fs = 'up'; return openSheet(follows.fwSheet(), { label: 'Mes suivis' }); }
    return openSheet(follows.mfSheet(), { label: 'Matchs suivis' });
  }
  if (d.alertes) return alertSheet();
  if (d.alertesSet) {
    try {
      const r = await api.setAlertes(!alertState);
      toast(r.actif ? 'Alertes activées.' : 'Alertes désactivées.');
      return alertSheet();
    } catch (err) {
      return toast(err?.message || 'Action indisponible.');
    }
  }
});

document.addEventListener('change', (e) => {
  const t = e.target?.dataset?.fsel;
  if (!t || !state.fd) return;
  const v = e.target.value;
  state.fd[t] = v === '' ? null : t === 'lg' ? Number(v) : v;
  follows.drawCard();
});

applyStatic();
initSheet();
initTelegram().finally(loadTab);
