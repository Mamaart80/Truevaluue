// État minimal de l'interface : préférences locales protégées par try/catch.

const FOLLOW_KEY = 'truevalue.followed';
const ONBOARD_KEY = 'truevalue.onboarding';
const LAB_COMPARE_KEY = 'truevalue.labCompare';

export const LAB_COMPARE_MAX = 6;
export const DEFAULT_LAB_FILTRES = Object.freeze({ balanced: 'all', intensity: 'all', market: 'all', minN: 100 });

function readList(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Navigation privée ou quota plein : on continue sans persistance.
  }
}

export const state = {
  tab: 'ec',
  type: 'all',
  sort: 'net',
  query: '',
  originTab: 'ec',
  data: { ec: null, bi: null, ma: null, lv2: null, sources: null },
  labVue: 'general',
  labCompare: readList(LAB_COMPARE_KEY).slice(0, LAB_COMPARE_MAX),
  labFiltres: { ...DEFAULT_LAB_FILTRES },
  labQuery: '',
  labShowAll: false,
  labMatchTri: 'date-desc',
  labMatchDate: 'all',
  labMatchLeague: 'all',
  labMatchSource: 'flashscore',
  loading: false,
  error: null,
  isTelegram: false,
  theme: null,
  followed: new Set(readList(FOLLOW_KEY)),
  onboardingDone: (() => {
    try {
      return localStorage.getItem(ONBOARD_KEY) === '1';
    } catch {
      return false;
    }
  })(),
};

export function toggleFollow(id) {
  if (state.followed.has(id)) state.followed.delete(id);
  else state.followed.add(id);
  write(FOLLOW_KEY, [...state.followed]);
  return state.followed.has(id);
}

export function addLabCompare(code) {
  if (typeof code !== 'string' || !code || state.labCompare.includes(code) || state.labCompare.length >= LAB_COMPARE_MAX) return false;
  state.labCompare.push(code);
  write(LAB_COMPARE_KEY, state.labCompare);
  return true;
}

export function removeLabCompare(code) {
  state.labCompare = state.labCompare.filter((c) => c !== code);
  write(LAB_COMPARE_KEY, state.labCompare);
}

export function resetLabFiltres() {
  state.labFiltres = { ...DEFAULT_LAB_FILTRES };
}

export function resetLabMatchFiltres() {
  state.labMatchTri = 'date-desc';
  state.labMatchDate = 'all';
  state.labMatchLeague = 'all';
  state.labMatchSource = 'flashscore';
}

export function markOnboardingDone() {
  state.onboardingDone = true;
  try {
    localStorage.setItem(ONBOARD_KEY, '1');
  } catch {
    // Sans stockage, la carte reste visible pendant cette session seulement.
  }
}
