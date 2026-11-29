// Where reflections come from.
//
//   hosted      BeStill's own server (free, limited to FREE_PER_WEEK per device).
//   openrouter  The person's OpenRouter account, via one-click sign-in or a pasted key.
//   anthropic   The person's Anthropic API key.
//   openai      The person's OpenAI API key.
//
// For the last three, the browser talks to the provider directly: BeStill's server never sees the
// writing or the key. Keys are kept inside the encrypted journal settings.

import { buildRequest, cleanReflection } from './prompt.js';
import { randomBytes, toB64 } from './crypto.js';
import { apiUrl } from './config.js';

export const FREE_PER_WEEK = 3;

export const PROVIDERS = {
  hosted: { label: 'BeStill (free)', detail: `${FREE_PER_WEEK} reflections a week, no setup` },
  openrouter: {
    label: 'OpenRouter',
    detail: 'Sign in once. Use Claude, GPT, and others, paid from your OpenRouter credits',
    defaultModel: 'anthropic/claude-sonnet-5.5',
    keyHint: 'sk-or-…',
  },
  anthropic: { label: 'Anthropic (Claude)', detail: 'Paste an API key from console.anthropic.com', defaultModel: 'claude-sonnet-5-5', keyHint: 'sk-ant-…' },
  openai: { label: 'OpenAI', detail: 'Paste an API key from platform.openai.com', defaultModel: 'gpt-6.2-sol', keyHint: 'sk-…' },
};

// ---- Weekly free allowance (counted on the device, inside the encrypted settings) ----

export function localWeekKey(d = new Date()) {
  const day = (d.getDay() + 6) % 7; // Monday = 0
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - day);
  const pad = (n) => String(n).padStart(2, '0');
  return `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`;
}

export function quotaStatus(settings, now = new Date()) {
  const week = localWeekKey(now);
  const used = settings?.usage?.week === week ? settings.usage.used : 0;
  return { week, used, left: Math.max(0, FREE_PER_WEEK - used) };
}

export function usageAfterOne(settings, now = new Date()) {
  const q = quotaStatus(settings, now);
  return { week: q.week, used: q.used + 1 };
}

export function isHosted(ai) {
  return !ai || !ai.provider || ai.provider === 'hosted';
}

// ---- Getting a reflection ---------------------------------------------------------

class ReflectError extends Error {}

function providerError(status, name) {
  if (status === 401 || status === 403) return new ReflectError(`${name} didn’t accept your key. Check it in Settings → AI for reflections.`);
  if (status === 402) return new ReflectError(`Your ${name} account is out of credits.`);
  if (status === 404) return new ReflectError(`${name} didn’t recognize the model name. Check it in Settings → AI for reflections.`);
  if (status === 429) return new ReflectError(`${name} is busy or rate-limiting. Try again in a minute.`);
  return new ReflectError(`${name} had a problem (${status}). Your writing is saved; try again in a bit.`);
}

async function post(url, headers, body, name) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    throw new ReflectError('You seem to be offline. Your writing is saved; try again when you’re connected.');
  }
  if (!res.ok) throw providerError(res.status, name);
  return res.json();
}

/**
 * payload: { kind: 'entry', faith, lens, text } or { kind: 'week', faith, lens, entries: [{date, text}] }
 * Returns a cleaned reflection object. Throws Error with a person-friendly message.
 */
export async function reflect(ai, payload) {
  const kind = payload.kind === 'week' ? 'week' : 'entry';

  if (isHosted(ai)) {
    let res;
    try {
      res = await fetch(apiUrl('api/reflect'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        body: JSON.stringify({ ...payload, kind }),
      });
    } catch {
      throw new ReflectError('You seem to be offline. Your writing is saved; try again when you’re connected.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.reflection) throw new ReflectError(data.error || 'Could not get a reflection. Your writing is saved; try again in a bit.');
    return data.reflection;
  }

  const { tool, system, user } = buildRequest({ ...payload, kind });
  const model = ai.model?.trim() || PROVIDERS[ai.provider]?.defaultModel;
  const maxTokens = kind === 'week' ? 2000 : 1500;
  let input;

  if (ai.provider === 'anthropic') {
    const data = await post(
      'https://api.anthropic.com/v1/messages',
      { 'x-api-key': ai.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      {
        model,
        max_tokens: maxTokens,
        system,
        tools: [tool],
        tool_choice: { type: 'tool', name: tool.name },
        messages: [{ role: 'user', content: user }],
      },
      'Anthropic',
    );
    input = data.content?.find((c) => c.type === 'tool_use')?.input;
  } else if (ai.provider === 'openrouter') {
    const data = await post(
      'https://openrouter.ai/api/v1/chat/completions',
      { authorization: `Bearer ${ai.key}`, 'x-title': 'BeStill' },
      {
        model,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.input_schema } }],
        tool_choice: { type: 'function', function: { name: tool.name } },
      },
      'OpenRouter',
    );
    input = parseArgs(data.choices?.[0]?.message?.tool_calls?.[0]?.function?.arguments);
  } else if (ai.provider === 'openai') {
    const data = await post(
      'https://api.openai.com/v1/responses',
      { authorization: `Bearer ${ai.key}` },
      {
        model,
        instructions: system,
        input: user,
        max_output_tokens: maxTokens * 2,
        tools: [{ type: 'function', name: tool.name, description: tool.description, parameters: tool.input_schema }],
        tool_choice: { type: 'function', name: tool.name },
      },
      'OpenAI',
    );
    input = parseArgs(data.output?.find((o) => o.type === 'function_call')?.arguments);
  } else {
    throw new ReflectError('Pick an AI for reflections in Settings.');
  }

  try {
    return cleanReflection(input, kind);
  } catch {
    throw new ReflectError('The reflection came back garbled. Your writing is saved; try again.');
  }
}

function parseArgs(s) {
  try {
    return typeof s === 'string' ? JSON.parse(s) : s;
  } catch {
    return null;
  }
}

// ---- Sign in with OpenRouter (OAuth PKCE) ------------------------------------------

const OR_VERIFIER = 'still.openrouter.verifier';
const OR_CODE = 'still.openrouter.code';
const b64url = (bytes) => toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function startOpenRouterSignIn() {
  const verifier = b64url(randomBytes(32));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = b64url(new Uint8Array(digest));
  sessionStorage.setItem(OR_VERIFIER, verifier);
  const callback = location.origin + location.pathname;
  location.href =
    'https://openrouter.ai/auth?' +
    new URLSearchParams({ callback_url: callback, code_challenge: challenge, code_challenge_method: 'S256' });
}

/** Call at startup: moves ?code=… out of the address bar and holds it until the journal is unlocked. */
export function captureOpenRouterCode() {
  const url = new URL(location.href);
  const code = url.searchParams.get('code');
  if (!code || !sessionStorage.getItem(OR_VERIFIER)) return;
  sessionStorage.setItem(OR_CODE, code);
  url.searchParams.delete('code');
  history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
}

export function hasPendingOpenRouterSignIn() {
  return !!sessionStorage.getItem(OR_CODE) && !!sessionStorage.getItem(OR_VERIFIER);
}

export async function finishOpenRouterSignIn() {
  const code = sessionStorage.getItem(OR_CODE);
  const verifier = sessionStorage.getItem(OR_VERIFIER);
  sessionStorage.removeItem(OR_CODE);
  sessionStorage.removeItem(OR_VERIFIER);
  if (!code || !verifier) throw new Error('The OpenRouter sign-in didn’t finish. Please try again.');
  const data = await post(
    'https://openrouter.ai/api/v1/auth/keys',
    {},
    { code, code_verifier: verifier, code_challenge_method: 'S256' },
    'OpenRouter',
  );
  if (!data.key) throw new Error('OpenRouter didn’t return a key. Please try again.');
  return data.key;
}
