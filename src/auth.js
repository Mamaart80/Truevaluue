// Authentification serveur (Telegram initData HMAC, session Bearer, admin scrypt)
// et filtrage serveur du contenu Pro.

import crypto from 'node:crypto';


// Secret éphémère généré paresseusement au premier usage (dans un handler) :
// le runtime Workers interdit la génération aléatoire en portée globale, au
// chargement du module. Sur Node, le comportement est inchangé (un secret
// par processus, stable ensuite). En production Workers, définir le secret
// SESSION_SECRET pour des sessions stables entre isolates.
let ephemeralSessionSecret = null;

function getSessionSecret() {
  const envSecret = process.env?.SESSION_SECRET;
  if (typeof envSecret === 'string' && envSecret.trim().length >= 16) {
    return envSecret.trim();
  }
  if (!ephemeralSessionSecret) {
    ephemeralSessionSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralSessionSecret;
}

function b64urlEncode(input) {
  return Buffer.from(input).toString('base64url');
}

function b64urlDecode(input) {
  return Buffer.from(String(input || ''), 'base64url').toString('utf8');
}

export function signSessionToken(claims, ttlSecs = 7 * 24 * 3600) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = b64urlEncode(JSON.stringify({ alg: 'HS256', typ: 'TV' }));
  const payload = b64urlEncode(
    JSON.stringify({
      ...claims,
      iat: nowSec,
      exp: nowSec + ttlSecs,
    })
  );
  const signingInput = `${header}.${payload}`;
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(signingInput)
    .digest('base64url');
  return `${signingInput}.${sig}`;
}

export function verifySessionToken(token) {
  if (typeof token !== 'string' || !token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  if (!header || !payload || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`${header}.${payload}`)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(b64urlDecode(payload));
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.exp !== 'number' || parsed.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function extractBearerToken(req) {
  const h = req?.headers?.authorization;
  if (typeof h !== 'string') return null;
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

export function verifyTelegramInitData(initData, botToken, maxAgeSecs = 86400) {
  if (typeof initData !== 'string' || !initData.trim()) {
    return { ok: false, error: 'initData Telegram manquant.' };
  }
  if (typeof botToken !== 'string' || !botToken.trim()) {
    return { ok: false, error: 'TELEGRAM_BOT_TOKEN non configuré sur le serveur.' };
  }

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) {
    return { ok: false, error: 'Signature Telegram invalide.' };
  }

  const authDate = Number.parseInt(params.get('auth_date') || '', 10);
  if (!Number.isFinite(authDate)) {
    return { ok: false, error: 'Horodatage Telegram manquant.' };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (nowSec - authDate > maxAgeSecs || authDate - nowSec > 300) {
    return { ok: false, error: 'Session Telegram expirée, veuillez rouvrir la Mini App.' };
  }

  const entries = [];
  for (const [k, v] of params.entries()) {
    if (k === 'hash') continue;
    entries.push([k, v]);
  }
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken.trim())
    .digest();
  const computedHex = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  const hashBuf = Buffer.from(hash.toLowerCase(), 'hex');
  const compBuf = Buffer.from(computedHex.toLowerCase(), 'hex');
  if (hashBuf.length !== compBuf.length || !crypto.timingSafeEqual(hashBuf, compBuf)) {
    return { ok: false, error: 'Authentification Telegram refusée.' };
  }

  let user = null;
  const rawUser = params.get('user');
  if (rawUser) {
    try {
      const parsed = JSON.parse(rawUser);
      if (parsed && (typeof parsed.id === 'number' || typeof parsed.id === 'string')) {
        user = {
          id: String(parsed.id),
          username: typeof parsed.username === 'string' ? parsed.username : null,
          first_name: typeof parsed.first_name === 'string' ? parsed.first_name : null,
          language_code: typeof parsed.language_code === 'string' ? parsed.language_code : null,
        };
      }
    } catch {
      return { ok: false, error: 'Profil utilisateur Telegram illisible.' };
    }
  }
  if (!user) {
    return { ok: false, error: 'Utilisateur Telegram introuvable dans initData.' };
  }

  // start_param (lien t.me/bot?start=…) : fait partie des données
  // signées vérifiées ci-dessus — exploitable pour l'affiliation.
  const startParamRaw = params.get('start_param');
  const startParam = typeof startParamRaw === 'string' && startParamRaw ? startParamRaw.slice(0, 64) : null;
  return { ok: true, user, authDate, startParam };
}

export function hashPasscode(passcode) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(passcode), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPasscodeHash(passcode, storedHash) {
  if (typeof passcode !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexDigest] = parts;
  if (!salt || !hexDigest) return false;
  try {
    const derived = crypto.scryptSync(passcode, salt, 64);
    const expected = Buffer.from(hexDigest, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function verifyEnvPasscode(candidate, expected) {
  if (typeof candidate !== 'string' || typeof expected !== 'string' || !expected) return false;
  const a = crypto.createHash('sha256').update(candidate).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}
