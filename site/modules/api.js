// Client API de la nouvelle interface : Observatoire et
// alertes Telegram. Aucune dépendance aux anciennes routes Écarts.

const TOKEN_KEY = 'truevalue.session';
const ADMIN_TOKEN_KEY = 'truevalue.admin';

export function getToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || null;
  } catch {
    return null;
  }
}

export function getAdminToken() {
  try {
    return sessionStorage.getItem(ADMIN_TOKEN_KEY) || null;
  } catch {
    return null;
  }
}

function setAdminToken(token) {
  try {
    if (token) sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
    else sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    // Session admin en mémoire uniquement si le stockage est refusé.
  }
}

// Un GET en 5xx est retente jusqu'a 3 fois avec un court delai : sur
// isolate froid, le 1er calcul peut depasser les limites du Worker
// (1102) le temps que l'isolate charge les observations ; la retentative
// suivante sert alors le resultat chaud au lieu de vider l'ecran.
// Routes lourdes (configurations/performance/patterns) : une seule
// retentative apres 1,2 s — les rafales x3 martelaient des isolats
// froids successifs lors des depassements exceededResources.
async function fetchRetryGet(url, init) {
  const isGet = !init?.method || init.method === 'GET';
  const heavy = /configurations|performance|patterns/.test(String(url || ''));
  const maxRetries = heavy ? 1 : 2;
  let res = await fetch(url, init);
  for (let attempt = 1; isGet && res.status >= 500 && attempt <= maxRetries; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, heavy ? 1200 : 300 * attempt));
    res = await fetch(url, init);
  }
  return res;
}

// Appels authentifiés avec le token admin (séparé du token Telegram,
// qui porte l'identité utilisateur pour les alertes).
async function fetchAdminJson(path, options = {}) {
  const headers = { Accept: 'application/json', ...(options.headers || {}) };
  const token = getAdminToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetchRetryGet(path, { ...options, headers });
  } catch {
    throw new Error('Erreur réseau : vérifiez votre connexion puis réessayez.');
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    // Réponse non JSON : on remonte une erreur lisible ci-dessous.
  }
  if (!res.ok || body?.ok === false) {
    const err = new Error(body?.error || `Erreur serveur (${res.status}).`);
    err.status = res.status;
    throw err;
  }
  return body;
}

function setToken(token) {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Session en mémoire uniquement si le stockage est refusé.
  }
}

async function fetchJson(base, path, options = {}) {
  const headers = { Accept: 'application/json', ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetchRetryGet(`${base}${path}`, { ...options, headers });
  } catch {
    throw new Error('Erreur réseau : vérifiez votre connexion puis réessayez.');
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    // Réponse non JSON : on remonte une erreur lisible ci-dessous.
  }
  if (!res.ok || body?.ok === false) {
    const err = new Error(body?.error || `Erreur serveur (${res.status}).`);
    err.status = res.status;
    throw err;
  }
  return body;
}

// Le préfixe public est /api/observatoire ; /api/lab/v2 reste accepté en repli.
async function requestLab(path, options = {}) {
  try {
    return await fetchJson('/api/observatoire', path, options);
  } catch (err) {
    if (!String(err?.message || '').includes('404')) throw err;
    return fetchJson('/api/lab/v2', path, options);
  }
}

// initData est validé côté serveur ; le client ne fait que le transmettre.
export async function authenticateTelegram(initData) {
  if (!initData) return null;
  try {
    const res = await fetch('/api/auth/telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ initData }),
    });
    if (!res.ok) return null;
    const body = await res.json();
    if (body?.token) setToken(body.token);
    return body?.auth || null;
  } catch {
    return null;
  }
}

const jsonPost = (body) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const api = {
  overview: () => requestLab('/overview'),
  configurations: (params = {}) => requestLab(`/configurations?${new URLSearchParams(params)}`),
  performance: (params = {}) => requestLab(`/performance?${new URLSearchParams(params)}`),
  odds: (light = false) => requestLab(`/odds${light ? '?light=1' : ''}`),
  detector: () => requestLab('/detector'),
  matches: (params = {}) => requestLab(`/matches?${new URLSearchParams(params)}`),
  patterns: () => requestLab('/patterns'),
  movements: (params = {}) => requestLab(`/movements?${new URLSearchParams(params)}`),
  authStatus: () => fetchJson('/api', '/auth/status'),
  checkout: (plan, promoCode) => fetchJson('/api', '/billing/checkout', jsonPost({ ...(plan ? { plan } : {}), ...(promoCode ? { promoCode } : {}) })),
  cryptoCheckout: (plan, promoCode) => fetchJson('/api', '/billing/crypto/checkout', jsonPost({ ...(plan ? { plan } : {}), ...(promoCode ? { promoCode } : {}) })),
  promoValidate: (code) => fetchJson('/api', '/billing/promo/validate', jsonPost({ code })),
  promoRedeem: (code) => fetchJson('/api', '/billing/promo/redeem', jsonPost({ code })),
  affiliateClaim: (code) => fetchJson('/api', '/billing/affiliate/claim', jsonPost({ code })),
  affiliateMe: () => fetchJson('/api', '/billing/affiliate/me'),
  adminStatus: () => fetchAdminJson('/api/auth/status'),
  adminLogin: async (passcode) => {
    const body = await fetchAdminJson('/api/auth/admin/login', jsonPost({ passcode }));
    if (body?.token) setAdminToken(body.token);
    return body;
  },
  adminClaim: async (passcode) => {
    const body = await fetchAdminJson('/api/auth/admin/claim', jsonPost({ passcode }));
    if (body?.token) setAdminToken(body.token);
    return body;
  },
  adminLogout: () => setAdminToken(null),
  // Les listes sont déballées ici : les vues attendent des tableaux
  // (l'enveloppe {ok, codes|affiliates} avait rendu la liste bloquée
  // sur « Chargement… » — l'objet n'est pas un Array).
  adminPromoCodes: async () => (await fetchAdminJson('/api/auth/admin/promo-codes')).codes || [],
  adminCreatePromo: (payload) => fetchAdminJson('/api/auth/admin/promo-codes', jsonPost(payload)),
  adminDisablePromo: (code) => fetchAdminJson('/api/auth/admin/promo-codes/disable', jsonPost({ code })),
  adminAffiliates: async () => (await fetchAdminJson('/api/auth/admin/affiliates')).affiliates || [],
  adminSettleAffiliate: (affiliateId) => fetchAdminJson('/api/auth/admin/affiliates/settle', jsonPost({ affiliateId })),
  adminOverview: () => fetchAdminJson('/api/observatoire/overview'),
  adminCollect: (date) => fetchAdminJson('/api/observatoire/collect', jsonPost({ date })),
  alertes: () => fetchJson('/api/v2', '/alertes'),
  setAlertes: (actif) => fetchJson('/api/v2', '/alertes', jsonPost({ actif })),
  setAlertRules: (regles) => fetchJson('/api/v2', '/alertes', jsonPost({ regles })),
  testAlertes: () => fetchJson('/api/v2', '/alertes', jsonPost({ test: true })),
};
