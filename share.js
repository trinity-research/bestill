// "Ask someone I trust": share one entry through an end-to-end encrypted link.
//
// Open link:   #share=<id>.<secret>      key = the secret itself (anyone with the link can read)
// With phrase: #share=<id>.<secret>.p    key = PBKDF2(phrase, salt = secret). The link alone is useless.
//
// The link's #fragment is never sent to any server. For phrase-protected shares the browser also
// derives an "auth" value from the phrase; the server keeps only its hash and refuses to hand out
// the ciphertext without it, destroying the share after 5 wrong tries.

import { fromB64, openJSON, sealJSON, toB64 } from './crypto.js';
import { apiUrl } from './config.js';

const enc = new TextEncoder();
const PHRASE_ITERATIONS = 300_000;
const b64url = (bytes) => toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => fromB64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));

export const normalizePhrase = (p) => p.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

async function importKey(keyStr) {
  return crypto.subtle.importKey('raw', unb64url(keyStr), { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function sha256hex(s) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Derive { keyStr, auth } from a phrase and the link secret. */
async function fromPhrase(phrase, secret) {
  const base = await crypto.subtle.importKey('raw', enc.encode(normalizePhrase(phrase)), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: unb64url(secret), iterations: PHRASE_ITERATIONS, hash: 'SHA-256' }, base, 512),
  );
  return { keyStr: b64url(bits.slice(0, 32)), auth: b64url(bits.slice(32)) };
}

async function call(method, path, { body, token, auth } = {}) {
  let res;
  try {
    res = await fetch(apiUrl(path), {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { 'x-share-token': token } : {}),
        ...(auth ? { 'x-share-auth': auth } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    const e = new Error('You seem to be offline. Try again when you’re connected.');
    e.offline = true;
    throw e;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error || 'Something went wrong. Try again in a bit.');
    Object.assign(e, { status: res.status, needsPhrase: !!data.needsPhrase, locked: !!data.locked });
    throw e;
  }
  return data;
}

export function shareLink(share) {
  return `${location.origin}${location.pathname}#share=${share.id}.${share.secret || share.key}${share.protected ? '.p' : ''}`;
}

/**
 * Create a share. Pass `phrase` to require the agreed phrase as well as the link.
 * Returns the record to keep inside the encrypted entry.
 */
export async function createShare({ text, note, reflection, created, phrase, to }) {
  const secret = b64url(crypto.getRandomValues(new Uint8Array(32)));
  let keyStr = secret;
  let authHash = null;
  if (phrase) {
    const d = await fromPhrase(phrase, secret);
    keyStr = d.keyStr;
    authHash = await sha256hex(d.auth);
  }
  const box = await sealJSON(await importKey(keyStr), { v: 1, text, note: note || '', reflection: reflection || null, created }, 'share:entry');
  const { id, token, expires } = await call('POST', 'api/share', { body: { box, authHash } });
  return { id, token, key: keyStr, secret, protected: !!phrase, to: to || null, expires, created: new Date().toISOString() };
}

/**
 * Ask someone for "a note for hard days". Uses the same encrypted share/reply channel.
 * The request itself holds only the asker's name and a prompt.
 */
export async function createNoteRequest({ fromName, to }) {
  const secret = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const box = await sealJSON(await importKey(secret), { v: 1, type: 'note-request', fromName: fromName || '' }, 'share:entry');
  const { id, token, expires } = await call('POST', 'api/share', { body: { box } });
  return { id, token, key: secret, secret, protected: false, to: to || null, expires, created: new Date().toISOString() };
}

/** Read #share=<id>.<secret>[.p] from the address bar, if present. */
export function parseShareHash(hash = location.hash) {
  const m = /^#share=([A-Za-z0-9_-]{16,40})\.([A-Za-z0-9_-]{40,50})(\.p)?$/.exec(hash);
  return m ? { id: m[1], secret: m[2], protected: !!m[3] } : null;
}

/** Credentials for the person who received the link. Phrase required when the link is protected. */
export async function credentials(link, phrase) {
  if (!link.protected) return { keyStr: link.secret, auth: null };
  return fromPhrase(phrase, link.secret);
}

/** Returns { answered: true } or { content, expires }. Errors carry .needsPhrase / .locked. */
export async function openShared(link, creds) {
  const data = await call('GET', `api/share/${link.id}`, { auth: creds.auth });
  if (data.answered) return { answered: true };
  try {
    const content = await openJSON(await importKey(creds.keyStr), data.box, 'share:entry');
    return { content, expires: data.expires };
  } catch {
    throw new Error('This link looks incomplete. Ask them to send it again.');
  }
}

export async function sendReply(link, creds, { name, text }) {
  const box = await sealJSON(await importKey(creds.keyStr), { v: 1, name: name || '', text, sent: new Date().toISOString() }, 'share:reply');
  return call('POST', `api/share/${link.id}/reply`, { body: { box }, auth: creds.auth });
}

/**
 * For the writer. Returns { status: 'waiting' | 'gone' | 'locked' } or { status: 'replied', reply }.
 * This only reads. The caller saves the reply into the journal first, then calls stopSharing()
 * to delete the server copy, so a reply can't be lost between the two steps.
 */
export async function collectReply(share) {
  let data;
  try {
    data = await call('GET', `api/share/${share.id}/reply`, { token: share.token });
  } catch (e) {
    if (e.status === 404) return { status: 'gone' };
    throw e;
  }
  if (data.locked) return { status: 'locked' };
  if (!data.reply) return { status: 'waiting' };
  const reply = await openJSON(await importKey(share.key), data.reply, 'share:reply');
  return { status: 'replied', reply };
}

/** Delete the server copy (after a reply is saved, or to stop sharing). */
export async function stopSharing(share) {
  return call('DELETE', `api/share/${share.id}`, { token: share.token });
}
