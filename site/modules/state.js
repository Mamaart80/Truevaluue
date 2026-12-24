// État de la nouvelle interface : Observatoire uniquement.
// Les suivis réutilisent l'ancien format ({k, cfg, mk, lg, mode, ev, min})
// pour ne pas perdre les réglages des utilisateurs existants.

const read = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
};

const write = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Stockage indisponible : l'état reste valable pour cette session.
  }
};

// Visiteur non abonné quand les paiements sont actifs : il voit les données
// retardées de 48 h ; alertes, suivis et temps réel sont réservés Pro.
export function isDelayedAccess() {
  const i = state.proInfo;
  return Boolean(i && i.paymentsEnabled && !i.isPro && !i.isAdmin);
}

export const FOLLOW_KEY = 'tv_fw2';
export const PREF_KEY = 'tv_pref2';

export const state = {
  route: { name: 'home', param: null },
  data: null,
  loading: false,
  error: null,
  loadedAt: null,
  follows: read(FOLLOW_KEY, []),
  prefs: { theme: 'auto', lang: 'auto', cap: 10, quiet: false, oddsFormat: 'pct', ...read(PREF_KEY, {}) },
  alertsInfo: null,
  alertsError: false,
  isTelegram: false,
  // Réglages d'écran (non persistés)
  cfgSort: 't',
  cfgQuery: '',
  cfgSample: 'all',
  expGroup: 'mk', // mk | lg | zone | cfg | mk-lg | cfg-mk | cfg-lg
  expSort: 'ic',
  expMin: '20',
  expQuery: '',
  homeMore: false,
  expMore: false,
  matchWhen: 'up',
  matchLeague: 'all',
  matchQuery: '',
  matchDate: 'all',
  matchMore: false,
  detailTab: 'marches',
  detailWhen: 'past',
  detailLeague: 'all',
  confirmClear: false,
  detailPage: null,
  // Marges (groupes de blocs) chargées à la demande, hors démarrage.
  margesLoading: false,
  margesError: false,
  // Cotes et calibration : chargées uniquement à l'ouverture de #/cotes.
  odds: null,
  oddsTab: 'cotes',
  oddsLeagueMarket: '1x2',
  // Mouvements et résultats (écran Cotes) : marché et variante affichés.
  oddsMouvMarket: '1x2',
  oddsMouvVariante: 'tous',
  oddsLoading: false,
  oddsError: false,
  oddsLoadedAt: null,
  oddsFull: false,
  detector: null,
  detectorLoading: false,
  detectorError: false,
  detectorLoadedAt: null,
  followPages: {},
  matchMissing: {},
  matchFailed: {},
  matchDetailLoading: null,
  followPagesFailed: {},
  adminInfo: null,
  adminOverview: null,
  adminBusy: false,
  adminPasscodeDraft: '',
  adminError: null,
  adminDate: '',
  adminPromoDraft: {},
  adminPromoCodes: null,
  adminAffiliates: null,
  // Abonnement Pro (/api/auth/status) : null tant que non chargé.
  proInfo: null,
  proBusy: false,
  proPlan: 'monthly',
  // Code promo saisi/appliqué (réduction au checkout) et affiliation.
  proPromoDraft: '',
  proPromoApplied: null,
  affiliateInfo: null,
  expUpcoming: false,
  expAdvancedOpen: false,
  expOpen: true,
  navSection: 'home',
  configMovements: null,
  matchMovements: null,
  oldSeg: 'cfg',
  // Brouillon du dialogue « Personnaliser le suivi » (null = fermé).
  followDraft: null,
};

export const saveFollows = () => write(FOLLOW_KEY, state.follows);
export const savePrefs = () => write(PREF_KEY, state.prefs);

// L'app garde son propre thème partout : les couleurs Telegram ne
// sont jamais appliquées en variables inline (fond identique en
// navigateur et dans Telegram).
export function applyTheme() {
  for (const v of ['--bg', '--card', '--ink', '--muted', '--accent', '--accent-ink', '--header-bg']) {
    document.documentElement.style.removeProperty(v);
  }
  const theme = state.prefs.theme;
  if (theme === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.dataset.theme = theme;
  const dark = theme === 'dark'
    || (theme === 'auto' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#0f172a' : '#ffffff');
}

// Clé d'un suivi : configuration | marché | ligue | zone, « * » = critère libre.
export const followKey = (cfg, mk, lg, zone) => `${cfg ?? '*'}|${mk ?? '*'}|${lg ?? '*'}|${zone ?? '*'}`;

export const isFollowing = (cfg, mk, lg, zone) =>
  state.follows.some((f) => f.k === followKey(cfg, mk, lg, zone));
