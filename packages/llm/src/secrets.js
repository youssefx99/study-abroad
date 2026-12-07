import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODEL, DEFAULT_SOVEREIGN_MODEL } from '@flow/shared';

/**
 * Resolves the provider, model, and key without ever putting the key on the
 * wire.
 *
 * The orchestrator is the only writer of `data/secrets.json`; the stage
 * services read it. Passing the key between services in request bodies would
 * put it in every debug log and proxy trace, so they each read it locally
 * instead.
 *
 * Two things are stored here:
 *
 * 1. A key per provider, so switching between OpenAI and SovereignEG under
 *    Settings does not discard the other credential.
 * 2. The selected provider is read from the shared settings document, because
 *    the stage services must answer the same way the Settings screen does.
 */

// Anchored to the repository root for the same reason the store is: each
// service runs from its own folder. A relative `FLOW_DATA_DIR` anchors to the
// repository root too, so it never depends on the caller's working directory.
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DATA_DIR = process.env.FLOW_DATA_DIR
  ? path.isAbsolute(process.env.FLOW_DATA_DIR)
    ? path.resolve(process.env.FLOW_DATA_DIR)
    : path.resolve(PACKAGE_ROOT, process.env.FLOW_DATA_DIR)
  : path.join(PACKAGE_ROOT, 'data');
const SECRETS_FILE = path.join(DATA_DIR, 'secrets.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

/** @type {{ value: Record<string, string>, readAt: number }} */
let cache = { value: {}, readAt: 0 };
const CACHE_MS = 2_000;

/** @returns {Promise<Record<string, string>>} */
async function readSecrets() {
  if (Date.now() - cache.readAt < CACHE_MS) return cache.value;

  let value = {};
  if (existsSync(SECRETS_FILE)) {
    try {
      const parsed = JSON.parse(await readFile(SECRETS_FILE, 'utf-8'));
      value = {
        openaiApiKey: typeof parsed?.openaiApiKey === 'string' ? parsed.openaiApiKey.trim() : '',
        sovereignApiKey: typeof parsed?.sovereignApiKey === 'string' ? parsed.sovereignApiKey.trim() : '',
      };
    } catch {
      value = {};
    }
  }

  cache = { value, readAt: Date.now() };
  return value;
}

/**
 * The key for one provider. Environment wins over the stored key, so a
 * deployment can pin a key that the UI cannot overwrite.
 * @param {'openai' | 'sovereign'} [provider]
 * @returns {Promise<string | null>}
 */
export async function resolveApiKey(provider = 'openai') {
  if (provider === 'sovereign') {
    return process.env.SOVEREIGN_API_KEY?.trim() || (await readSecrets()).sovereignApiKey || null;
  }
  if (provider === 'openai') {
    return process.env.OPENAI_API_KEY?.trim() || (await readSecrets()).openaiApiKey || null;
  }
  return null;
}

/** Forces the next read to hit disk. Called after a key is changed. */
export function invalidateApiKeyCache() {
  cache = { value: {}, readAt: 0 };
}

/** The environment cannot be changed at runtime, but keep the pair symmetric. */
export function invalidateEngineCache() {
  invalidateApiKeyCache();
}

/** @returns {Promise<Record<string, unknown>>} */
async function readRawSettings() {
  if (!existsSync(SETTINGS_FILE)) return {};
  try {
    const parsed = JSON.parse(await readFile(SETTINGS_FILE, 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * The provider, model and credential every stage service should use.
 *
 * Precedence:
 * 1. `opencode` and `gemini` in FLOW_LLM_ENGINE — development engines that the
 *    Settings screen does not offer, so the environment keeps control of them.
 * 2. The provider saved under Settings.
 * 3. FLOW_LLM_ENGINE=sovereign, for a workspace that predates the switch.
 * 4. OpenAI.
 *
 * @returns {Promise<{
 *   provider: 'openai' | 'sovereign' | 'gemini' | 'opencode',
 *   model: string,
 *   apiKey: string | null,
 *   baseUrl: string | null,
 *   hasCredential: boolean
 * }>}
 */
export async function resolveEngineSelection() {
  const raw = await readRawSettings();
  const envEngine = process.env.FLOW_LLM_ENGINE?.trim().toLowerCase();

  /** @type {'openai' | 'sovereign' | 'gemini' | 'opencode'} */
  let provider;
  if (envEngine === 'opencode' || envEngine === 'gemini') {
    provider = envEngine;
  } else if (raw.provider === 'sovereign' || raw.provider === 'openai') {
    provider = raw.provider;
  } else if (envEngine === 'sovereign') {
    provider = 'sovereign';
  } else {
    provider = 'openai';
  }

  if (provider === 'sovereign') {
    const model =
      (typeof raw.sovereignModel === 'string' && raw.sovereignModel.trim()) ||
      process.env.FLOW_SOVEREIGN_MODEL?.trim() ||
      DEFAULT_SOVEREIGN_MODEL;
    const apiKey = await resolveApiKey('sovereign');
    return {
      provider,
      model,
      apiKey,
      baseUrl: process.env.FLOW_SOVEREIGN_BASE_URL?.trim() || null,
      hasCredential: Boolean(apiKey),
    };
  }

  if (provider === 'gemini') {
    const apiKey = process.env.GEMINI_API_KEY?.trim() || null;
    return {
      provider,
      model: process.env.FLOW_GEMINI_MODEL?.trim() || 'gemini-4-hydrogen',
      apiKey,
      baseUrl: process.env.FLOW_GEMINI_BASE_URL?.trim() || null,
      hasCredential: Boolean(apiKey),
    };
  }

  if (provider === 'opencode') {
    return {
      provider,
      model: process.env.FLOW_OPENCODE_MODEL?.trim() || DEFAULT_MODEL,
      apiKey: null,
      baseUrl: null,
      hasCredential: true,
    };
  }

  const model =
    (typeof raw.openaiModel === 'string' && raw.openaiModel.trim()) || DEFAULT_MODEL;
  const apiKey = await resolveApiKey('openai');
  return { provider, model, apiKey, baseUrl: null, hasCredential: Boolean(apiKey) };
}

export { SECRETS_FILE, DATA_DIR };
