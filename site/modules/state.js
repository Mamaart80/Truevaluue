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

export const FOLLOW_KEY = 'tv_fw2';
export const PREF_KEY = 'tv_pref2';

export const state = {
  route: { name: 'home', param: null },
  data: null,
  loading: false,
  error: null,
  loadedAt: null,
  follows: read(FOLLOW_KEY, []),
  prefs: { theme: 'auto', lang: 'auto', cap: 10, quiet: false, ...read(PREF_KEY, {}) },
  alertsInfo: null,
  alertsError: false,
  isTelegram: false,
  // Réglages d'écran (non persistés)
  cfgSort: 't',
  cfgQuery: '',
  cfgSample: 'all',
  expGroup: 'cfg', // cfg | mk | lg | mk-lg | cfg-mk | cfg-lg
  expSort: 't',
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
  adminOpen: false,
  adminDate: '',
  // Abonnement Pro (/api/auth/status) : null tant que non chargé.
  proInfo: null,
  proBusy: false,
  expUpcoming: false,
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

const TELEGRAM_THEME_VARS = ['--bg', '--card', '--ink', '--muted', '--accent', '--accent-ink', '--header-bg'];

export function clearTelegramTheme() {
  const style = document.documentElement.style;
  for (const v of TELEGRAM_THEME_VARS) style.removeProperty(v);
}

export function applyTheme() {
  clearTelegramTheme();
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
