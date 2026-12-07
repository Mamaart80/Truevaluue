// Client API v2 :aucun accès direct aux routes dépréciées, erreurs réseau explicites.

const TOKEN_KEY = 'truevalue.session';

export function getToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || null;
  } catch {
    return null;
  }
}

export function setToken(token) {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Stockage indisponible : la session reste valable pour cette page.
  }
}

async function fetchJson(base, path, options = {}) {
  const headers = { Accept: 'application/json', ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetch(`${base}${path}`, { ...options, headers });
  } catch {
    throw new Error('Erreur réseau : vérifiez la connexion puis réessayez.');
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    // Réponse non JSON : on remonte une erreur lisible.
  }
  if (!res.ok || body?.ok === false) {
    throw new Error(body?.error || `Erreur réseau (${res.status}).`);
  }
  return body;
}

async function request(path, options = {}) {
  return fetchJson('/api/v2', path, options);
}

async function requestLab(path, options = {}) {
  // Nouveau nom public : l'ancien préfixe reste accepté en repli pour une
  // version déjà déployée qui ne connaîtrait pas encore /api/observatoire.
  try {
    return await fetchJson('/api/observatoire', path, options);
  } catch (err) {
    if (!String(err?.message || '').includes('404')) throw err;
    return fetchJson('/api/lab/v2', path, options);
  }
}

// initData est validé côté serveur par auth.js ; le front ne fait que le transmettre.
export async function authenticateTelegram(initData) {
  if (!initData) return null;
  const res = await fetch('/api/auth/telegram', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData }),
  });
  if (!res.ok) return null;
  const body = await res.json();
  if (body?.token) setToken(body.token);
  return body?.auth || null;
}

export const api = {
  ecarts: (type = 'all') => request(`/ecarts?type=${encodeURIComponent(type)}`),
  ecart: (id) => request(`/ecarts/${encodeURIComponent(id)}`),
  matchs: (q = '') => request(`/matchs?q=${encodeURIComponent(q)}`),
  bilan: (periode = '30') => request(`/bilan?periode=${encodeURIComponent(periode)}`),
  // Résultats : ESPN d'abord, repli sur la source de l'Observatoire (côté serveur).
  resultats: (params = {}) => request(`/resultats?${new URLSearchParams(params)}`),
  sources: () => request('/sources/status'),
  alertes: () => request('/alertes'),
  // Le chat_id n'est jamais envoyé par le client : seul le bot le connaît.
  setAlertes: (actif, regles = null) =>
    request('/alertes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actif, ...(regles ? { regles } : {}) }),
    }),
  setAlertRules: (regles) =>
    request('/alertes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regles }),
    }),
  // Observatoire des marchés (ex-Lab v2) — Flashscore (source unique).
  labOverview: () => requestLab('/overview'),
  labConfigurations: (params = {}) => requestLab(`/configurations?${new URLSearchParams(params)}`),
  labPerformance: (params = {}) => requestLab(`/performance?${new URLSearchParams(params)}`),
  labConvergences: () => requestLab('/convergences'),
  labContradictions: () => requestLab('/contradictions'),
  labMovements: () => requestLab('/movements'),
  labMatches: (params = {}) => requestLab(`/matches?${new URLSearchParams(params)}`),
  labPatterns: () => requestLab('/patterns'),
  labCompare: (codes = []) => requestLab(`/compare?codes=${encodeURIComponent(codes.join(','))}`),
};
