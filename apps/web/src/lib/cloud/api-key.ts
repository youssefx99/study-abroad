/**
 * The visitor's own model provider keys.
 *
 * Rules this module exists to enforce:
 *
 * 1. A key is entered by the person using the app. The deployment never holds
 *    one, and the server never reads an environment key for a hosted model
 *    call.
 * 2. It is kept in this browser and sent only on the request that needs it, to
 *    this app's own `/api/execute` route, which forwards it to the selected
 *    provider and keeps no copy.
 * 3. "Remember on this device" is a deliberate choice, defaulting to off. On a
 *    shared or library computer, session storage means closing the tab ends it.
 * 4. Both providers' keys are kept independently, so switching between OpenAI
 *    and SovereignEG under Settings does not discard the other credential.
 *
 * The key is never written to a run record, a log, or an exported workspace.
 */

import { track } from '@/lib/analytics/client';

/** The two providers a person can choose between under Settings. */
export type LlmProvider = 'openai' | 'sovereign';

/** Every provider, in the order the Settings screen shows them. */
export const LLM_PROVIDERS: LlmProvider[] = ['openai', 'sovereign'];

// `flow:v1:openai-key` predates the switch, so the OpenAI key keeps its name.
// A SovereignEG key gets its own slot beside it.
const keyName = (provider: LlmProvider) => `flow:v1:${provider}-key`;
const rememberName = (provider: LlmProvider) => `flow:v1:${provider}-key-remember`;

export interface ApiKeyState {
  present: boolean;
  hint: string;
  remembered: boolean;
}

/** Proves which key is stored without showing it. */
export function maskKey(key: string): string {
  const value = String(key ?? '').trim();
  if (value.length < 12) return '••••';
  return `${value.slice(0, 6)}••••${value.slice(-4)}`;
}

function storageFor(remember: boolean): Storage | null {
  if (typeof window === 'undefined') return null;
  return remember ? window.localStorage : window.sessionStorage;
}

/**
 * @param provider the provider whose key to read
 * @returns the raw key, or an empty string. Never render this.
 */
export function getApiKey(provider: LlmProvider = 'openai'): string {
  if (typeof window === 'undefined') return '';
  const name = keyName(provider);

  try {
    // Session first: a key set for this session only should win over a stale
    // remembered one, so "use a different key just this once" behaves.
    return window.sessionStorage.getItem(name)?.trim() || window.localStorage.getItem(name)?.trim() || '';
  } catch {
    return '';
  }
}

export function getApiKeyState(provider: LlmProvider = 'openai'): ApiKeyState {
  const key = getApiKey(provider);
  let remembered = false;

  try {
    remembered = typeof window !== 'undefined' && window.localStorage.getItem(rememberName(provider)) === 'true';
  } catch {
    remembered = false;
  }

  return { present: Boolean(key), hint: key ? maskKey(key) : '', remembered };
}

/** Both providers at once, for the settings payload. */
export function getProviderKeyStates(): Record<LlmProvider, ApiKeyState> {
  return {
    openai: getApiKeyState('openai'),
    sovereign: getApiKeyState('sovereign'),
  };
}

export function setApiKey(provider: LlmProvider, key: string, remember: boolean): ApiKeyState {
  const value = key.trim();

  // Clear both stores for this provider first, so switching "remember" off does
  // not leave the previous key sitting in localStorage.
  clearApiKey(provider, false);

  const store = storageFor(remember);
  if (store && value) {
    store.setItem(keyName(provider), value);
    if (remember) window.localStorage.setItem(rememberName(provider), 'true');
    // That a key was added, never the key.
    track('action', { name: 'api_key.save', props: { provider } });
  }

  notify();
  return getApiKeyState(provider);
}

export function clearApiKey(provider: LlmProvider = 'openai', notifyListeners = true): void {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.removeItem(keyName(provider));
    window.localStorage.removeItem(rememberName(provider));
    window.sessionStorage.removeItem(keyName(provider));
  } catch {
    /* a browser with storage disabled has nothing to clear */
  }

  if (notifyListeners) notify();
}

/**
 * A cheap shape check, run before spending a request to find out the key is a
 * typo. Deliberately loose: providers have shipped several key formats and a
 * strict pattern would reject valid new ones.
 */
export function looksLikeKey(key: string): boolean {
  const value = key.trim();
  return value.length >= 20 && !/\s/.test(value);
}

/* Subscription, so the header badge and the settings tab agree without
   polling and without a global state library. */

type Listener = () => void;
const listeners = new Set<Listener>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribeToApiKey(listener: Listener): () => void {
  listeners.add(listener);

  // Another tab changing a key should update this one.
  const onStorage = (event: StorageEvent) => {
    if (!event.key || !event.key.startsWith('flow:v1:')) return;
    if (event.key.includes('-key')) listener();
  };

  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);

  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}
