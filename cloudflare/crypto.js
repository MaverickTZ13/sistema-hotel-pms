// Criptografía nativa 100% compatible con Cloudflare Workers (Web Crypto API) y Node.js 20+
// Sin dependencias de Node.js ni bcrypt en JS puro (evita límites de CPU en Workers).

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const PBKDF2_ITERATIONS = 100000; // Máximo soportado nativamente por Cloudflare Workers
const PBKDF2_KEY_BITS = 256;
const SALT_BYTES = 16;

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64url) {
  let b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) {
    b64 += '=';
  }
  return base64ToBytes(b64);
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Genera un hash seguro PBKDF2-SHA256 con sal aleatoria de 128 bits.
 * Formato: pbkdf2_sha256$<iterations>$<salt_b64>$<hash_b64>
 */
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(String(password)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    PBKDF2_KEY_BITS
  );

  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(new Uint8Array(derivedBits))}`;
}

/**
 * Verifica una contraseña contra un hash PBKDF2-SHA256 en tiempo constante.
 */
export async function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;

  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 100000) {
    return false;
  }

  let salt;
  let expectedBytes;
  try {
    salt = base64ToBytes(parts[2]);
    expectedBytes = base64ToBytes(parts[3]);
  } catch {
    return false;
  }

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(String(password)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    expectedBytes.length * 8
  );

  return constantTimeEqual(new Uint8Array(derivedBits), expectedBytes);
}

function parseExpiresInSeconds(expiresIn) {
  if (typeof expiresIn === 'number' && Number.isFinite(expiresIn)) {
    return Math.max(1, Math.floor(expiresIn));
  }
  const str = String(expiresIn || '12h').trim();
  const match = /^(\d+)\s*([smhd])?$/i.exec(str);
  if (!match) return 12 * 3600;
  const value = Number(match[1]);
  const unit = (match[2] || 's').toLowerCase();
  const multipliers = { s: 1, m: 60, h: 3600, d: 86400 };
  return value * (multipliers[unit] || 1);
}

async function importHmacKey(secret, usages) {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(String(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages
  );
}

/**
 * Firma un JWT con HS256 usando Web Crypto API.
 */
export async function signJwt(payload, secret, expiresIn = '12h') {
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlSec = parseExpiresInSeconds(expiresIn);

  const header = { alg: 'HS256', typ: 'JWT' };
  const fullPayload = {
    ...payload,
    iat: nowSec,
    exp: nowSec + ttlSec,
  };

  const encodedHeader = bytesToBase64Url(textEncoder.encode(JSON.stringify(header)));
  const encodedPayload = bytesToBase64Url(textEncoder.encode(JSON.stringify(fullPayload)));
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const key = await importHmacKey(secret, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, textEncoder.encode(signingInput));
  const encodedSignature = bytesToBase64Url(new Uint8Array(signature));

  return `${signingInput}.${encodedSignature}`;
}

/**
 * Verifica un JWT HS256 (firma y expiración) usando Web Crypto API.
 */
export async function verifyJwt(token, secret) {
  if (typeof token !== 'string') {
    throw new Error('Token inválido.');
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Token malformado.');
  }

  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const header = JSON.parse(textDecoder.decode(base64UrlToBytes(encodedHeader)));
  if (header.alg !== 'HS256') {
    throw new Error('Algoritmo JWT no soportado.');
  }

  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signatureBytes = base64UrlToBytes(encodedSignature);
  const key = await importHmacKey(secret, ['verify']);
  const isValid = await crypto.subtle.verify(
    'HMAC',
    key,
    signatureBytes,
    textEncoder.encode(signingInput)
  );

  if (!isValid) {
    throw new Error('Firma JWT inválida.');
  }

  const payload = JSON.parse(textDecoder.decode(base64UrlToBytes(encodedPayload)));
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === 'number' && nowSec >= payload.exp) {
    throw new Error('Token expirado.');
  }

  return payload;
}
