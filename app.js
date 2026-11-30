// BeStill — app UI. Plain JavaScript, no build step, no third-party code.
// All rendering uses textContent (never innerHTML) so nothing written by a person or a model can run as code.

import { FAITHS, LENSES, effectiveLens, faithById } from './faiths.js';
import { RESOURCES, looksLikeCrisis } from './crisis.js';
import {
  FREE_PER_WEEK,
  PROVIDERS,
  captureOpenRouterCode,
  finishOpenRouterSignIn,
  hasPendingOpenRouterSignIn,
  isHosted,
  quotaStatus,
  reflect,
  startOpenRouterSignIn,
  usageAfterOne,
} from './ai.js';
import { collectReply, createNoteRequest, createShare, credentials, normalizePhrase, openShared, parseShareHash, sendReply, shareLink, stopSharing } from './share.js';
import { randomId } from './crypto.js';
import {
  BadPasscodeError,
  WIPE_AFTER,
  attemptStatus,
  createVault,
  eraseVault,
  hasVault,
  checkBackup,
  importBackup,
  validateBackup,
  readVault,
  recordFailure,
  unlockVault,
} from './vault.js';

const storage = window.localStorage;
const $app = document.getElementById('app');
const MAX_CHARS = 6000;
const IDLE_LOCK_MS = 5 * 60e3;
const HIDDEN_LOCK_MS = 60e3;

let session = null; // unlocked vault session, or null
let current = { name: 'boot', params: {} };
let draft = { text: '', lens: null, sealed: false };
const pending = new Set(); // entry ids awaiting a reflection
const errors = new Map(); // entry id -> message

// ---- tiny DOM helper ------------------------------------------------------------

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style') el.style.cssText = v; // CSSOM is allowed under the strict CSP; style attributes are not
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function show(name, params = {}) {
  current = { name, params };
  const view = VIEWS[name];
  $app.replaceChildren(...[view(params)].flat(Infinity).filter((n) => n != null && n !== false));
  window.scrollTo(0, 0);
  const auto = $app.querySelector('[data-autofocus]');
  if (auto) auto.focus();
}

function rerender() {
  show(current.name, current.params);
}

async function busy(btn, label, fn) {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try {
    return await fn();
  } finally {
    if (btn.isConnected) {
      btn.disabled = false;
      btn.textContent = old;
    }
  }
}

const logo = (cls = 'brand-mark') => h('img', { src: 'icon.svg', alt: '', class: cls });

function topbar(...right) {
  return h('header', { class: 'topbar' }, h('div', { class: 'brand' }, logo(), 'BeStill'), h('div', { class: 'spacer' }), right);
}

function back(to = 'home', label = '← Journal') {
  return h('button', { class: 'ghost', onclick: () => show(to) }, label);
}

const fmtDate = (iso) =>
  new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));

function faithSelect(selected) {
  const groups = [...new Set(FAITHS.map((f) => f.group))];
  return h(
    'select',
    { id: 'faith' },
    groups.map((g) =>
      h(
        'optgroup',
        { label: g },
        FAITHS.filter((f) => f.group === g).map((f) => h('option', { value: f.id, selected: f.id === selected }, f.label)),
      ),
    ),
  );
}

function lensPicker(value, onChange) {
  const wrap = h('div', { class: 'seg', role: 'group', 'aria-label': 'Reflection lens' });
  const draw = (v) =>
    wrap.replaceChildren(
      ...LENSES.map((l) =>
        h('button', { type: 'button', 'aria-pressed': String(l.id === v), onclick: () => { draw(l.id); onChange(l.id); } }, l.label),
      ),
    );
  draw(value);
  return wrap;
}

function passField(id, labelText, autocomplete, extra = {}) {
  return h(
    'div',
    {},
    h('label', { for: id }, labelText),
    h('input', { id, type: 'password', autocomplete, autocapitalize: 'off', spellcheck: 'false', ...extra }),
  );
}

const COMMON_PASSCODES = ['password', 'password1', '12345678', '123456789', '1234567890', 'qwertyui', 'qwerty123', 'iloveyou', 'abcdefgh', 'jesus123', 'godisgood', 'letmein1'];
/** New passcodes must hold up against offline guessing: 8+ characters, not just numbers, not a common one. */
function passcodeProblem(p) {
  if (p.length < 8) return 'Use at least 8 characters. A short phrase like “porch light at dusk” works well.';
  if (/^\d+$/.test(p)) return 'Numbers alone are too easy to guess. Use a short phrase instead.';
  if (/^(.)\1+$/.test(p) || COMMON_PASSCODES.includes(p.toLowerCase())) return 'That one is too common. Try a short phrase only you would think of.';
  return null;
}

const val = (id) => document.getElementById(id)?.value ?? '';
const setError = (msg, id = 'err') => {
  const el = document.getElementById(id);
  if (el) el.textContent = msg || '';
};

function resourceList() {
  return h(
    'div',
    { class: 'card' },
    RESOURCES.map((r) =>
      h(
        'div',
        { class: 'resource' },
        h('div', { class: 'ref' }, r.name),
        h('div', { class: 'muted small' }, r.detail),
        h(
          'div',
          { class: 'row wrap' },
          r.links.map((l) =>
            h('a', { class: 'btn primary', href: l.href, rel: 'noopener noreferrer', target: l.href.startsWith('http') ? '_blank' : null }, l.label),
          ),
        ),
      ),
    ),
  );
}

// ---- Views ----------------------------------------------------------------------

const VIEWS = {};

VIEWS.welcome = () => [
  h(
    'section',
    { class: 'hero' },
    logo(),
    h('h1', {}, 'BeStill'),
    h('p', { class: 'muted' }, 'A private journal. Write what’s going on, and get a gentle reflection through your faith and through psychology.'),
  ),
  h(
    'div',
    { class: 'card soft stack' },
    h('h3', { style: 'margin-bottom:0' }, 'We don’t sell your information. We don’t have it.'),
    h('p', { style: 'margin-bottom:0' }, 'Your journal is locked with your passcode and kept only on your phone. No account, no name, no email. We couldn’t read it if we wanted to.'),
  ),
  h('p', { class: 'small muted center', style: 'margin-top:12px' },
    h('a', { href: '#', onclick: (e) => { e.preventDefault(); show('privacy'); } }, 'What leaves your phone, and when')),
  h('div', { class: 'stack', style: 'margin-top:22px' },
    h('button', { class: 'primary block', 'data-autofocus': true, onclick: () => show('setup', { step: 1 }) }, 'Begin'),
    restoreButton('Restore from a backup'),
  ),
  h('p', { class: 'center small', style: 'margin-top:28px' },
    h('a', { href: '#', onclick: (e) => { e.preventDefault(); show('crisis', { standalone: true }); } }, 'Need help right now?'),
  ),
];

const setupTemp = { passcode: '', faith: 'christian', lens: 'both' };

VIEWS.setup = ({ step }) => {
  if (step === 1) {
    return [
      topbar(),
      h('div', { class: 'steps' }, 'Step 1 of 3'),
      h('h2', {}, 'Choose a passcode'),
      h('p', { class: 'muted' }, 'This locks and encrypts your journal. Use a short phrase only you would think of, at least 8 characters. Numbers alone aren’t allowed, because they’re too easy to guess.'),
      h('div', { class: 'stack' },
        passField('p1', 'Passcode', 'new-password', { 'data-autofocus': true }),
        passField('p2', 'Type it again', 'new-password'),
        h('div', { class: 'card warn small' },
          h('strong', {}, 'There is no reset. '),
          'If you forget this passcode, nobody can open your journal, including us. That is what keeps it private.'),
        h('label', { class: 'toggle' }, h('input', { type: 'checkbox', id: 'ack' }), 'I understand'),
        h('div', { class: 'error', id: 'err' }),
        h('button', {
          class: 'primary block',
          onclick: () => {
            const a = val('p1'), b = val('p2');
            const weak = passcodeProblem(a);
            if (weak) return setError(weak);
            if (a !== b) return setError('Those two don’t match.');
            if (!document.getElementById('ack').checked) return setError('Please confirm you understand there is no reset.');
            setupTemp.passcode = a;
            show('setup', { step: 2 });
          },
        }, 'Next'),
      ),
    ];
  }
  if (step === 2) {
    let lensWrap;
    const sel = faithSelect(setupTemp.faith);
    const syncLens = () => { lensWrap.hidden = sel.value === 'none'; };
    sel.addEventListener('change', () => { setupTemp.faith = sel.value; syncLens(); });
    const node = [
      topbar(),
      h('div', { class: 'steps' }, 'Step 2 of 3'),
      h('h2', {}, 'Your tradition'),
      h('p', { class: 'muted' }, 'Reflections will draw on the scriptures and ways of reading that fit your faith. You can change this any time.'),
      h('div', { class: 'stack' },
        h('div', {}, h('label', { for: 'faith' }, 'Faith tradition'), sel),
        (lensWrap = h('div', {},
          h('label', {}, 'Default lens'),
          lensPicker(setupTemp.lens, (v) => (setupTemp.lens = v)),
          h('p', { class: 'muted small', style: 'margin-top:8px' }, 'Scripture, psychology, or both together.'),
        )),
        h('button', { class: 'primary block', onclick: () => show('setup', { step: 3 }) }, 'Next'),
      ),
    ];
    syncLens();
    return node;
  }
  // step 3 — optional second lock
  const finish = async (btn, inner) => {
    await busy(btn, 'Setting up…', async () => {
      try {
        session = await createVault(storage, setupTemp.passcode, { faith: setupTemp.faith, lens: setupTemp.lens });
        if (inner) await session.setInnerLock(inner);
        setupTemp.passcode = '';
        afterUnlock();
      } catch (e) {
        setError(e.message);
      }
    });
  };
  return [
    topbar(),
    h('div', { class: 'steps' }, 'Step 3 of 3'),
    h('h2', {}, 'A second lock (optional)'),
    h('p', { class: 'muted' },
      'For the things you want extra protected. Sealed entries are encrypted twice. Opening your journal won’t open them; they need this second passphrase too, and they show only as “Sealed entry” in your list.'),
    h('div', { class: 'stack' },
      passField('i1', 'Second passphrase', 'new-password'),
      passField('i2', 'Type it again', 'new-password'),
      h('div', { class: 'error', id: 'err' }),
      h('button', {
        class: 'primary block',
        onclick: (e) => {
          const a = val('i1'), b = val('i2');
          { const weak = passcodeProblem(a); if (weak) return setError(weak); }
          if (a !== b) return setError('Those two don’t match.');
          if (a === setupTemp.passcode) return setError('Use something different from your journal passcode.');
          finish(e.currentTarget, a);
        },
      }, 'Add second lock and finish'),
      h('button', { class: 'block', onclick: (e) => finish(e.currentTarget, null) }, 'Skip for now'),
    ),
  ];
};

VIEWS.lock = ({ notice } = {}) => {
  const status = attemptStatus(storage);
  const waitMs = Math.max(0, status.until - Date.now());
  const wipeOn = !!readVault(storage)?.wipeAfterFailures;
  const btn = h('button', { class: 'primary block', type: 'submit', disabled: waitMs > 0 }, 'Unlock');
  if (waitMs > 0) {
    const tick = setInterval(() => {
      const left = Math.max(0, status.until - Date.now());
      if (!btn.isConnected) return clearInterval(tick);
      if (left <= 0) { clearInterval(tick); btn.disabled = false; setError(''); return; }
      setError(`Too many tries. Wait ${Math.ceil(left / 1000)}s.`);
    }, 500);
  }
  const form = h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      const code = val('pc');
      if (!code) return;
      await busy(btn, 'Opening…', async () => {
        try {
          session = await unlockVault(storage, code);
          afterUnlock();
        } catch (err) {
          if (!(err instanceof BadPasscodeError)) return setError(err.message);
          const r = recordFailure(storage);
          if (r.wiped) return show('welcome');
          show('lock', { notice: failNotice(r, wipeOn) });
        }
      });
    },
  },
    passField('pc', 'Passcode', 'current-password', { 'data-autofocus': true }),
    h('div', { class: 'error', id: 'err', text: notice || (waitMs > 0 ? `Too many tries. Wait ${Math.ceil(waitMs / 1000)}s.` : '') }),
    btn,
  );
  return [
    h('section', { class: 'hero' }, logo(), h('h1', {}, 'BeStill'), h('p', { class: 'muted' }, 'Your journal is locked.')),
    form,
    h('p', { class: 'center small', style: 'margin-top:26px' },
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); show('forgot'); } }, 'Forgot your passcode?'),
      ' · ',
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); show('crisis', { standalone: true }); } }, 'Need help now?'),
    ),
  ];
};

function failNotice(r, wipeOn) {
  let msg = 'That passcode didn’t open it.';
  if (r.until > Date.now()) msg += ` Wait ${Math.ceil((r.until - Date.now()) / 1000)}s before trying again.`;
  if (wipeOn) msg += ` ${WIPE_AFTER - r.count} tries left before this journal erases itself.`;
  return msg;
}

VIEWS.forgot = () => [
  topbar(h('button', { class: 'ghost', onclick: () => show('lock') }, '← Back')),
  h('h2', {}, 'Forgot your passcode'),
  h('p', {}, 'Your journal is encrypted with your passcode, so it can’t be recovered or reset. Nobody has a copy of it.'),
  h('p', { class: 'muted' }, 'If you have a backup file and remember the passcode it was made with, you can restore it. Otherwise you can erase this journal and start fresh.'),
  restoreButton('Restore from a backup'),
  h('hr'),
  eraseControls(() => show('welcome')),
];

function eraseControls(after) {
  return h('div', { class: 'stack' },
    h('label', { for: 'erase' }, 'Type ERASE to permanently delete this journal from this device'),
    h('input', { id: 'erase', type: 'text', autocomplete: 'off', autocapitalize: 'characters' }),
    h('div', { class: 'error', id: 'err-erase' }),
    h('button', {
      class: 'danger block',
      onclick: () => {
        if (val('erase').trim() !== 'ERASE') return setError('Type ERASE to confirm.', 'err-erase');
        session?.lock();
        session = null;
        eraseVault(storage);
        after();
      },
    }, 'Erase journal'),
  );
}

let pendingRestore = null; // backup file text waiting for its passcode

function restoreButton(label) {
  const input = h('input', {
    type: 'file',
    accept: 'application/json,.json',
    class: 'sr-only',
    onchange: async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        if (file.size > 25_000_000) throw new Error('That file is too large to be a BeStill backup.');
        const text = await file.text();
        checkBackupShape(text);
        pendingRestore = text;
        show('restore');
      } catch (e) {
        alert(e.message);
      }
    },
  });
  return h('div', {}, input, h('button', { class: 'block', onclick: () => input.click() }, label));
}

const checkBackupShape = (text) => validateBackup(text); // throws a friendly error if it isn't a BeStill backup

VIEWS.restore = () => {
  if (!pendingRestore) return VIEWS.welcome();
  const btn = h('button', { class: 'primary block', type: 'submit' }, 'Restore');
  return [
    topbar(h('button', { class: 'ghost', onclick: () => { pendingRestore = null; boot(); } }, '← Cancel')),
    h('h2', {}, 'Restore a backup'),
    h('p', { class: 'muted' }, 'Enter the passcode this backup was made with. Nothing on this device changes until the passcode is confirmed.'),
    hasVault(storage) ? h('div', { class: 'card warn small' }, 'This replaces the journal currently on this device. Make a backup of it first if you want to keep it.') : null,
    h('form', { class: 'stack', style: 'margin-top:14px', onsubmit: async (ev) => {
      ev.preventDefault();
      await busy(btn, 'Checking…', async () => {
        try {
          await checkBackup(pendingRestore, val('rp'));
        } catch (e) {
          return setError(e instanceof BadPasscodeError ? 'That passcode doesn’t open this backup.' : e.message);
        }
        importBackup(storage, pendingRestore);
        pendingRestore = null;
        session?.lock();
        session = await unlockVault(storage, val('rp'));
        afterUnlock();
      });
    } },
      passField('rp', 'Backup passcode', 'current-password', { 'data-autofocus': true }),
      h('div', { class: 'error', id: 'err' }),
      btn,
    ),
  ];
};

VIEWS.home = () => {
  const entries = session.list();
  const ai = session.settings.ai;
  const q = quotaStatus(session.settings);
  const weekCount = recentEntries().length;
  return [
    topbar(
      h('button', { class: 'ghost', onclick: () => show('settings') }, 'Settings'),
      h('button', { class: 'ghost', onclick: lockNow }, 'Lock'),
    ),
    h('button', { class: 'primary block', 'data-autofocus': true, onclick: () => show('write') }, 'Write'),
    h('button', { class: 'block', style: 'margin-top:10px', onclick: () => show('people') },
      (session.settings.people || []).some((p) => p.notes?.some((n) => !n.seen)) ? '💛 My people · new note' : '💛 My people'),
    h('p', { class: 'small muted center', style: 'margin-top:10px' },
      isHosted(ai)
        ? `${q.left} of ${FREE_PER_WEEK} free reflections left this week`
        : `Reflections use your ${PROVIDERS[ai.provider].label} account`,
      session.hasInnerLock && session.innerUnlocked ? ' · ' : '',
      session.hasInnerLock && session.innerUnlocked
        ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); session.lockInner(); rerender(); } }, 'Close second lock')
        : null,
    ),
    checkInCard(),
    weekCount >= 2
      ? h('button', { class: 'card soft block entry-item', style: 'margin-top:14px', onclick: () => show('week') },
          h('span', { class: 'date' }, 'This week'),
          h('span', { class: 'snippet' }, `Reflect on your week: ${weekCount} entries. See what ran through it and what to focus on next.`))
      : null,
    h('hr'),
    entries.length
      ? h('ul', { class: 'entry-list' }, entries.map((e) => h('li', {}, entryItem(e))))
      : h('p', { class: 'muted center' }, 'Nothing here yet. Whatever is on your mind is a fine place to start.'),
    helpLink(),
  ];
};

function helpLink() {
  return h('p', { class: 'small center', style: 'margin-top:28px' },
    h('a', { href: '#', onclick: (e) => { e.preventDefault(); show('crisis', { standalone: !session }); } }, 'Need help right now?'));
}

const WEEK_MS = 7 * 24 * 3600e3;

/** Journal entries (not weekly reflections) from the last 7 days, oldest first. Includes locked sealed ones. */
function recentEntries() {
  const since = Date.now() - WEEK_MS;
  return session
    .list()
    .filter((e) => e.kind !== 'week' && new Date(e.created).getTime() >= since)
    .reverse();
}

function entryItem(e) {
  const open = () => (e.locked ? show('innerUnlock', { then: { name: 'entry', params: { id: e.id } } }) : show('entry', { id: e.id }));
  let snippet;
  if (e.locked) snippet = '🔒 Sealed entry';
  else if (e.kind === 'week') snippet = `🗓️ Weekly reflection · ${e.sources?.length || 0} entries`;
  else snippet = e.text.slice(0, 220);
  const fresh = (e.replies || []).filter((r) => !r.seen).length;
  const waiting = !e.locked && activeShares(e).length;
  return h('button', { class: 'entry-item card', onclick: open },
    h('span', { class: 'date' }, fmtDate(e.created), e.sealed ? ' · sealed' : '',
      fresh ? ` · 💬 ${fresh} new ${fresh === 1 ? 'reply' : 'replies'}` : waiting ? ' · shared' : ''),
    h('span', { class: 'snippet' }, snippet),
  );
}

const providerName = () => (isHosted(session.settings.ai) ? 'BeStill’s AI' : PROVIDERS[session.settings.ai.provider].label);

/** Decide what happens when someone asks for a reflection. Crisis help is never gated by the weekly limit. */
function askForReflection(id, crisisText) {
  if (crisisText && looksLikeCrisis(crisisText)) return show('crisis', { entryId: id });
  if (isHosted(session.settings.ai) && quotaStatus(session.settings).left === 0) return show('limit', { entryId: id });
  requestReflection(id);
  show('entry', { id });
}

VIEWS.write = () => {
  const faith = session.settings.faith;
  if (!draft.lens) draft.lens = session.settings.lens || 'both';
  const ta = h('textarea', {
    id: 'text',
    placeholder: 'What’s going on?',
    maxlength: String(MAX_CHARS),
    'data-autofocus': true,
    value: draft.text,
    oninput: () => { draft.text = ta.value; count.textContent = `${ta.value.length} / ${MAX_CHARS}`; },
  });
  const count = h('div', { class: 'small muted', style: 'text-align:right' }, `${draft.text.length} / ${MAX_CHARS}`);

  let sealControl = null;
  if (session.hasInnerLock) {
    sealControl = session.innerUnlocked
      ? h('label', { class: 'toggle' },
          h('input', { type: 'checkbox', checked: draft.sealed, onchange: (e) => (draft.sealed = e.target.checked) }),
          'Seal with second lock')
      : h('button', { class: 'ghost', onclick: () => show('innerUnlock', { then: { name: 'write', params: {} } }) }, '🔒 Open second lock to seal this entry');
  }

  const save = async (btn, wantsReflection) => {
    const text = ta.value.trim();
    if (!text) return setError('Write something first.');
    await busy(btn, 'Saving…', async () => {
      const entry = await session.addEntry({
        text,
        faith,
        lens: effectiveLens(faith, draft.lens),
        sealed: draft.sealed && session.innerUnlocked,
      });
      draft = { text: '', lens: null, sealed: false };
      if (!wantsReflection) return show('entry', { id: entry.id });
      askForReflection(entry.id, text);
    });
  };

  const hosted = isHosted(session.settings.ai);
  const left = quotaStatus(session.settings).left;
  return [
    topbar(back()),
    h('div', { class: 'stack' },
      ta,
      count,
      faith === 'none' ? null : h('div', { class: 'row wrap' }, h('span', { class: 'small muted' }, 'Reflect through'), lensPicker(draft.lens, (v) => (draft.lens = v))),
      sealControl,
      h('div', { class: 'error', id: 'err' }),
      h('button', { class: 'primary block', onclick: (e) => save(e.currentTarget, false) }, 'Save'),
      h('p', { class: 'small muted center', style: 'margin-top:4px' }, '🔒 Saved and encrypted on this device only.'),
      h('button', { class: 'block', onclick: (e) => save(e.currentTarget, true) }, 'Save and reflect'),
      h('p', { class: 'small muted center', style: 'margin-top:4px' },
        `Sends this one entry to ${providerName()} to write a reply.`,
        hosted ? ` ${left} of ${FREE_PER_WEEK} left this week.` : ''),
    ),
    helpLink(),
  ];
};

VIEWS.limit = ({ entryId, week }) => [
  topbar(back()),
  h('h2', {}, 'That’s this week’s free reflections'),
  h('p', {}, `You’ve used all ${FREE_PER_WEEK} for this week. They come back on Monday. ${week ? '' : 'Your entry is saved and encrypted on this device.'}`),
  h('p', { class: 'muted' }, 'If you’d like more, you can connect your own AI account. Reflections then go straight from this device to that provider, paid from your account.'),
  h('div', { class: 'stack' },
    h('button', { class: 'primary block', onclick: () => show('ai') }, 'Connect your own AI'),
    entryId ? h('button', { class: 'block', onclick: () => show('entry', { id: entryId }) }, 'View my entry') : null,
    h('button', { class: 'ghost block', onclick: () => show('home') }, 'Back to journal'),
  ),
  h('p', { class: 'small center', style: 'margin-top:20px' },
    h('a', { href: '#', onclick: (e) => { e.preventDefault(); show('crisis', {}); } }, 'Need to talk to someone now?')),
];

VIEWS.week = () => {
  const all = recentEntries();
  const locked = all.filter((e) => e.locked).length;
  const sealedOpen = all.filter((e) => e.sealed && !e.locked).length;
  let includeSealed = false;
  let lens = session.settings.lens || 'both';
  const faith = session.settings.faith;
  const hosted = isHosted(session.settings.ai);

  const go = async (btn) => {
    const chosen = all.filter((e) => !e.locked && (!e.sealed || includeSealed));
    if (!chosen.length) return setError('There are no open entries from this week to reflect on.');
    await busy(btn, 'Starting…', async () => {
      const first = new Date(chosen[0].created), last = new Date(chosen[chosen.length - 1].created);
      const entry = await session.addEntry({
        kind: 'week',
        text: '',
        faith,
        lens: effectiveLens(faith, lens),
        sealed: chosen.some((e) => e.sealed),
        range: { from: first.toISOString(), to: last.toISOString() },
        sources: chosen.map((e) => e.id),
      });
      askForReflection(entry.id, chosen.map((e) => e.text).join('\n'));
    });
  };

  return [
    topbar(back()),
    h('h2', {}, 'Reflect on your week'),
    h('p', { class: 'muted' }, `${all.length} entries from the last 7 days. BeStill will look for what ran through them, and suggest one or two things to focus on next week.`),
    h('div', { class: 'stack' },
      locked
        ? h('div', { class: 'card small' }, `${locked} sealed ${locked === 1 ? 'entry isn’t' : 'entries aren’t'} included. `,
            h('a', { href: '#', onclick: (e) => { e.preventDefault(); show('innerUnlock', { then: { name: 'week', params: {} } }); } }, 'Open second lock'), ' to choose them.')
        : null,
      sealedOpen
        ? h('label', { class: 'toggle' }, h('input', { type: 'checkbox', onchange: (e) => (includeSealed = e.target.checked) }),
            `Include ${sealedOpen} sealed ${sealedOpen === 1 ? 'entry' : 'entries'}`)
        : null,
      faith === 'none' ? null : h('div', { class: 'row wrap' }, h('span', { class: 'small muted' }, 'Reflect through'), lensPicker(lens, (v) => (lens = v))),
      h('div', { class: 'error', id: 'err' }),
      h('button', { class: 'primary block', onclick: (e) => go(e.currentTarget) }, 'Reflect on my week'),
      h('p', { class: 'small muted center' },
        `Sends these entries to ${providerName()} to write one reflection.`,
        hosted ? ` Uses 1 of your ${FREE_PER_WEEK} this week (${quotaStatus(session.settings).left} left).` : ''),
    ),
  ];
};

VIEWS.crisis = ({ entryId, standalone, message } = {}) => [
  standalone && !session ? topbar(h('button', { class: 'ghost', onclick: () => boot() }, '← Back')) : topbar(back()),
  h('h2', {}, 'You don’t have to carry this alone'),
  h('p', {}, message || 'What you wrote sounds really heavy. Please reach out to someone who can be with you in this right now. It’s free and confidential, any time of day or night.'),
  session ? yourPeopleCard() : null,
  resourceList(),
  entryId
    ? h('div', { class: 'stack', style: 'margin-top:18px' },
        h('p', { class: 'small muted' }, 'Your writing is saved and locked in your journal.'),
        h('button', { class: 'block', onclick: () => {
          if (isHosted(session.settings.ai) && quotaStatus(session.settings).left === 0) return show('limit', { entryId });
          requestReflection(entryId);
          show('entry', { id: entryId });
        } }, 'I’m safe. Continue to my reflection'),
        h('button', { class: 'ghost block', onclick: () => show('home') }, 'Back to journal'),
      )
    : null,
];

function sourceText(e) {
  if (e.kind !== 'week') return e.text;
  return (e.sources || []).map((id) => session.get(id)).filter((x) => x && !x.locked).map((x) => x.text).join('\n');
}

VIEWS.entry = ({ id }) => {
  const e = session.get(id);
  if (!e) return VIEWS.home();
  if (e.locked) return VIEWS.innerUnlock({ then: { name: 'entry', params: { id } } });
  const isWeek = e.kind === 'week';
  if (e.replies?.some((r) => !r.seen)) session.updateEntry(id, { replies: e.replies.map((r) => ({ ...r, seen: true })) });
  if ((e.shares || []).length) setTimeout(() => checkShares(id), 0);

  let reflectionNode;
  if (pending.has(id)) {
    reflectionNode = h('div', { class: 'card soft row' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('span'), h('span'), h('span')),
      h('span', { class: 'muted' }, isWeek ? 'Looking back over your week…' : 'Reflecting…'));
  } else if (e.reflection) {
    reflectionNode = renderReflection(e.reflection);
  } else {
    reflectionNode = h('div', { class: 'stack' },
      errors.has(id) ? h('div', { class: 'error' }, errors.get(id)) : null,
      h('button', { class: 'primary block', onclick: () => askForReflection(id, errors.has(id) ? null : sourceText(e)) }, 'Get a reflection'),
      h('p', { class: 'small muted center' }, `Sends ${isWeek ? 'these entries' : 'this entry'} to ${providerName()}.`),
    );
  }

  let confirmDelete = false;
  const del = h('button', { class: 'ghost danger', onclick: async () => {
    if (!confirmDelete) { confirmDelete = true; del.textContent = 'Tap again to delete for good'; return; }
    await session.deleteEntry(id);
    show('home');
  } }, 'Delete');

  const sealBtn = session.hasInnerLock && session.innerUnlocked
    ? h('button', { class: 'ghost', onclick: async () => { e.sealed ? await session.unsealEntry(id) : await session.sealEntry(id); rerender(); } }, e.sealed ? 'Unseal' : 'Seal')
    : null;

  const faith = faithById(e.faith);
  const fmtDay = (iso) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(iso));
  const header = isWeek
    ? h('div', { class: 'card soft' },
        h('div', { class: 'kicker' }, 'Weekly reflection'),
        h('div', {}, `${e.sources?.length || 0} entries · ${!e.range ? '' : fmtDay(e.range.from) === fmtDay(e.range.to) ? fmtDay(e.range.from) : `${fmtDay(e.range.from)} – ${fmtDay(e.range.to)}`}`))
    : h('div', { class: 'card' }, h('div', { class: 'entry-text' }, e.text));

  return [
    topbar(back()),
    h('div', { class: 'small muted', style: 'margin-bottom:8px' }, fmtDate(e.created), e.sealed ? ' · sealed' : ''),
    header,
    h('div', { style: 'margin-top:14px' }, reflectionNode),
    sharesSection(e),
    !isWeek ? h('button', { class: 'block', style: 'margin-top:14px', onclick: () => show('share', { id }) }, '🤝 Ask someone I trust') : null,
    h('div', { class: 'row wrap', style: 'margin-top:14px' },
      e.reflection && !pending.has(id) ? h('button', { class: 'ghost', onclick: () => askForReflection(id, null) }, 'Reflect again') : null,
      sealBtn,
      h('div', { class: 'spacer' }),
      del,
    ),
    h('p', { class: 'small muted', style: 'margin-top:20px' },
      `Lens: ${LENSES.find((l) => l.id === e.lens)?.label ?? '—'}${faith?.scripture ? ` · ${faith.label}` : ''}`),
  ];
};

function renderReflection(r) {
  if (r.mode === 'crisis') {
    return h('div', { class: 'stack' },
      h('div', { class: 'card soft' }, h('p', { style: 'margin-bottom:0' }, r.crisis_message || 'Please reach out to someone right now.')),
      session ? yourPeopleCard() : null,
      resourceList(),
    );
  }
  const sections = [];
  if (r.week) sections.push(h('div', { class: 'section' }, h('div', { class: 'kicker' }, 'Your week'), h('p', {}, r.week)));
  if (r.happening) sections.push(h('div', { class: 'section' }, h('div', { class: 'kicker' }, 'What might be happening'), h('p', {}, r.happening)));
  if (r.passages?.length) {
    sections.push(h('div', { class: 'section' },
      h('div', { class: 'kicker' }, 'From scripture'),
      r.passages.map((p) => h('div', { style: 'margin-bottom:12px' },
        h('div', { class: 'ref' }, p.reference),
        p.quote ? h('blockquote', {}, p.quote) : null,
        p.quote && p.translation ? h('div', { class: 'small muted' }, p.translation) : null,
        h('p', { style: 'margin-top:6px' }, p.context),
      )),
    ));
  }
  if (r.psychology?.concept) {
    sections.push(h('div', { class: 'section' },
      h('div', { class: 'kicker' }, 'From psychology'),
      h('h3', {}, r.psychology.concept),
      h('p', {}, r.psychology.explanation),
    ));
  }
  if (r.focus?.length) {
    sections.push(h('div', { class: 'section' },
      h('div', { class: 'kicker' }, 'For next week'),
      r.focus.map((f) => h('div', { style: 'margin-bottom:10px' }, h('h3', {}, f.title), h('p', {}, f.why))),
    ));
  }
  if (r.question) {
    sections.push(h('div', { class: 'section' }, h('div', { class: 'kicker' }, r.week ? 'To carry into next week' : 'To sit with'), h('p', { class: 'question' }, r.question)));
  }
  sections.push(h('p', { class: 'small muted disclaimer' },
    `Written by AI using only the words written here. This is a reflection, not medical, mental-health, or professional advice${r.passages?.length ? ', and not a word from God' : ''}.`));
  return h('div', { class: 'card reflection' }, sections);
}

async function requestReflection(id) {
  const s = session;
  const e = s?.get(id);
  if (!e || e.locked || pending.has(id)) return;
  const ai = s.settings.ai || { provider: 'hosted' };
  let payload;
  if (e.kind === 'week') {
    const fmt = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
    const entries = (e.sources || []).map((sid) => s.get(sid)).filter((x) => x && !x.locked)
      .sort((a, b) => (a.created < b.created ? -1 : 1))
      .map((x) => ({ date: fmt.format(new Date(x.created)), text: x.text }));
    if (!entries.length) {
      errors.set(id, 'The entries from that week are gone or sealed, so there’s nothing to reflect on.');
      return;
    }
    payload = { kind: 'week', faith: e.faith, lens: e.lens, entries };
  } else {
    payload = { kind: 'entry', faith: e.faith, lens: e.lens, text: e.text };
  }
  pending.add(id);
  errors.delete(id);
  try {
    const reflection = await reflect(ai, payload);
    if (session === s) {
      await s.updateEntry(id, { reflection });
      if (isHosted(ai)) await s.saveSettings({ usage: usageAfterOne(s.settings) });
    }
  } catch (err) {
    errors.set(id, err.message);
  } finally {
    pending.delete(id);
    if (session === s && current.name === 'entry' && current.params.id === id) rerender();
  }
}

VIEWS.ai = ({ notice } = {}) => {
  const ai = session.settings.ai || { provider: 'hosted' };
  let choice = ai.provider || 'hosted';
  const body = h('div', { class: 'stack' });

  const draw = () => {
    const p = PROVIDERS[choice];
    const keyField = choice === 'hosted' ? null : h('div', { class: 'stack' },
      choice === 'openrouter'
        ? h('div', { class: 'stack' },
            h('button', { class: 'primary block', onclick: async () => {
              await session.saveSettings({ pendingProvider: 'openrouter' });
              startOpenRouterSignIn();
            } }, 'Sign in with OpenRouter'),
            h('p', { class: 'small muted center' }, 'Or paste a key below.'))
        : null,
      passField('aikey', `${p.label} API key`, 'off', { placeholder: ai.provider === choice && ai.key ? '•••••••• (saved)' : p.keyHint }),
      h('div', {}, h('label', { for: 'aimodel' }, 'Model'),
        h('input', { id: 'aimodel', type: 'text', autocapitalize: 'off', spellcheck: 'false', value: ai.provider === choice && ai.model ? ai.model : p.defaultModel })),
    );
    body.replaceChildren(
      ...Object.entries(PROVIDERS).map(([id, prov]) =>
        h('label', { class: 'card toggle', style: 'align-items:flex-start' },
          h('input', { type: 'radio', name: 'provider', value: id, checked: id === choice, onchange: () => { choice = id; draw(); } }),
          h('span', {}, h('strong', {}, prov.label), h('br'), h('span', { class: 'small muted' }, prov.detail)))),
      keyField,
      h('div', { class: 'error', id: 'err' }),
      h('button', { class: choice === 'openrouter' ? 'block' : 'primary block', onclick: save }, 'Save'),
    );
  };

  const save = async () => {
    if (choice === 'hosted') {
      await session.saveSettings({ ai: { provider: 'hosted' } });
      return show('settings');
    }
    const typed = val('aikey').trim();
    const key = typed || (ai.provider === choice ? ai.key : '');
    if (!key) return setError(choice === 'openrouter' ? 'Sign in with OpenRouter, or paste a key.' : 'Paste your API key.');
    await session.saveSettings({ ai: { provider: choice, key, model: val('aimodel').trim() || PROVIDERS[choice].defaultModel } });
    show('settings');
  };

  draw();
  return [
    topbar(back('settings', '← Settings')),
    h('h2', {}, 'AI for reflections'),
    notice ? h('div', { class: 'card soft' }, notice) : null,
    h('p', { class: 'muted' }, 'Writing and saving never leave this device. When you tap Reflect, that entry goes to the AI you pick here. With your own account, it goes straight from this device to that provider; BeStill’s server never sees it. Your key is encrypted inside your journal, but the app can use it while your journal is open, so give it a monthly spending limit at your provider.'),
    body,
  ];
};

VIEWS.privacy = () => {
  const row = (title, body) => h('div', { class: 'resource' }, h('div', { class: 'ref' }, title), h('p', { class: 'small', style: 'margin:4px 0 0' }, body));
  return [
    topbar(h('button', { class: 'ghost', onclick: () => (session ? show('settings') : boot()) }, '← Back')),
    h('h2', {}, 'We don’t sell your information. We don’t have it.'),
    h('p', {}, 'Your journal is locked with your passcode and kept only on your phone. No account, no name, no email. We couldn’t read it if we wanted to.'),

    h('h3', { style: 'margin-top:22px' }, 'What leaves your phone, and when'),
    h('div', { class: 'card' },
      row('Writing, saving, My people', 'Nothing. Ever. Entries, sealed entries, the people you add, and their notes are encrypted and stay on this device.'),
      row('Tap Reflect', 'That one entry (or the week’s entries you chose) goes to the AI to write your reply. We don’t keep it or log it. The AI provider handles it under its own data policy.'),
      row('Your own AI', 'It goes straight from your phone to your provider. We never see it.'),
      row('Share an entry or ask for a note', 'A scrambled copy we can’t read. It’s deleted after the reply, or after 7 days.'),
      row('Opening the app', 'Like any website, our host sees your internet address to deliver the page. It’s never connected to what you write.'),
    ),

    h('h3', { style: 'margin-top:22px' }, 'You’re in control'),
    h('div', { class: 'card stack' },
      h('p', { style: 'margin-bottom:0' }, 'Never tap Reflect or share, and nothing you write ever leaves this device.'),
      h('p', { style: 'margin-bottom:0' }, 'Back up your journal any time. The backup file stays encrypted, so only your passcode opens it.'),
      h('p', { style: 'margin-bottom:0' }, 'Erase it any time from Settings, and it’s gone. There’s no copy anywhere else.'),
      h('p', { style: 'margin-bottom:0' }, 'No analytics, no ads, no trackers, no third-party scripts. The page can only talk to BeStill and, if you choose one, your own AI provider.'),
    ),

    h('h3', { style: 'margin-top:22px' }, 'The honest limits'),
    h('div', { class: 'card stack' },
      h('p', { style: 'margin-bottom:0' }, 'If you forget your passcode, nobody can recover your journal, including us. That’s the price of no one else holding a key.'),
      h('p', { style: 'margin-bottom:0' }, 'Anyone holding your unlocked phone can read what’s on screen. BeStill locks itself when you step away, so keep your phone locked too.'),
      h('p', { style: 'margin-bottom:0' }, 'A shared link without a phrase can be read by whoever has it. Use a shared phrase for anything sensitive.'),
    ),
  ];
};

VIEWS.innerUnlock = ({ then }) => {
  const btn = h('button', { class: 'primary block', type: 'submit' }, 'Open');
  return [
    topbar(back()),
    h('h2', {}, 'Second lock'),
    h('p', { class: 'muted' }, 'Sealed entries need your second passphrase.'),
    h('form', { class: 'stack', onsubmit: async (ev) => {
      ev.preventDefault();
      await busy(btn, 'Opening…', async () => {
        try {
          await session.unlockInner(val('ip'));
          show(then?.name || 'home', then?.params || {});
        } catch (e) {
          setError(e instanceof BadPasscodeError ? 'That passphrase didn’t open it.' : e.message);
        }
      });
    } },
      passField('ip', 'Second passphrase', 'current-password', { 'data-autofocus': true }),
      h('div', { class: 'error', id: 'err' }),
      btn,
    ),
  ];
};

VIEWS.settings = () => {
  const sel = faithSelect(session.settings.faith);
  const lensWrap = h('div', {},
    h('label', {}, 'Default lens'),
    lensPicker(session.settings.lens || 'both', (v) => session.saveSettings({ lens: v })),
  );
  lensWrap.hidden = sel.value === 'none';
  sel.addEventListener('change', async () => {
    lensWrap.hidden = sel.value === 'none';
    await session.saveSettings({ faith: sel.value });
  });

  const exportBtn = h('button', { class: 'block', onclick: () => {
    const blob = new Blob([session.exportBackup()], { type: 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `still-backup-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  } }, 'Download encrypted backup');

  return [
    topbar(back()),
    h('h2', {}, 'Settings'),

    h('div', { class: 'card stack' },
      h('h3', {}, 'Faith & lens'),
      h('div', {}, h('label', { for: 'faith' }, 'Faith tradition'), sel),
      lensWrap,
      h('p', { class: 'small muted' }, 'Applies to new entries.'),
    ),

    h('div', { class: 'card stack' },
      h('h3', {}, 'AI for reflections'),
      h('p', { class: 'small', style: 'margin-bottom:0' },
        isHosted(session.settings.ai)
          ? `BeStill’s free reflections: ${quotaStatus(session.settings).left} of ${FREE_PER_WEEK} left this week.`
          : `Your ${PROVIDERS[session.settings.ai.provider].label} account (${session.settings.ai.model}).`),
      h('button', { class: 'block', onclick: () => show('ai') }, isHosted(session.settings.ai) ? 'Connect your own AI' : 'Change'),
    ),

    h('div', { class: 'card stack' },
      h('h3', {}, 'Trusted people'),
      (session.settings.trusted || []).length
        ? (session.settings.trusted || []).map((t, i) => h('div', { class: 'row' },
            h('span', {}, t.name), h('div', { class: 'spacer' }),
            h('button', { class: 'ghost', onclick: (ev) => { ev.currentTarget.textContent = ev.currentTarget.textContent === 'Show phrase' ? t.phrase : 'Show phrase'; } }, 'Show phrase'),
            h('button', { class: 'ghost danger', onclick: async () => { await session.saveSettings({ trusted: session.settings.trusted.filter((_, j) => j !== i) }); rerender(); } }, 'Remove')))
        : h('p', { class: 'small muted', style: 'margin-bottom:0' }, 'People you share with using a phrase show up here. Add someone the first time you share an entry with them.'),
    ),

    h('div', { class: 'card stack' },
      h('h3', {}, 'Locks'),
      h('button', { class: 'block', onclick: () => show('changePasscode') }, 'Change passcode'),
      session.hasInnerLock
        ? h('button', { class: 'block', onclick: () => show('removeInner') }, 'Remove second lock')
        : h('button', { class: 'block', onclick: () => show('addInner') }, 'Add a second lock'),
      h('label', { class: 'toggle' },
        h('input', { type: 'checkbox', checked: session.wipeAfterFailures, onchange: (e) => session.setWipeAfterFailures(e.target.checked) }),
        `Erase this journal after ${WIPE_AFTER} wrong passcodes`),
      h('p', { class: 'small muted' }, 'BeStill locks itself after 5 minutes without activity, or when you leave it for a minute.'),
    ),

    h('div', { class: 'card stack' },
      h('h3', {}, 'Backup'),
      h('p', { class: 'small muted' }, 'Your journal lives only on this device. A backup file stays encrypted, so you’ll need the passcode you had when you made it.'),
      exportBtn,
      restoreButton('Restore from a backup'),
    ),

    h('div', { class: 'card stack' },
      h('h3', {}, 'Privacy'),
      h('p', { class: 'small', style: 'margin-bottom:0' }, 'We don’t sell your information. We don’t have it. Your journal stays encrypted on this phone.'),
      h('button', { class: 'block', onclick: () => show('privacy') }, 'What leaves your phone, and when'),
    ),

    h('div', { class: 'card stack' }, h('h3', {}, 'Erase'), eraseControls(() => show('welcome'))),
  ];
};

VIEWS.changePasscode = () => {
  const btn = h('button', { class: 'primary block', type: 'submit' }, 'Change passcode');
  return [
    topbar(back('settings', '← Settings')),
    h('h2', {}, 'Change passcode'),
    h('form', { class: 'stack', onsubmit: async (ev) => {
      ev.preventDefault();
      const a = val('n1'), b = val('n2');
      { const weak = passcodeProblem(a); if (weak) return setError(weak); }
      if (a !== b) return setError('The new passcodes don’t match.');
      await busy(btn, 'Changing…', async () => {
        try {
          await session.changePasscode(val('old'), a);
          show('settings');
        } catch (e) {
          setError(e instanceof BadPasscodeError ? 'Your current passcode is not right.' : e.message);
        }
      });
    } },
      passField('old', 'Current passcode', 'current-password', { 'data-autofocus': true }),
      passField('n1', 'New passcode', 'new-password'),
      passField('n2', 'New passcode again', 'new-password'),
      h('div', { class: 'error', id: 'err' }),
      btn,
    ),
  ];
};

VIEWS.addInner = () => {
  const btn = h('button', { class: 'primary block', type: 'submit' }, 'Add second lock');
  return [
    topbar(back('settings', '← Settings')),
    h('h2', {}, 'Add a second lock'),
    h('p', { class: 'muted' }, 'Sealed entries are encrypted twice and need this passphrase as well as your journal passcode. Like your passcode, it can’t be recovered.'),
    h('form', { class: 'stack', onsubmit: async (ev) => {
      ev.preventDefault();
      const a = val('i1'), b = val('i2');
      { const weak = passcodeProblem(a); if (weak) return setError(weak); }
      if (a !== b) return setError('Those two don’t match.');
      await busy(btn, 'Adding…', async () => {
        try {
          await session.setInnerLock(a);
          show('settings');
        } catch (e) {
          setError(e.message);
        }
      });
    } },
      passField('i1', 'Second passphrase', 'new-password', { 'data-autofocus': true }),
      passField('i2', 'Type it again', 'new-password'),
      h('div', { class: 'error', id: 'err' }),
      btn,
    ),
  ];
};

VIEWS.removeInner = () => {
  const btn = h('button', { class: 'primary block', type: 'submit' }, 'Remove second lock');
  return [
    topbar(back('settings', '← Settings')),
    h('h2', {}, 'Remove second lock'),
    h('p', { class: 'muted' }, 'Sealed entries will become ordinary entries, still protected by your journal passcode.'),
    h('form', { class: 'stack', onsubmit: async (ev) => {
      ev.preventDefault();
      await busy(btn, 'Removing…', async () => {
        try {
          await session.removeInnerLock(val('ip'));
          show('settings');
        } catch (e) {
          setError(e instanceof BadPasscodeError ? 'That passphrase didn’t open it.' : e.message);
        }
      });
    } },
      passField('ip', 'Second passphrase', 'current-password', { 'data-autofocus': true }),
      h('div', { class: 'error', id: 'err' }),
      btn,
    ),
  ];
};

// ---- Sharing for another perspective -----------------------------------------------

const activeShares = (e) => (e.shares || []).filter((s) => s.expires > Date.now() && !s.collected);

/**
 * Collect replies and notes waiting on the server. Runs after unlock and when an entry is opened.
 * Order matters: a reply is saved into the encrypted journal first, and only then is the server copy
 * deleted (ack). If anything is interrupted, the next run finds it again and the share id prevents
 * a duplicate.
 */
let checking = false;
async function checkShares(onlyId) {
  if (!session || checking) return;
  checking = true;
  const s = session;
  let changed = false;
  const now = () => new Date().toISOString();
  try {
    for (const e of s.entries) {
      if (e.locked || !e.shares?.length || (onlyId && e.id !== onlyId)) continue;
      let shares = e.shares.map((x) => ({ ...x }));
      const replies = [...(e.replies || [])];
      let dirty = false;
      for (const sh of shares) {
        if (sh.collected) continue;
        if (sh.expires <= Date.now()) { sh.drop = true; dirty = true; continue; }
        let r;
        try {
          r = await collectReply(sh);
        } catch {
          continue; // offline or server hiccup: try again next time
        }
        if (r.status === 'waiting') continue;
        dirty = true;
        if (r.status === 'gone') { sh.drop = true; continue; }
        if (!replies.some((x) => x.shareId === sh.id)) {
          replies.push(r.status === 'replied'
            ? { shareId: sh.id, name: String(r.reply.name || '').slice(0, 60), text: String(r.reply.text || '').slice(0, 4000), received: now(), seen: false, hidden: false }
            : { shareId: sh.id, system: true, text: `The link you shared${sh.to ? ` with ${sh.to}` : ''} was locked after too many wrong phrases. Nobody read it. You can share again if you’d like.`, received: now(), seen: false });
        }
        sh.collected = true;
      }
      if (dirty) {
        if (session !== s) return;
        shares = shares.filter((x) => !x.drop);
        await s.updateEntry(e.id, { shares, replies }); // 1. saved locally first
        changed = true;
      }
      // 2. then delete the server copies of anything collected (now or in an earlier, interrupted run)
      const acked = [];
      for (const sh of shares.filter((x) => x.collected)) {
        try { await stopSharing(sh); acked.push(sh.id); } catch { /* retry next time */ }
      }
      if (acked.length && session === s) await s.updateEntry(e.id, { shares: shares.filter((x) => !acked.includes(x.id)) });
    }

    // Notes for hard days from people we asked: same save-then-delete order.
    let people = (s.settings.people || []).map((p) => ({ ...p, requests: (p.requests || []).map((r) => ({ ...r })), notes: [...(p.notes || [])] }));
    let dirty = false;
    for (const p of people) {
      for (const r of p.requests) {
        if (r.collected) continue;
        if (r.expires <= Date.now()) { r.drop = true; dirty = true; continue; }
        let res;
        try {
          res = await collectReply(r);
        } catch {
          continue;
        }
        if (res.status === 'waiting') continue;
        dirty = true;
        if (res.status === 'replied' && !p.notes.some((n) => n.requestId === r.id)) {
          p.notes.push({ requestId: r.id, text: String(res.reply.text || '').slice(0, 4000), from: String(res.reply.name || '').slice(0, 60), received: now(), seen: false });
        }
        if (res.status === 'gone') r.drop = true;
        else r.collected = true;
      }
      p.requests = p.requests.filter((r) => !r.drop);
    }
    if (dirty && session === s) {
      await s.saveSettings({ people });
      changed = true;
    }
    const acked = [];
    for (const p of people) for (const r of p.requests.filter((x) => x.collected)) {
      try { await stopSharing(r); acked.push(r.id); } catch { /* retry next time */ }
    }
    if (acked.length && session === s) {
      people = people.map((p) => ({ ...p, requests: p.requests.filter((r) => !acked.includes(r.id)) }));
      await s.saveSettings({ people });
    }
  } finally {
    checking = false;
  }
  if (changed && session === s && ['home', 'entry', 'people', 'person', 'reminders'].includes(current.name)) rerender();
}

function sharesSection(e) {
  const live = activeShares(e);
  const replies = e.replies || [];
  if (!live.length && !replies.length) return null;
  const nodes = [];
  for (const sh of live) {
    const days = Math.max(1, Math.ceil((sh.expires - Date.now()) / 86400e3));
    nodes.push(h('div', { class: 'card small stack' },
      h('div', {}, `⏳ Shared${sh.to ? ` with ${sh.to}` : ''}. Waiting for their perspective.`),
      sh.protected ? h('div', { class: 'muted' }, '🔑 They’ll need the phrase you agreed on.') : null,
      h('div', { class: 'muted' }, `The link works for ${days} more ${days === 1 ? 'day' : 'days'}, or until they reply.`),
      h('div', { class: 'row wrap' },
        h('button', { class: 'ghost', onclick: () => show('shareLink', { id: e.id, shareId: sh.id }) }, 'Show link'),
        h('button', { class: 'ghost danger', onclick: async (ev) => {
          await busy(ev.currentTarget, 'Stopping…', async () => {
            await stopSharing(sh).catch(() => {});
            await session.updateEntry(e.id, { shares: (e.shares || []).filter((x) => x.id !== sh.id) });
            rerender();
          });
        } }, 'Stop sharing'),
      ),
    ));
  }
  replies.forEach((r, i) => {
    if (r.system) {
      nodes.push(h('div', { class: 'card warn small row' }, h('span', {}, r.text), h('div', { class: 'spacer' }),
        h('button', { class: 'ghost', onclick: () => session.updateEntry(e.id, { replies: replies.filter((_, j) => j !== i) }).then(rerender) }, 'Dismiss')));
      return;
    }
    const update = (patch) => session.updateEntry(e.id, { replies: replies.map((x, j) => (j === i ? { ...x, ...patch } : x)) }).then(rerender);
    nodes.push(h('div', { class: 'card stack' },
      h('div', { class: 'kicker' }, `Another perspective${r.name ? ` · ${r.name}` : ''}`),
      r.hidden
        ? h('p', { class: 'muted small', style: 'margin-bottom:0' }, 'You hid this reply.')
        : h('p', { class: 'entry-text', style: 'margin-bottom:0' }, r.text),
      h('div', { class: 'row wrap' },
        h('span', { class: 'small muted' }, fmtDate(r.received)),
        h('div', { class: 'spacer' }),
        h('button', { class: 'ghost', onclick: () => update({ hidden: !r.hidden }) }, r.hidden ? 'Show' : 'Hide'),
        h('button', { class: 'ghost danger', onclick: () => session.updateEntry(e.id, { replies: replies.filter((_, j) => j !== i) }).then(rerender) }, 'Delete'),
      ),
    ));
  });
  return h('div', { class: 'stack', style: 'margin-top:14px' }, nodes);
}

VIEWS.share = ({ id }) => {
  const e = session.get(id);
  if (!e || e.locked) return VIEWS.home();
  const trusted = session.settings.trusted || [];
  let includeReflection = false;
  let who = trusted.length ? 't0' : 'new';
  const whoBox = h('div', { class: 'stack' });

  const drawWho = () => {
    const opt = (value, title, detail) =>
      h('label', { class: 'card toggle', style: 'align-items:flex-start' },
        h('input', { type: 'radio', name: 'who', value, checked: who === value, onchange: () => { who = value; drawWho(); } }),
        h('span', {}, h('strong', {}, title), h('br'), h('span', { class: 'small muted' }, detail)));
    whoBox.replaceChildren(
      ...trusted.map((t, i) => opt('t' + i, t.name, 'Needs the phrase you two agreed on')),
      opt('new', 'Someone new', 'Agree on a phrase with them first'),
      who === 'new'
        ? h('div', { class: 'card stack' },
            h('div', {}, h('label', { for: 'tname' }, 'Their name (just for you)'), h('input', { id: 'tname', type: 'text', maxlength: '40', placeholder: 'e.g. Josh' })),
            passField('tp1', 'A phrase you both know', 'off', { placeholder: 'a few words, e.g. blue truck on Elm street' }),
            passField('tp2', 'Type it again', 'off'),
            h('p', { class: 'small muted', style: 'margin-bottom:0' }, 'Tell them the phrase in person or on a call, not in the same text as the link. BeStill remembers it for next time, encrypted in your journal.'),
            h('label', { class: 'toggle' }, h('input', { type: 'checkbox', id: 'tsave', checked: true }), 'Save them as a trusted person'))
        : null,
      opt('open', 'Anyone with the link', 'Simplest, but whoever has the link can read it'),
    );
  };
  drawWho();

  const create = async (btn) => {
    let phrase = null, to = null;
    if (who === 'new') {
      const name = val('tname').trim();
      const p1 = val('tp1'), p2 = val('tp2');
      if (!name) return setError('Add their name so you’ll know who this was for.');
      if (normalizePhrase(p1).length < 8) return setError('Use a phrase of at least 8 characters. A few words works best.');
      if (normalizePhrase(p1) !== normalizePhrase(p2)) return setError('Those phrases don’t match.');
      phrase = p1; to = name;
    } else if (who.startsWith('t')) {
      const t = trusted[Number(who.slice(1))];
      phrase = t.phrase; to = t.name;
    }
    await busy(btn, 'Creating link…', async () => {
      try {
        if (who === 'new' && document.getElementById('tsave')?.checked) {
          await session.saveSettings({ trusted: [...trusted.filter((t) => t.name !== to), { name: to, phrase }] });
        }
        const sh = await createShare({ text: e.text, note: val('note').trim(), reflection: includeReflection ? e.reflection : null, created: e.created, phrase, to });
        await session.updateEntry(id, { shares: [...(e.shares || []), sh] });
        show('shareLink', { id, shareId: sh.id });
      } catch (err) {
        setError(err.message);
      }
    });
  };

  return [
    topbar(back()),
    h('h2', {}, 'Ask someone you trust'),
    h('p', { class: 'muted' }, 'Sometimes another perspective is what we need. Share this one entry with someone, and they can write back. Their reply comes into your journal.'),
    h('div', { class: 'card small stack' },
      h('div', {}, '🔐  The entry is encrypted on this device. BeStill’s server can’t read it.'),
      h('div', {}, '🔑  With a shared phrase, the link alone isn’t enough. After 5 wrong phrases the link locks for good.'),
      h('div', {}, '⏳  One reply, and the link stops working after 7 days. You can stop sharing any time.'),
      h('div', {}, '👤  They don’t need an account, and they won’t see anything else in your journal.'),
    ),
    h('h3', { style: 'margin-top:18px' }, 'Who is this for?'),
    whoBox,
    h('div', { class: 'stack', style: 'margin-top:14px' },
      h('div', {}, h('label', { for: 'note' }, 'A note to them (optional)'),
        h('input', { id: 'note', type: 'text', maxlength: '300', placeholder: 'e.g. I’d really value your take on this.' })),
      e.reflection?.mode === 'reflection'
        ? h('label', { class: 'toggle' }, h('input', { type: 'checkbox', onchange: (ev) => (includeReflection = ev.target.checked) }), 'Include the reflection BeStill wrote')
        : null,
      h('div', { class: 'error', id: 'err' }),
      h('button', { class: 'primary block', onclick: (ev) => create(ev.currentTarget) }, 'Create private link'),
    ),
  ];
};

VIEWS.shareLink = ({ id, shareId }) => {
  const e = session.get(id);
  const sh = e?.shares?.find((x) => x.id === shareId);
  if (!sh) return VIEWS.entry({ id });
  const link = shareLink(sh);
  const status = h('div', { class: 'small muted center' });
  return [
    topbar(h('button', { class: 'ghost', onclick: () => show('entry', { id }) }, '← Entry')),
    h('h2', {}, 'Your private link'),
    h('p', { class: 'muted' }, `Send this to ${sh.to || 'the person you trust'}, by text or however you usually talk. When they reply, it will show up under this entry.`),
    sh.protected ? h('div', { class: 'card soft small', style: 'margin-bottom:12px' }, `🔑 ${sh.to || 'They'} will need your shared phrase to open it. Don’t put the phrase in the same message as the link.`) : null,
    h('input', { type: 'text', readonly: true, value: link, onfocus: (ev) => ev.target.select() }),
    h('div', { class: 'stack', style: 'margin-top:14px' },
      navigator.share
        ? h('button', { class: 'primary block', onclick: () => navigator.share({ text: 'I’d value your perspective on something I wrote. This link is private:', url: link }).catch(() => {}) }, 'Send…')
        : null,
      h('button', { class: navigator.share ? 'block' : 'primary block', onclick: async () => {
        try { await navigator.clipboard.writeText(link); status.textContent = 'Copied.'; } catch { status.textContent = 'Press and hold the link above to copy it.'; }
      } }, 'Copy link'),
      status,
    ),
  ];
};

VIEWS.shared = ({ link, creds, state }) => {
  const leave = () => { sessionStorage.removeItem(SHARE_SLOT); history.replaceState(null, '', location.pathname); boot(); };
  const frame = (...kids) => [
    h('header', { class: 'topbar' }, h('div', { class: 'brand' }, logo(), 'BeStill'), h('div', { class: 'spacer' })),
    ...kids,
    h('p', { class: 'small muted center', style: 'margin-top:28px' },
      'BeStill is a private journal. ', h('a', { href: '#', onclick: (ev) => { ev.preventDefault(); leave(); } }, 'Start your own')),
  ];

  if (link.protected && !creds) {
    const btn = h('button', { class: 'primary block', type: 'submit' }, 'Open');
    return frame(
      h('h2', {}, 'This was shared just with you'),
      h('p', { class: 'muted' }, 'Enter the phrase you and the person who sent this agreed on.'),
      h('form', { class: 'stack', onsubmit: async (ev) => {
        ev.preventDefault();
        const phrase = val('sp');
        if (!phrase.trim()) return;
        await busy(btn, 'Checking…', async () => {
          const c = await credentials(link, phrase);
          try {
            const r = await openShared(link, c);
            show('shared', { link, creds: c, state: r });
          } catch (err) {
            if (err.locked) return show('shared', { link, creds: c, state: { error: err.message } });
            setError(err.message);
          }
        });
      } },
        passField('sp', 'Shared phrase', 'off', { 'data-autofocus': true }),
        h('div', { class: 'error', id: 'err', text: state?.phraseError || '' }),
        btn,
      ),
    );
  }
  if (!state) {
    const c = creds || { keyStr: link.secret, auth: null };
    openShared(link, c)
      .then((r) => current.name === 'shared' && show('shared', { link, creds: c, state: r }))
      .catch((err) => current.name === 'shared' && show('shared', { link, creds: c, state: { error: err.message } }));
    return frame(h('div', { class: 'card soft row' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('span'), h('span'), h('span')), h('span', { class: 'muted' }, 'Opening…')));
  }
  if (state.error) return frame(h('h2', {}, 'This link isn’t available'), h('p', { class: 'muted' }, state.error));
  if (state.answered || state.sent) {
    return frame(
      h('h2', {}, state.sent ? (state.note ? 'Your note was sent' : 'Your reply was sent') : 'A reply has already been sent'),
      h('p', { class: 'muted' }, state.sent
        ? state.note
          ? `Thank you. ${state.who} will have your words for the days they need them most.`
          : 'Thank you for taking the time. They’ll read it privately in their journal. This link no longer opens the entry.'
        : 'This link has already been used.'),
    );
  }

  const c = state.content;
  if (c.type === 'note-request') {
    const who = c.fromName || 'Someone';
    return frame(
      h('h2', {}, `${who} asked you for a note`),
      h('p', {}, `${who} is keeping a few words from the people who care about them, to read on hard days. Would you write one?`),
      h('div', { class: 'card soft small stack' },
        h('div', {}, 'Some ideas, if it helps:'),
        h('div', {}, '• Why they matter to you'),
        h('div', {}, '• A memory you hold onto'),
        h('div', {}, '• Something you’d want them to remember when things are dark')),
      h('div', { class: 'stack', style: 'margin-top:14px' },
        h('textarea', { id: 'reply', maxlength: '3000', placeholder: `Dear ${who}…`, style: 'min-height:30vh' }),
        h('div', {}, h('label', { for: 'rname' }, 'Sign as'), h('input', { id: 'rname', type: 'text', maxlength: '60', placeholder: 'Your name' })),
        h('p', { class: 'small muted', style: 'margin-bottom:0' }, `Only ${who} will see this. It’s encrypted, and it’s kept on their phone.`),
        h('div', { class: 'error', id: 'err' }),
        h('button', { class: 'primary block', onclick: async (ev) => {
          const text = val('reply').trim();
          if (!text) return setError('Write something first.');
          await busy(ev.currentTarget, 'Sending…', async () => {
            try {
              await sendReply(link, creds, { name: val('rname').trim(), text });
              show('shared', { link, creds, state: { sent: true, note: true, who } });
            } catch (err) {
              setError(err.message);
            }
          });
        } }, 'Send my note'),
      ),
    );
  }
  const worried = looksLikeCrisis(c.text);
  return frame(
    h('h2', {}, 'Someone wants your perspective'),
    h('p', { class: 'muted' }, 'They shared this from their private journal, just with you. Only people with this link can read it.'),
    c.note ? h('div', { class: 'card soft' }, h('p', { style: 'margin-bottom:0' }, `“${c.note}”`)) : null,
    worried
      ? h('div', { class: 'card warn stack', style: 'margin-top:14px' },
          h('strong', {}, 'If you’re worried about them'),
          h('p', { style: 'margin-bottom:0' }, 'What they wrote sounds heavy. Reaching out directly, a call, a visit, matters more than any written reply. If they might be in danger, these lines can help you and them:'),
          resourceList())
      : null,
    h('div', { class: 'card', style: 'margin-top:14px' },
      h('div', { class: 'small muted', style: 'margin-bottom:8px' }, `Written ${fmtDate(c.created)}`),
      h('div', { class: 'entry-text' }, c.text)),
    c.reflection ? h('div', { style: 'margin-top:14px' }, h('div', { class: 'kicker' }, 'The reflection BeStill wrote for them'), renderReflection(c.reflection)) : null,
    h('hr'),
    h('h3', {}, 'Your perspective'),
    h('p', { class: 'small muted' }, 'Listen more than you fix. Be honest and kind. You get one reply, and they’ll read it privately.'),
    h('div', { class: 'stack' },
      h('textarea', { id: 'reply', maxlength: '3000', placeholder: 'What do you see? What would you want them to know?', style: 'min-height:30vh' }),
      h('div', {}, h('label', { for: 'rname' }, 'Sign as (optional)'), h('input', { id: 'rname', type: 'text', maxlength: '60', placeholder: 'Your first name, or leave blank' })),
      h('div', { class: 'error', id: 'err' }),
      h('button', { class: 'primary block', onclick: async (ev) => {
        const text = val('reply').trim();
        if (!text) return setError('Write something first.');
        await busy(ev.currentTarget, 'Sending…', async () => {
          try {
            await sendReply(link, creds, { name: val('rname').trim(), text });
            show('shared', { link, creds, state: { sent: true } });
          } catch (err) {
            setError(err.message);
          }
        });
      } }, 'Send my reply'),
    ),
  );
};

// ---- My people ---------------------------------------------------------------------
// People who care about me, and people I care about. Stored only inside the encrypted settings.
// Never sent to any AI. Shown on hard days and on the crisis screen, alongside (never instead of) help lines.

const QUESTIONS = {
  cares: [
    ['say', 'If they knew you were having a hard time, what would they say to you?'],
    ['memory', 'A memory with them that matters to you'],
    ['why', 'How do you know they care about you?'],
  ],
  'care-about': [
    ['why', 'Why do they matter to you?'],
    ['carrying', 'What might they be carrying right now?'],
    ['show', 'A small way you could show up for them'],
  ],
};
const CHECK_IN_DAYS = 7;

const people = () => session.settings.people || [];
/** Digits only, with at most one leading +. Only this ever goes into a tel: or sms: link. */
const cleanPhone = (p) => {
  const raw = String(p || '').trim();
  const digits = raw.replace(/\D/g, '').slice(0, 15);
  return digits.length >= 3 ? (raw.startsWith('+') ? '+' : '') + digits : '';
};
const savePeople = (list) => session.saveSettings({ people: list });

function contactButtons(p, textBody) {
  const phone = cleanPhone(p.phone);
  if (!phone) return null;
  return h('div', { class: 'row wrap' },
    h('a', { class: 'btn primary', href: `tel:${phone}` }, `Call ${p.name}`),
    h('a', { class: 'btn', href: `sms:${phone}${textBody ? `?&body=${encodeURIComponent(textBody)}` : ''}` }, 'Text'));
}

/** People I care about whom I haven't checked on in a while (only if they asked for reminders). */
function dueCheckIns() {
  const cutoff = Date.now() - CHECK_IN_DAYS * 86400e3;
  return people().filter((p) => p.kind === 'care-about' && p.remind && new Date(p.lastCheckIn || p.added).getTime() < cutoff);
}

async function markCheckedIn(id) {
  await savePeople(people().map((p) => (p.id === id ? { ...p, lastCheckIn: new Date().toISOString() } : p)));
}

function yourPeopleCard() {
  const cares = people().filter((p) => p.kind === 'cares');
  if (!cares.length) return null;
  return h('div', { class: 'card soft stack', style: 'margin-bottom:14px' },
    h('h3', {}, 'Your people'),
    h('p', { class: 'small', style: 'margin-bottom:0' }, 'These people care about you. Reaching one of them right now could help.'),
    cares.map((p) => h('div', { class: 'stack', style: 'margin-top:6px' },
      h('strong', {}, p.name, p.relation ? ` · ${p.relation}` : ''),
      p.notes?.length ? h('blockquote', {}, p.notes[p.notes.length - 1].text) : p.answers?.say ? h('p', { class: 'small', style: 'margin-bottom:0' }, `They’d say: “${p.answers.say}”`) : null,
      contactButtons(p, 'Hey, I’m having a hard time. Can we talk?'),
    )),
  );
}

VIEWS.people = () => {
  const list = people();
  const section = (kind, title, empty) => {
    const items = list.filter((p) => p.kind === kind);
    return h('div', { class: 'stack', style: 'margin-top:18px' },
      h('div', { class: 'row' }, h('h3', { style: 'margin-bottom:0' }, title), h('div', { class: 'spacer' }),
        h('button', { class: 'ghost', onclick: () => show('personEdit', { kind }) }, '+ Add')),
      items.length
        ? items.map((p) => h('button', { class: 'entry-item card', onclick: () => show('person', { id: p.id }) },
            h('span', { class: 'date' }, p.relation || (kind === 'cares' ? 'Cares about me' : 'I care about them'),
              p.notes?.some((n) => !n.seen) ? ' · 💌 new note' : ''),
            h('span', { class: 'snippet' }, p.name)))
        : h('p', { class: 'small muted', style: 'margin-bottom:0' }, empty),
    );
  };
  return [
    topbar(back()),
    h('h2', {}, 'My people'),
    h('p', { class: 'muted' }, 'On hard days it’s easy to forget who’s in your corner. Keep them here. This stays encrypted on your phone and is never sent to the AI.'),
    list.some((p) => p.kind === 'cares')
      ? h('button', { class: 'primary block', onclick: () => show('reminders') }, '💛 I need a reminder')
      : null,
    section('cares', 'People who care about me', 'Add someone who’s in your corner: family, a friend, a mentor, someone from church.'),
    section('care-about', 'People I care about', 'Add someone you want to keep showing up for.'),
  ];
};

VIEWS.personEdit = ({ id, kind }) => {
  const existing = id ? people().find((p) => p.id === id) : null;
  const k = existing?.kind || kind;
  const field = (key, label, value, extra = {}) =>
    h('div', {}, h('label', { for: key }, label), h('input', { id: key, type: 'text', value: value || '', ...extra }));
  const area = (key, label, value) =>
    h('div', {}, h('label', { for: 'q_' + key }, label), h('textarea', { id: 'q_' + key, value: value || '', maxlength: '1000', style: 'min-height:90px;font-size:1rem' }));
  return [
    topbar(h('button', { class: 'ghost', onclick: () => show(existing ? 'person' : 'people', existing ? { id } : {}) }, '← Back')),
    h('h2', {}, existing ? `Edit ${existing.name}` : k === 'cares' ? 'Someone who cares about me' : 'Someone I care about'),
    h('div', { class: 'stack' },
      field('pname', 'Name', existing?.name, { maxlength: '40', 'data-autofocus': true }),
      field('prel', 'Who they are to you (optional)', existing?.relation, { maxlength: '40', placeholder: 'e.g. Brother, best friend, pastor' }),
      field('pphone', 'Phone (optional, for one-tap call or text)', existing?.phone, { inputmode: 'tel', maxlength: '24' }),
      QUESTIONS[k].map(([key, label]) => area(key, label, existing?.answers?.[key])),
      k === 'care-about'
        ? h('label', { class: 'toggle' }, h('input', { type: 'checkbox', id: 'premind', checked: existing ? !!existing.remind : true }), `Remind me to check on them if it’s been ${CHECK_IN_DAYS} days`)
        : null,
      h('div', { class: 'error', id: 'err' }),
      h('button', { class: 'primary block', onclick: async () => {
        const name = val('pname').trim();
        if (!name) return setError('Add their name.');
        const answers = Object.fromEntries(QUESTIONS[k].map(([key]) => [key, val('q_' + key).trim()]));
        const base = { name, relation: val('prel').trim(), phone: val('pphone').trim(), answers, remind: k === 'care-about' ? !!document.getElementById('premind')?.checked : false };
        if (existing) {
          await savePeople(people().map((p) => (p.id === id ? { ...p, ...base } : p)));
          show('person', { id });
        } else {
          const p = { id: randomId(), kind: k, added: new Date().toISOString(), notes: [], requests: [], ...base };
          await savePeople([...people(), p]);
          show('person', { id: p.id });
        }
      } }, 'Save'),
      h('p', { class: 'small muted center' }, '🔒 Encrypted on this device. Never sent to the AI.'),
    ),
  ];
};

VIEWS.person = ({ id }) => {
  const p = people().find((x) => x.id === id);
  if (!p) return VIEWS.people();
  if (p.notes?.some((n) => !n.seen)) savePeople(people().map((x) => (x.id === id ? { ...x, notes: x.notes.map((n) => ({ ...n, seen: true })) } : x)));
  if ((p.requests || []).some((r) => r.expires > Date.now() || r.collected)) setTimeout(() => checkShares(), 0);
  const answered = QUESTIONS[p.kind].filter(([key]) => p.answers?.[key]);
  const liveRequests = (p.requests || []).filter((r) => r.expires > Date.now() && !r.collected);

  let confirmRemove = false;
  const removeBtn = h('button', { class: 'ghost danger', onclick: async () => {
    if (!confirmRemove) { confirmRemove = true; removeBtn.textContent = 'Tap again to remove'; return; }
    for (const r of liveRequests) await stopSharing(r).catch(() => {});
    await savePeople(people().filter((x) => x.id !== id));
    show('people');
  } }, 'Remove');

  return [
    topbar(h('button', { class: 'ghost', onclick: () => show('people') }, '← My people')),
    h('h2', {}, p.name),
    p.relation ? h('p', { class: 'muted' }, p.relation) : null,
    contactButtons(p, p.kind === 'care-about' ? 'Hey, thinking of you. How are you doing?' : ''),
    p.kind === 'care-about' && cleanPhone(p.phone)
      ? h('button', { class: 'ghost', onclick: async () => { await markCheckedIn(id); rerender(); } }, p.lastCheckIn ? `Checked in ${fmtDate(p.lastCheckIn)} · Mark again` : 'I checked in with them')
      : null,
    (p.notes || []).length
      ? h('div', { class: 'stack', style: 'margin-top:16px' },
          h('div', { class: 'kicker' }, 'Notes from them for hard days'),
          p.notes.map((n, i) => h('div', { class: 'card stack' },
            h('p', { class: 'entry-text', style: 'margin-bottom:0' }, n.text),
            h('div', { class: 'row' }, h('span', { class: 'small muted' }, `${n.from ? `${n.from} · ` : ''}${fmtDate(n.received)}`), h('div', { class: 'spacer' }),
              h('button', { class: 'ghost danger', onclick: async () => { await savePeople(people().map((x) => (x.id === id ? { ...x, notes: x.notes.filter((_, j) => j !== i) } : x))); rerender(); } }, 'Delete')))))
      : null,
    answered.length
      ? h('div', { class: 'card stack', style: 'margin-top:16px' },
          answered.map(([key, label]) => h('div', {}, h('div', { class: 'kicker' }, label), h('p', { style: 'margin-bottom:0' }, p.answers[key]))))
      : null,
    p.kind === 'cares'
      ? h('div', { class: 'stack', style: 'margin-top:16px' },
          liveRequests.length
            ? h('div', { class: 'card small stack' }, `⏳ You asked ${p.name} for a note. It will show up here when they write it.`,
                h('div', { class: 'row wrap' },
                  h('button', { class: 'ghost', onclick: () => show('noteLink', { id, requestId: liveRequests[0].id }) }, 'Show link'),
                  h('button', { class: 'ghost danger', onclick: async () => {
                    for (const r of liveRequests) await stopSharing(r).catch(() => {});
                    await savePeople(people().map((x) => (x.id === id ? { ...x, requests: [] } : x)));
                    rerender();
                  } }, 'Cancel request')))
            : h('button', { class: 'block', onclick: () => show('noteRequest', { id }) }, `💌 Ask ${p.name} for a note for hard days`),
        )
      : null,
    h('div', { class: 'row wrap', style: 'margin-top:16px' },
      h('button', { class: 'ghost', onclick: () => show('personEdit', { id }) }, 'Edit'), h('div', { class: 'spacer' }), removeBtn),
  ];
};

VIEWS.noteRequest = ({ id }) => {
  const p = people().find((x) => x.id === id);
  if (!p) return VIEWS.people();
  return [
    topbar(h('button', { class: 'ghost', onclick: () => show('person', { id }) }, '← Back')),
    h('h2', {}, `Ask ${p.name} for a note`),
    h('p', { class: 'muted' }, `${p.name} gets a private link where they can write you a note to keep for hard days: why you matter to them, a memory, something they want you to remember. It comes back into your journal, encrypted.`),
    h('div', { class: 'stack' },
      h('div', {}, h('label', { for: 'myname' }, 'Your name, so they know who’s asking'),
        h('input', { id: 'myname', type: 'text', maxlength: '40', value: session.settings.myName || '' })),
      h('p', { class: 'small muted', style: 'margin-bottom:0' }, 'The link only asks for a note. It doesn’t show them anything from your journal. Anyone with the link could write the note, so send it only to them.'),
      h('div', { class: 'error', id: 'err' }),
      h('button', { class: 'primary block', onclick: async (ev) => {
        const fromName = val('myname').trim();
        if (!fromName) return setError('Add your name so they know who’s asking.');
        await busy(ev.currentTarget, 'Creating link…', async () => {
          try {
            const r = await createNoteRequest({ fromName, to: p.name });
            await session.saveSettings({ myName: fromName });
            await savePeople(people().map((x) => (x.id === id ? { ...x, requests: [...(x.requests || []), r] } : x)));
            show('noteLink', { id, requestId: r.id });
          } catch (err) {
            setError(err.message);
          }
        });
      } }, 'Create link'),
    ),
  ];
};

VIEWS.noteLink = ({ id, requestId }) => {
  const p = people().find((x) => x.id === id);
  const r = p?.requests?.find((x) => x.id === requestId);
  if (!r) return VIEWS.person({ id });
  const link = shareLink(r);
  const status = h('div', { class: 'small muted center' });
  return [
    topbar(h('button', { class: 'ghost', onclick: () => show('person', { id }) }, `← ${p.name}`)),
    h('h2', {}, 'Send this to ' + p.name),
    h('p', { class: 'muted' }, 'When they write their note, it will show up on their page here, and on your reminders.'),
    h('input', { type: 'text', readonly: true, value: link, onfocus: (ev) => ev.target.select() }),
    h('div', { class: 'stack', style: 'margin-top:14px' },
      navigator.share
        ? h('button', { class: 'primary block', onclick: () => navigator.share({ text: 'Would you write me a short note I can keep for hard days? It’s private:', url: link }).catch(() => {}) }, 'Send…')
        : null,
      h('button', { class: navigator.share ? 'block' : 'primary block', onclick: async () => {
        try { await navigator.clipboard.writeText(link); status.textContent = 'Copied.'; } catch { status.textContent = 'Press and hold the link above to copy it.'; }
      } }, 'Copy link'),
      status,
    ),
  ];
};

VIEWS.reminders = () => {
  const cares = people().filter((p) => p.kind === 'cares');
  if (people().some((p) => p.notes?.some((n) => !n.seen))) {
    savePeople(people().map((p) => ({ ...p, notes: (p.notes || []).map((n) => ({ ...n, seen: true })) })));
  }
  return [
    topbar(back()),
    h('h2', {}, 'You are cared about'),
    h('p', { class: 'muted' }, 'Hard days lie to us about this. Here’s what’s true.'),
    cares.map((p) => h('div', { class: 'card stack', style: 'margin-top:14px' },
      h('h3', { style: 'margin-bottom:0' }, p.name, p.relation ? h('span', { class: 'small muted' }, ` · ${p.relation}`) : null),
      (p.notes || []).map((n) => h('blockquote', {}, n.text)),
      p.answers?.say ? h('div', {}, h('div', { class: 'kicker' }, 'What they’d say'), h('p', { style: 'margin-bottom:0' }, p.answers.say)) : null,
      p.answers?.memory ? h('div', {}, h('div', { class: 'kicker' }, 'A memory'), h('p', { style: 'margin-bottom:0' }, p.answers.memory)) : null,
      p.answers?.why ? h('div', {}, h('div', { class: 'kicker' }, 'How you know'), h('p', { style: 'margin-bottom:0' }, p.answers.why)) : null,
      contactButtons(p, 'Hey, I’m having a hard time. Can we talk?'),
    )),
    h('p', { class: 'small center', style: 'margin-top:22px' }, 'If it feels like more than a hard day, ',
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); show('crisis', {}); } }, 'reach a crisis line now'), '.'),
  ];
};

function checkInCard() {
  const due = dueCheckIns();
  if (!due.length) return null;
  const p = due[0];
  return h('div', { class: 'card stack', style: 'margin-top:14px' },
    h('div', { class: 'small' }, `💛 It’s been a little while. Thinking of ${p.name}?`),
    h('div', { class: 'row wrap' },
      cleanPhone(p.phone)
        ? h('a', { class: 'btn primary', href: `sms:${cleanPhone(p.phone)}?&body=${encodeURIComponent('Hey, thinking of you. How are you doing?')}`, onclick: () => markCheckedIn(p.id) }, 'Send a quick text')
        : h('button', { class: 'primary', onclick: async () => { await markCheckedIn(p.id); rerender(); } }, 'I reached out'),
      h('button', { class: 'ghost', onclick: async () => { await markCheckedIn(p.id); rerender(); } }, 'Not now')),
  );
}

// ---- Locking --------------------------------------------------------------------

function lockNow() {
  if (!session) return;
  session.lock();
  session = null;
  draft = { text: '', lens: null, sealed: false };
  pending.clear();
  errors.clear();
  show('lock');
}

let lastActive = Date.now();
let hiddenAt = 0;
for (const ev of ['pointerdown', 'keydown', 'input', 'scroll']) {
  window.addEventListener(ev, () => (lastActive = Date.now()), { passive: true, capture: true });
}
setInterval(() => {
  if (session && Date.now() - lastActive > IDLE_LOCK_MS) lockNow();
}, 15e3);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = Date.now();
    document.body.classList.add('veiled');
  } else {
    document.body.classList.remove('veiled');
    if (session && Date.now() - hiddenAt > HIDDEN_LOCK_MS) lockNow();
  }
});

// ---- Boot -----------------------------------------------------------------------

/** Runs right after the journal opens: finishes an OpenRouter sign-in that was waiting on the unlock. */
async function afterUnlock() {
  setTimeout(() => checkShares(), 0);
  if (!hasPendingOpenRouterSignIn()) return show('home');
  try {
    const key = await finishOpenRouterSignIn();
    const model = session.settings.ai?.provider === 'openrouter' ? session.settings.ai.model : PROVIDERS.openrouter.defaultModel;
    await session.saveSettings({ ai: { provider: 'openrouter', key, model }, pendingProvider: null });
    show('ai', { notice: 'Connected to OpenRouter. Reflections now use your OpenRouter account.' });
  } catch (e) {
    show('ai', { notice: e.message });
  }
}

const SHARE_SLOT = 'bestill.openShare';
function boot() {
  // Move a share link's key out of the address bar (and browser history) right away.
  let shared = parseShareHash();
  if (shared) {
    sessionStorage.setItem(SHARE_SLOT, location.hash);
    history.replaceState(null, '', location.pathname + location.search);
  } else {
    const kept = sessionStorage.getItem(SHARE_SLOT);
    shared = kept ? parseShareHash(kept) : null;
  }
  if (shared) return show('shared', { link: shared });
  if (session) return show('home');
  show(hasVault(storage) ? 'lock' : 'welcome');
}

if (window.top !== window.self) {
  // Never run inside someone else's frame (protects against click-jacking where headers can't be set).
  $app.replaceChildren(h('p', {}, 'BeStill can only be opened directly. ', h('a', { href: location.href, target: '_top', rel: 'noopener' }, 'Open BeStill')));
} else if (!window.crypto?.subtle) {
  $app.replaceChildren(h('p', {}, 'This browser can’t encrypt your journal. Please open BeStill over https in an up-to-date browser.'));
} else {
  captureOpenRouterCode();
  boot();
}
