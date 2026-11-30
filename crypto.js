// BeStill — client-side encryption.
// Everything a person writes is encrypted on their device with AES-256-GCM before it is stored.
// Keys are derived from their passcode with PBKDF2-SHA256. Nothing here ever leaves the device.

const enc = new TextEncoder();
const dec = new TextDecoder();

export const KDF_ITERATIONS = 600_000; // OWASP 2023 guidance for PBKDF2-SHA256

export class BadPasscodeError extends Error {
  constructor() {
    super('That passcode did not open the journal.');
    this.name = 'BadPasscodeError';
  }
}

export function toB64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s);
}

export function fromB64(str) {
  const s = atob(str);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function randomId() {
  return toB64(randomBytes(12)).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' }[c]));
}

async function deriveKek(passcode, salt, iterations) {
  const base = await crypto.subtle.importKey(
    'raw',
    enc.encode(passcode.normalize('NFKC')),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey'],
  );
}

/**
 * Create a new random data key and a "lock record" that wraps it with the passcode.
 * The data key is what actually encrypts entries; the passcode only unwraps it,
 * so changing a passcode never requires re-encrypting the whole journal.
 */
export async function createLock(passcode, iterations = KDF_ITERATIONS) {
  const dataKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ]);
  const record = await wrapWithPasscode(dataKey, passcode, iterations);
  // Keep only a non-extractable copy in memory from here on.
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', dataKey));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  raw.fill(0);
  return { record, key };
}

async function wrapWithPasscode(extractableKey, passcode, iterations = KDF_ITERATIONS) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const kek = await deriveKek(passcode, salt, iterations);
  const wrapped = await crypto.subtle.wrapKey('raw', extractableKey, kek, { name: 'AES-GCM', iv });
  return { kdf: 'PBKDF2-SHA256', iterations, salt: toB64(salt), iv: toB64(iv), wrapped: toB64(wrapped) };
}

/** Unwrap a lock record. Throws BadPasscodeError if the passcode is wrong. */
export async function openLock(record, passcode, { extractable = false } = {}) {
  const kek = await deriveKek(passcode, fromB64(record.salt), record.iterations);
  try {
    return await crypto.subtle.unwrapKey(
      'raw',
      fromB64(record.wrapped),
      kek,
      { name: 'AES-GCM', iv: fromB64(record.iv) },
      { name: 'AES-GCM', length: 256 },
      extractable,
      ['encrypt', 'decrypt'],
    );
  } catch {
    throw new BadPasscodeError();
  }
}

/** Re-wrap the same data key under a new passcode. */
export async function changeLockPasscode(record, oldPasscode, newPasscode) {
  const key = await openLock(record, oldPasscode, { extractable: true });
  return wrapWithPasscode(key, newPasscode, record.iterations);
}

/** Encrypt any JSON value. `context` is bound as additional data so ciphertexts can't be swapped around. */
export async function sealJSON(key, value, context) {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(context) },
    key,
    enc.encode(JSON.stringify(value)),
  );
  return { iv: toB64(iv), ct: toB64(ct) };
}

export async function openJSON(key, box, context) {
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(box.iv), additionalData: enc.encode(context) },
    key,
    fromB64(box.ct),
  );
  return JSON.parse(dec.decode(pt));
}
