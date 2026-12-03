// État de l'interface. Les suivis et préférences restent locaux au navigateur
// tant que le serveur n'expose pas de table `follows` / `match_follows`.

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

export const KEYS = Object.freeze({ follows: 'tv_fw2', matchFollows: 'tv_mf', profile: 'tv_pf' });

export const state = {
  tab: 'ec',
  eseg: 'en', // en | rs | bi
  per: '30',
  lv: 'all',
  emore: false,
  so: 't', // tri des configurations : t | br | roi | n
  lseg: 'cfg', // cfg | mk | lg | ma (Observatoire)
  lm: { lg: 'all', when: 'all', date: 'all', more: false }, // filtres de la vue Matchs
  cs: null, // configuration ouverte dans sa fiche
  rf: 'all', // filtre des résultats
  rg: 'd', // regroupement des résultats
  rx: {}, // groupes dépliés
  fw: read(KEYS.follows, []), // suivis Lab : {k,cfg,mk,lg,mode,ev,min}
  mf: read(KEYS.matchFollows, []), // suivis de matchs : {id,mk,mode,ev,th}
  fs: 'up',
  re: null, // rendu de la feuille ouverte (pour la rafraîchir après un suivi)
  md: null, // brouillon de suivi de match
  fd: null, // brouillon de suivi Lab
  pf: { theme: 'auto', lang: 'auto', al: true, cap: 10, quiet: false, ...read(KEYS.profile, {}) },
  on: false, // alertes globales
  isTelegram: false,
  data: { ec: null, bi: null, rs: null, lab: null, sources: null, detail: null },
  cache: { ec: null, bi: {}, rs: null, lab: null },
  loading: {},
  error: {},
  ecartIds: {}, // clé de match -> identifiant de signal pour le détail API
};

export const saveFollows = () => write(KEYS.follows, state.fw);
export const saveMatchFollows = () => write(KEYS.matchFollows, state.mf);
export const saveProfile = () => write(KEYS.profile, state.pf);

export function applyTheme() {
  const root = document.documentElement;
  if (state.pf.theme === 'auto') root.removeAttribute('data-theme');
  else root.dataset.theme = state.pf.theme;
}

export function badgeCount() {
  return state.tab === 'lab' ? state.fw.length : state.mf.length;
}
