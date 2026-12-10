import OpenAI from 'openai';
import { AppError, getErrorMessage } from '@flow/shared';
import { paceRequest, sleep } from './throttle.js';

/**
 * Shared adapter for OpenAI-compatible Chat Completions providers.
 *
 * Both dev providers below speak the same wire format, so the pacing, retry,
 * usage and error handling live here once. A provider entry only describes the
 * things that differ: where its key and base URL come from, what model id it
 * uses, and whether it enforces JSON Schema through `response_format`.
 *
 * `gemini` and `sovereign` both support `response_format.json_schema`, so the
 * schema is enforced by the provider. If a future model on either provider does
 * not, set `supportsJsonSchema: false` for it: the schema is then appended to
 * the system prompt and the reply is parsed tolerantly.
 */

// Includes the first try. Four attempts with the pacing gap between them absorb
// a one-minute quota reset; a daily reset is reported instead of waited out.
const MAX_ATTEMPTS = 4;
// Waiting longer than this inside a step would look like a hung run. The
// provider reports the reset time, so the user gets it in the error instead.
const MAX_RETRY_WAIT_MS = 90_000;

/** @type {Record<string, {
 *   name: string,
 *   apiKeyEnv: string,
 *   keyHint: string,
 *   modelEnv: string,
 *   defaultModel: string,
 *   baseUrlEnv: string,
 *   defaultBaseUrl: string,
 *   usageTag: string,
 *   supportsJsonSchema: boolean,
 *   reasoningEffort: string | null,
 *   docsHint: string
 * }>} */
export const CHAT_PROVIDERS = {
  gemini: {
    name: 'Gemini',
    apiKeyEnv: 'GEMINI_API_KEY',
    keyHint: 'create a free key at aistudio.google.com/apikey',
    modelEnv: 'FLOW_GEMINI_MODEL',
    defaultModel: 'gemini-4-hydrogen',
    baseUrlEnv: 'FLOW_GEMINI_BASE_URL',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    usageTag: 'gemini',
    supportsJsonSchema: true,
    reasoningEffort: 'low',
    docsHint: 'switch FLOW_LLM_ENGINE=opencode',
  },
  sovereign: {
    name: 'SovereignEG',
    apiKeyEnv: 'SOVEREIGN_API_KEY',
    keyHint: 'create a key in the SovereignEG dashboard (Dashboard -> Keys)',
    modelEnv: 'FLOW_SOVEREIGN_MODEL',
    defaultModel: 'SovereignEG/Qwen3.8-27B-FP8',
    baseUrlEnv: 'FLOW_SOVEREIGN_BASE_URL',
    defaultBaseUrl: 'https://backend.sovereigneg.com/v1',
    usageTag: 'sovereign',
    // The default model advertises `response_format` in /v1/models, and a live
    // call returned valid JSON under it.
    supportsJsonSchema: true,
    // Qwen3.8 accepts none/low/medium/xhigh. Email drafting does not need
    // thinking, and hidden reasoning is billed as output, so keep it off.
    reasoningEffort: 'none',
    docsHint: 'try another model under Settings, or set FLOW_LLM_ENGINE=opencode',
  },
};

/**
 * The model id for a provider. Free-tier ids change, so they are env overrides
 * rather than hardcoded constants.
 * @param {string} providerKey
 * @returns {string}
 */
export function chatModelId(providerKey) {
  const provider = CHAT_PROVIDERS[providerKey];
  if (!provider) throw new AppError(`Unknown chat provider "${providerKey}".`, 500);
  return process.env[provider.modelEnv]?.trim() || provider.defaultModel;
}

/**
 * The base URL for a provider. The override exists for the test harness (a
 * local fake server) and for pointing at a mirror.
 * @param {string} providerKey
 * @returns {string}
 */
export function chatBaseUrl(providerKey) {
  const provider = CHAT_PROVIDERS[providerKey];
  if (!provider) throw new AppError(`Unknown chat provider "${providerKey}".`, 500);
  return process.env[provider.baseUrlEnv]?.trim() || provider.defaultBaseUrl;
}

/**
 * Normalises Chat Completions usage. Providers report thinking tokens in two
 * different places depending on the response: sometimes inside
 * `completion_tokens_details.reasoning_tokens` (and therefore already inside
 * `completion_tokens`), and sometimes only in `total_tokens`, leaving the
 * parts short of the total. Both are handled, so the recount always adds up.
 * @param {any} usage
 * @param {string} model
 * @param {string} tag
 * @returns {{ promptTokens: number, completionTokens: number, reasoningTokens: number, totalTokens: number, model: string }}
 */
function readChatUsage(usage, model, tag) {
  const promptTokens = Number(usage?.prompt_tokens ?? 0) || 0;
  const completionTotal = Number(usage?.completion_tokens ?? 0) || 0;
  const totalTokens = Number(usage?.total_tokens ?? promptTokens + completionTotal) || 0;
  const reportedReasoning = Number(usage?.completion_tokens_details?.reasoning_tokens ?? 0) || 0;

  // Anything the total counts that the parts do not explain is hidden thinking.
  const impliedReasoning = Math.max(0, totalTokens - promptTokens - completionTotal);
  const reasoningTokens = Math.max(reportedReasoning, impliedReasoning);

  return {
    promptTokens,
    // When the details field says reasoning is part of completion_tokens, take
    // it out so it is not counted twice; otherwise completion stands alone.
    completionTokens: Math.max(0, completionTotal - reportedReasoning),
    reasoningTokens,
    totalTokens,
    model: `${model} (${tag})`,
  };
}

/**
 * Renders a millisecond wait the way a person reads a quota reset.
 * @param {number} ms
 * @returns {string}
 */
function formatWait(ms) {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))}s`;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.round(minutes / 60)}h`;
}

/**
 * How long the provider asked us to wait, if it said.
 *
 * The OpenAI-compatible endpoint returns a `Retry-After` header for some
 * errors, and Gemini's own body carries `RetryInfo.retryDelay` ("36s") for
 * quota failures. Both are honoured; the countdown in the message is the last
 * resort. `null` means "no advice, use exponential backoff".
 *
 * @param {any} error
 * @returns {number | null}
 */
function retryAfterMs(error) {
  const headers = error?.headers;
  const raw =
    typeof headers?.get === 'function'
      ? headers.get('retry-after')
      : headers && typeof headers === 'object'
        ? headers['retry-after']
        : null;

  if (raw != null && String(raw).trim()) {
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
    const at = Date.parse(String(raw));
    if (Number.isFinite(at)) return Math.max(0, at - Date.now());
  }

  const body = error?.error;
  const detailLists = [body?.details, body?.error?.details];
  for (const details of detailLists) {
    if (!Array.isArray(details)) continue;
    for (const detail of details) {
      const delay = detail?.retryDelay;
      if (typeof delay !== 'string') continue;
      const match = /^(\d+(?:\.\d+)?)s$/.exec(delay.trim());
      if (match) return Math.round(Number(match[1]) * 1000);
    }
  }

  const match = /\bretry in (\d+(?:\.\d+)?)s/i.exec(getErrorMessage(error));
  if (match) return Math.round(Number(match[1]) * 1000);

  return null;
}

/**
 * Turns an SDK error into something the user can act on.
 * @param {any} error
 * @param {typeof CHAT_PROVIDERS[string]} provider
 * @param {string} model
 * @param {number | null} [resetInMs] quota reset the provider reported
 * @returns {AppError}
 */
function translateChatError(error, provider, model, resetInMs = null) {
  const status = typeof error?.status === 'number' ? error.status : undefined;
  const message = getErrorMessage(error);

  if (status === 401) {
    return new AppError(
      `${provider.name} rejected the API key. Check the key under Settings, or ${provider.apiKeyEnv} in .env (${provider.keyHint}).`,
      401,
    );
  }
  if (status === 402) {
    return new AppError(
      `${provider.name} has no credit or daily allowance left for "${model}". ` +
        'Check Billing -> Plans in the dashboard; the free daily allowance resets at 00:00 Cairo time.',
      402,
    );
  }
  if (status === 403) {
    return new AppError(
      `${provider.name} refused this key (403). Check that it can reach "${model}" and is not restricted.`,
      403,
    );
  }
  if (status === 429) {
    const reset = resetInMs && resetInMs > 0 ? ` It resets in about ${formatWait(resetInMs)}.` : '';
    return new AppError(
      `${provider.name} rate-limited this run.${reset} ` +
        `Lower the concurrency under run options, raise FLOW_LLM_MIN_INTERVAL_MS, or ${provider.docsHint}.`,
      429,
    );
  }
  if (status === 404) {
    return new AppError(
      `${provider.name} model "${model}" is not available for this key. Pick a different model under Settings, or set ${provider.modelEnv}.`,
      404,
    );
  }
  if (status === 400) {
    return new AppError(`${provider.name} rejected the request: ${message}`, 400);
  }
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return new AppError(
      `${provider.name} is temporarily unavailable (${status}) after retries. Retry the step in a moment, or ${provider.docsHint}.`,
      status,
    );
  }
  return new AppError(`The ${provider.name} engine call failed: ${message}`, status ?? 502);
}

/**
 * Runs one prompt through an OpenAI-compatible Chat Completions endpoint.
 *
 * @param {string} providerKey
 * @param {{
 *   systemPrompt?: string,
 *   userPrompt: string,
 *   config: { model: string, maxOutputTokens?: number | null },
 *   outputSchema?: Record<string, unknown> | null,
 *   schemaName?: string,
 *   apiKey?: string | null,
 *   model?: string | null,
 *   baseUrl?: string | null,
 *   pace?: boolean,
 *   signal?: AbortSignal,
 *   logger?: { warn: (m: string) => void, debug: (m: string) => void }
 * }} request
 * @returns {Promise<{ text: string, usage: ReturnType<typeof readChatUsage> }>}
 */
export async function runChatPrompt(providerKey, request) {
  const provider = CHAT_PROVIDERS[providerKey];
  if (!provider) throw new AppError(`Unknown chat provider "${providerKey}".`, 500);

  const {
    systemPrompt = '',
    userPrompt,
    config,
    outputSchema = null,
    schemaName = 'structured_output',
    apiKey: requestKey,
    model: requestModel,
    baseUrl: requestBaseUrl,
    pace = true,
    signal,
    logger,
  } = request;

  // The key can arrive from the caller (hosted mode, where the visitor supplies
  // it) or from the environment (self-hosted deployments). The caller's key
  // wins, so one process can serve different users without sharing a credential.
  const apiKey = requestKey?.trim() || process.env[provider.apiKeyEnv]?.trim();
  if (!apiKey) {
    throw new AppError(
      `${provider.name} needs an API key. Add one under Settings, or set ${provider.apiKeyEnv} in .env (${provider.keyHint}).`,
      503,
    );
  }
  if (!userPrompt || !userPrompt.trim()) {
    throw new AppError('The rendered prompt was empty. Check the template for this step.', 422);
  }

  const model = requestModel?.trim() || chatModelId(providerKey);
  const baseURL = requestBaseUrl?.trim() || chatBaseUrl(providerKey);
  // Retries are handled below, where the delay the provider reports can be
  // honoured. Leaving the SDK's own retries on would multiply both the attempts
  // and the wait, and hide which policy actually ran.
  const client = new OpenAI({ apiKey, baseURL, maxRetries: 0 });

  // Providers that enforce JSON Schema through `response_format` do not need a
  // second instruction. Providers that ignore it do, or the model answers in
  // prose and parsing fails.
  let system = systemPrompt.trim();
  if (outputSchema && !provider.supportsJsonSchema) {
    const schema = JSON.stringify(outputSchema, null, 2);
    system = `${system ? `${system}\n\n` : ''}Return only one JSON object that matches this JSON Schema. ` +
      `No prose before or after it, no markdown, no code fences.\n${schema}`;
  }

  /** @type {any[]} */
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: userPrompt });

  /** @type {Record<string, unknown>} */
  const body = { model, messages };
  if (provider.reasoningEffort) body.reasoning_effort = provider.reasoningEffort;
  if (config.maxOutputTokens) body.max_tokens = config.maxOutputTokens;
  if (outputSchema && provider.supportsJsonSchema) {
    body.response_format = {
      type: 'json_schema',
      json_schema: { name: schemaName, schema: outputSchema, strict: true },
    };
  }

  logger?.debug(`${providerKey} engine -> ${model} (${baseURL})`);

  /** @type {any} */
  let response;
  for (let attempt = 1; ; attempt += 1) {
    // Wait out this process's request gap before every attempt, including
    // retries: a retry is a new request against the same per-minute budget.
    // Hosted calls run in a short-lived process where a process-wide pacer
    // coordinates nothing, so the caller can turn it off.
    if (pace) await paceRequest(providerKey, signal);

    try {
      response = await client.chat.completions.create(body, { signal });
      break;
    } catch (error) {
      if (signal?.aborted) throw new AppError('The model call was cancelled.', 499);

      const status = typeof error?.status === 'number' ? error.status : undefined;
      const retriable = status === 429 || status === 408 || status === undefined || status >= 500;
      const suggested = status === 429 || status === undefined ? retryAfterMs(error) : null;

      if (!retriable || attempt >= MAX_ATTEMPTS) {
        throw translateChatError(error, provider, model, suggested);
      }
      if (suggested !== null && suggested > MAX_RETRY_WAIT_MS) {
        // A daily counter, not a burst: sleeping would hold the step open for
        // hours and the run would look frozen. Report the reset instead.
        throw translateChatError(error, provider, model, suggested);
      }

      const delayMs = suggested ?? Math.min(4_000 * 2 ** (attempt - 1), 30_000);
      logger?.warn(
        `${provider.name} ${status ?? 'network'} failure; retrying in ${formatWait(delayMs)} ` +
          `(retry ${attempt} of ${MAX_ATTEMPTS - 1}).`,
      );
      await sleep(delayMs, signal);
    }
  }

  const finishReason = response?.choices?.[0]?.finish_reason ?? 'unknown';
  const text = response?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) {
    logger?.warn(`${provider.name} answered without text (finish_reason=${finishReason}).`);
    throw new AppError(
      `The ${provider.name} engine answered without any text. Check the provider's quota and status pages.`,
      502,
    );
  }
  if (finishReason === 'length') {
    logger?.warn(`${provider.name} stopped at the output cap (finish_reason=length); the reply may be truncated.`);
  }

  return { text, usage: readChatUsage(response.usage, model, provider.usageTag) };
}
