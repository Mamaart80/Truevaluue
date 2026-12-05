/* global process, fetch, AbortSignal, Buffer */
/**
 * Client HTTP minimal pour OddsPortal — module autonome.
 *
 * Les réponses XHR d'OddsPortal sont chiffrées côté serveur : charge utile
 * base64 suivie de « : » et d'un IV hexadécimal (16 octets). Le navigateur
 * déchiffre avec PBKDF2(pass, salt, 1000, SHA-256) -> AES-256-CBC, puis
 * dégonfle (gzip) le JSON. Les constantes sont publiques dans le bundle Next
 * (next.config injecte PASS_B64 / SALT_B64) ; elles restent surchargeables.
 */
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

export const DEFAULT_HEADERS = Object.freeze({
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-GB,en;q=0.9,fr;q=0.8',
  'x-requested-with': 'XMLHttpRequest',
  'x-client-platform': 'next-op',
  'X-language': 'en',
  Referer: 'https://www.oddsportal.com/',
});

const PASS_B64 = process.env.ODDS_PORTAL_PASS_B64 || 'Sio4c1EhcCQ3YURfZlIyeVdAZ0huKjNiVnAjc0FkTGRfaw==';
const SALT_B64 = process.env.ODDS_PORTAL_SALT_B64 || 'NWI5YThmMmMzZTZkMWE0YjdjOGU5ZDBmMWEyYjNjNGQ=';

const isHex16 = (value) => /^[0-9a-fA-F]{32}$/.test(value);

/**
 * Détecte une charge chiffrée et renvoie {ciphertextBase64, ivHex}.
 * Deux formes coexistent : `cipherB64:ivHex` direct, ou une couche de base64
 * autour de cette chaîne (format renvoyé par les endpoints /proxy/).
 */
export function detectEncrypted(text = '') {
  let raw = String(text).trim().replace(/^"|"$/g, '');
  if (!raw || raw.startsWith('{') || raw.startsWith('[') || raw.startsWith('<')) return null;
  if (!raw.includes(':') && /^[A-Za-z0-9+/]+={0,2}$/.test(raw) && raw.length % 4 === 0) {
    const decoded = Buffer.from(raw, 'base64').toString('utf8');
    if (decoded.includes(':')) raw = decoded;
  }
  const separator = raw.lastIndexOf(':');
  if (separator <= 0) return null;
  const ivHex = raw.slice(separator + 1);
  const cipher = raw.slice(0, separator);
  if (!isHex16(ivHex) || !/^[A-Za-z0-9+/]+={0,2}$/.test(cipher)) return null;
  return { ciphertextBase64: cipher, ivHex };
}

/** Déchiffre une couche de réponse XHR OddsPortal. */
function decryptOnce(text, pass, salt) {
  const payload = detectEncrypted(text);
  if (!payload) return { plain: String(text), layers: 0 };
  const key = pbkdf2Sync(pass, salt, 1000, 32, 'sha256');
  const decipher = createDecipheriv('aes-256-cbc', key, Buffer.from(payload.ivHex, 'hex'));
  let plain = Buffer.concat([decipher.update(Buffer.from(payload.ciphertextBase64, 'base64')), decipher.final()]);
  if (plain.length >= 2 && plain[0] === 0x1f && plain[1] === 0x8b) plain = gunzipSync(plain);
  return { plain: plain.toString('utf8'), layers: 1 };
}

/**
 * Déchiffre une réponse XHR ; certaines routes appliquent deux couches (la
 * première couche donne une chaîne JSON contenant la seconde charge chiffrée).
 */
export function decryptPayload(text = '', { passB64 = PASS_B64, saltB64 = SALT_B64 } = {}) {
  const pass = Buffer.from(passB64, 'base64').toString('utf8');
  const salt = Buffer.from(saltB64, 'base64').toString('utf8');
  let current = String(text);
  for (let i = 0; i < 4; i += 1) {
    const { plain, layers } = decryptOnce(current, Buffer.from(pass, 'utf8'), Buffer.from(salt, 'utf8'));
    if (!layers) break;
    current = plain;
  }
  return current;
}

/** Parse une réponse, chiffrée ou non, avec tolérance aux traces de texte. */
export function parseResponse(text = '', options = {}) {
  let plain = decryptPayload(text, options);
  for (let i = 0; i < 4; i += 1) {
    let parsed;
    try {
      parsed = JSON.parse(plain);
    } catch {
      const start = plain.indexOf('{');
      if (start > 0) {
        try {
          parsed = JSON.parse(plain.slice(start));
        } catch {
          break;
        }
      } else break;
    }
    if (typeof parsed !== 'string') return parsed;
    plain = parsed;
  }
  return plain;
}

/** GET simple, avec les en-têtes attendus par le proxy OddsPortal. */
export async function getJson(url, { headers = {}, timeoutMs = 20_000 } = {}) {
  const response = await fetch(url, {
    headers: { ...DEFAULT_HEADERS, ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`OddsPortal HTTP ${response.status} pour ${url}`);
    error.status = response.status;
    error.body = text.slice(0, 300);
    throw error;
  }
  return { status: response.status, text, data: parseResponse(text) };
}
