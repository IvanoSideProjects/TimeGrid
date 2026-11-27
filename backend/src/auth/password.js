// Password hashing with Node's built-in scrypt (no native module, no dependency).
//
// Stored format, self-describing:  scrypt$N$r$p$<salt base64>$<hash base64>
// Because the cost is written INSIDE each hash, the cost can be raised in a few years: old hashes keep
// verifying, and `needsRehash` tells the login route to upgrade them silently at the next successful login.
import crypto from 'node:crypto';
import { unprocessable } from '../lib/errors.js';

export const CURRENT = { N: 32768, r: 8, p: 3, keylen: 64 };       // ~32 MiB and ~0.1-0.3 s per verification
const MAXMEM = 128 * 1024 * 1024;

// scrypt allocates ~32 MiB per call. Two at a time keeps the container well under its memory budget
// even if somebody hammers the login form.
let running = 0;
const waiting = [];
async function slot() {
  if (running >= 2) await new Promise((res) => waiting.push(res));
  running++;
}
function release() {
  running--;
  waiting.shift()?.();
}

function scrypt(password, salt, { N, r, p, keylen }) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password.normalize('NFKC'), salt, keylen, { N, r, p, maxmem: MAXMEM }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  await slot();
  try {
    const key = await scrypt(password, salt, CURRENT);
    return `scrypt$${CURRENT.N}$${CURRENT.r}$${CURRENT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
  } finally { release(); }
}

/** @returns {Promise<{ok: boolean, needsRehash: boolean}>} */
export async function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return { ok: false, needsRehash: false };
  const [, N, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  const params = { N: Number(N), r: Number(r), p: Number(p), keylen: expected.length };
  if (![params.N, params.r, params.p].every(Number.isInteger) || params.N > 1 << 20) return { ok: false, needsRehash: false };
  await slot();
  try {
    const key = await scrypt(password, Buffer.from(saltB64, 'base64'), params);
    const ok = key.length === expected.length && crypto.timingSafeEqual(key, expected);
    return { ok, needsRehash: ok && (params.N !== CURRENT.N || params.r !== CURRENT.r || params.p !== CURRENT.p || params.keylen !== CURRENT.keylen) };
  } finally { release(); }
}

// Verified for unknown logins too, so "no such user" and "wrong password" take the same time.
let dummy;
export async function verifyAgainstDummy(password) {
  dummy ??= await hashPassword(crypto.randomBytes(12).toString('hex'));
  await verifyPassword(password, dummy);
}

export function checkNewPassword(password, login) {
  if (typeof password !== 'string' || password.length < 10) {
    throw unprocessable('WEAK_PASSWORD', 'Le mot de passe doit contenir au moins 10 caractères.');
  }
  if (password.length > 200) throw unprocessable('WEAK_PASSWORD', 'Le mot de passe est trop long.');
  if (password.trim().length < 10) throw unprocessable('WEAK_PASSWORD', 'Le mot de passe ne peut pas être fait d\'espaces.');
  if (login && password.toLowerCase() === String(login).toLowerCase()) {
    throw unprocessable('WEAK_PASSWORD', 'Le mot de passe ne peut pas être identique à l\'identifiant.');
  }
}

/** Readable temporary password for account creation / reset (no look-alike characters). */
export function generateTemporaryPassword() {
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(14);
  let out = '';
  for (let i = 0; i < 14; i++) out += alphabet[bytes[i] % alphabet.length];
  return `${out.slice(0, 4)}-${out.slice(4, 9)}-${out.slice(9)}`;
}
