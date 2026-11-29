// BeStill — the journal vault.
//
// Two locks:
//   Lock 1 (journal passcode) encrypts every entry and the person's settings.
//   Lock 2 (optional inner passphrase) adds a second layer of encryption to "sealed" entries.
//   A sealed entry is encrypted with the inner key, and that ciphertext is encrypted again with the outer key.
//   Opening the journal does not open sealed entries; they need the second passphrase too.
//
// Storage is a single JSON blob in localStorage. Every field that holds words the person wrote is ciphertext.

import {
  BadPasscodeError,
  changeLockPasscode,
  createLock,
  openJSON,
  openLock,
  randomId,
  sealJSON,
} from './crypto.js';

export { BadPasscodeError };

export const STORE_KEY = 'still.vault.v1';
export const ATTEMPTS_KEY = 'still.attempts.v1';
export const WIPE_AFTER = 10;

export function hasVault(storage) {
  return storage.getItem(STORE_KEY) !== null;
}

export function readVault(storage) {
  const raw = storage.getItem(STORE_KEY);
  return raw ? JSON.parse(raw) : null;
}

function writeVault(storage, vault) {
  storage.setItem(STORE_KEY, JSON.stringify(vault));
}

export function eraseVault(storage) {
  storage.removeItem(STORE_KEY);
  storage.removeItem(ATTEMPTS_KEY);
}

// ---- Wrong-passcode throttling -------------------------------------------------

export function attemptStatus(storage) {
  try {
    return JSON.parse(storage.getItem(ATTEMPTS_KEY)) || { count: 0, until: 0 };
  } catch {
    return { count: 0, until: 0 };
  }
}

/** Record a failed unlock. Returns { count, until, wiped }. */
export function recordFailure(storage) {
  const a = attemptStatus(storage);
  a.count += 1;
  a.until = a.count >= 5 ? Date.now() + Math.min(60 * 60e3, 30e3 * 2 ** (a.count - 5)) : 0;
  const vault = readVault(storage);
  if (vault?.wipeAfterFailures && a.count >= WIPE_AFTER) {
    eraseVault(storage);
    return { ...a, wiped: true };
  }
  storage.setItem(ATTEMPTS_KEY, JSON.stringify(a));
  return { ...a, wiped: false };
}

export function clearFailures(storage) {
  storage.removeItem(ATTEMPTS_KEY);
}

// ---- Create / open -------------------------------------------------------------

export async function createVault(storage, passcode, settings, opts = {}) {
  const { record, key } = await createLock(passcode, opts.iterations);
  const vault = {
    app: 'still',
    v: 1,
    outer: record,
    inner: null,
    wipeAfterFailures: false,
    settings: await sealJSON(key, settings, 'settings'),
    entries: [],
  };
  writeVault(storage, vault);
  clearFailures(storage);
  return new Session(storage, vault, key, settings, []);
}

/** Throws BadPasscodeError on a wrong passcode. */
export async function unlockVault(storage, passcode) {
  const vault = readVault(storage);
  if (!vault) throw new Error('No journal on this device.');
  const key = await openLock(vault.outer, passcode);
  const settings = await openJSON(key, vault.settings, 'settings');
  const entries = [];
  for (const box of vault.entries) {
    const p = await openJSON(key, box, 'entry:' + box.id);
    entries.push(p.sealed ? lockedForm(box.id, p) : { id: box.id, ...p });
  }
  clearFailures(storage);
  return new Session(storage, vault, key, settings, entries);
}

function lockedForm(id, outerPayload) {
  return { id, created: outerPayload.created, sealed: true, locked: true, _inner: outerPayload.inner };
}

export function validateBackup(text) {
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error('That file is not a BeStill backup.');
  }
  const ok =
    v && v.app === 'still' && v.v === 1 && v.outer?.wrapped && v.settings?.ct && Array.isArray(v.entries);
  if (!ok) throw new Error('That file is not a BeStill backup.');
  return v;
}

export function importBackup(storage, text) {
  const v = validateBackup(text);
  writeVault(storage, v);
  clearFailures(storage);
}

// ---- Session -------------------------------------------------------------------

const CONTENT_FIELDS = ['kind', 'text', 'lens', 'faith', 'reflection', 'range', 'sources', 'shares', 'replies'];
const pick = (o) => Object.fromEntries(CONTENT_FIELDS.map((k) => [k, o[k] ?? null]));

export class Session {
  constructor(storage, vault, key, settings, entries) {
    this.storage = storage;
    this.vault = vault;
    this.key = key;
    this.innerKey = null;
    this.settings = settings;
    this.entries = entries;
  }

  get hasInnerLock() {
    return !!this.vault.inner;
  }
  get innerUnlocked() {
    return !!this.innerKey;
  }
  get wipeAfterFailures() {
    return !!this.vault.wipeAfterFailures;
  }

  list() {
    return [...this.entries].sort((a, b) => (a.created < b.created ? 1 : -1));
  }

  get(id) {
    return this.entries.find((e) => e.id === id) || null;
  }

  async _persist(entry) {
    let payload;
    if (entry.sealed) {
      let inner = entry._inner;
      if (!entry.locked) {
        if (!this.innerKey) throw new Error('Open the second lock first.');
        inner = await sealJSON(this.innerKey, pick(entry), 'sealed:' + entry.id);
        entry._inner = inner;
      }
      payload = { created: entry.created, sealed: true, inner };
    } else {
      payload = { created: entry.created, sealed: false, ...pick(entry) };
    }
    const box = { id: entry.id, ...(await sealJSON(this.key, payload, 'entry:' + entry.id)) };
    const i = this.vault.entries.findIndex((b) => b.id === entry.id);
    if (i >= 0) this.vault.entries[i] = box;
    else this.vault.entries.push(box);
    writeVault(this.storage, this.vault);
  }

  async addEntry({ text, lens, faith, sealed = false, kind = 'entry', range = null, sources = null }) {
    if (sealed && !this.innerKey) throw new Error('Open the second lock first.');
    const entry = {
      id: randomId(),
      created: new Date().toISOString(),
      kind,
      sealed,
      text,
      lens,
      faith,
      reflection: null,
      range,
      sources,
    };
    this.entries.push(entry);
    await this._persist(entry);
    return entry;
  }

  async updateEntry(id, patch) {
    const entry = this.get(id);
    if (!entry) throw new Error('Entry not found.');
    if (entry.locked) throw new Error('Open the second lock first.');
    Object.assign(entry, patch);
    await this._persist(entry);
    return entry;
  }

  async deleteEntry(id) {
    this.entries = this.entries.filter((e) => e.id !== id);
    this.vault.entries = this.vault.entries.filter((b) => b.id !== id);
    writeVault(this.storage, this.vault);
  }

  async saveSettings(settings) {
    this.settings = { ...this.settings, ...settings };
    this.vault.settings = await sealJSON(this.key, this.settings, 'settings');
    writeVault(this.storage, this.vault);
  }

  setWipeAfterFailures(on) {
    this.vault.wipeAfterFailures = !!on;
    writeVault(this.storage, this.vault);
  }

  async changePasscode(oldPasscode, newPasscode) {
    this.vault.outer = await changeLockPasscode(this.vault.outer, oldPasscode, newPasscode);
    writeVault(this.storage, this.vault);
  }

  // ---- Second lock ----

  async setInnerLock(passphrase) {
    if (this.vault.inner) throw new Error('A second lock is already set.');
    // The second lock must be different from the first, or it adds nothing.
    try {
      await openLock(this.vault.outer, passphrase);
      throw new Error('Use a different passphrase from your journal passcode.');
    } catch (e) {
      if (!(e instanceof BadPasscodeError)) throw e;
    }
    const { record, key } = await createLock(passphrase);
    this.vault.inner = record;
    this.innerKey = key;
    writeVault(this.storage, this.vault);
  }

  async unlockInner(passphrase) {
    if (!this.vault.inner) throw new Error('No second lock is set.');
    const key = await openLock(this.vault.inner, passphrase); // throws BadPasscodeError
    this.innerKey = key;
    for (const e of this.entries) {
      if (e.sealed && e.locked) {
        const content = await openJSON(key, e._inner, 'sealed:' + e.id);
        Object.assign(e, content, { locked: false });
      }
    }
  }

  lockInner() {
    this.innerKey = null;
    this.entries = this.entries.map((e) =>
      e.sealed ? { id: e.id, created: e.created, sealed: true, locked: true, _inner: e._inner } : e,
    );
  }

  async sealEntry(id) {
    if (!this.innerKey) throw new Error('Open the second lock first.');
    const e = this.get(id);
    e.sealed = true;
    e.locked = false;
    await this._persist(e);
  }

  async unsealEntry(id) {
    const e = this.get(id);
    if (e.locked) throw new Error('Open the second lock first.');
    e.sealed = false;
    delete e._inner;
    delete e.locked;
    await this._persist(e);
  }

  /** Removes the second lock. Sealed entries become ordinary (still protected by the journal passcode). */
  async removeInnerLock(passphrase) {
    await this.unlockInner(passphrase);
    for (const e of this.entries.filter((x) => x.sealed)) await this.unsealEntry(e.id);
    this.vault.inner = null;
    this.innerKey = null;
    writeVault(this.storage, this.vault);
  }

  exportBackup() {
    return JSON.stringify(this.vault);
  }

  lock() {
    this.key = null;
    this.innerKey = null;
    this.settings = null;
    this.entries = [];
  }
}
