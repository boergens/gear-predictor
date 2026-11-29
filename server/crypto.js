// Random tokens, hashing, and password storage. Web Crypto only, so the same
// code runs in Cloudflare's runtime and in Node (for the tests).

const enc = new TextEncoder();

// PBKDF2-HMAC-SHA256. 100,000 rounds take about 10 ms of CPU, which is what
// Cloudflare's free plan allows per request; the count is stored with every
// hash, so it can be raised later and old hashes still verify.
export const ITERATIONS = 100_000;

export function toB64u(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64u(text) {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function randomToken(bytes = 32) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return toB64u(b);
}

export async function sha256(text) {
  return toB64u(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text))));
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

export async function hashPassword(password, iterations = ITERATIONS) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  return `pbkdf2-sha256$${iterations}$${toB64u(salt)}$${toB64u(await pbkdf2(password, salt, iterations))}`;
}

// Same time whether the first or the last byte differs.
function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function verifyPassword(password, stored) {
  const [scheme, rounds, salt, hash] = String(stored).split('$');
  const iterations = Number(rounds);
  if (scheme !== 'pbkdf2-sha256' || !Number.isInteger(iterations) || iterations < 1 || iterations > 5_000_000 || !salt || !hash) return false;
  try {
    return sameBytes(await pbkdf2(password, fromB64u(salt), iterations), fromB64u(hash));
  } catch {
    return false;
  }
}

export function needsRehash(stored) {
  return Number(String(stored).split('$')[1]) < ITERATIONS;
}
