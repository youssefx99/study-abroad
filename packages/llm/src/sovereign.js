import { chatModelId, runChatPrompt } from './chat-completions.js';

/**
 * The SovereignEG dev engine.
 *
 * SovereignEG is an Egyptian OpenAI-compatible provider whose Student plan
 * includes a free daily allowance on `SovereignEG/Qwen3.8-27B-FP8`. Its API is
 * Chat Completions only — the Responses API is not available — so it shares the
 * adapter in `chat-completions.js` with the Gemini engine.
 *
 * Unlike the Gemini free tier, the Student allowance resets at 00:00 Cairo time
 * and the model is served on SovereignEG's own GPUs. The default model supports
 * `response_format.json_schema`, so structured output is enforced the same way
 * as Gemini. A 402 means the daily allowance or credit is used up; a 429 is a
 * short burst limit and is retried.
 */

/**
 * The model id for this deployment. SovereignEG's catalog changes, so the id is
 * an env override rather than a hardcoded constant.
 * @returns {string}
 */
export function sovereignModelId() {
  return chatModelId('sovereign');
}

/**
 * Runs one prompt through SovereignEG's OpenAI-compatible Chat Completions
 * endpoint.
 *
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
 * @returns {Promise<{ text: string, usage: { promptTokens: number, completionTokens: number, reasoningTokens: number, totalTokens: number, model: string } }>}
 */
export function runSovereignPrompt(request) {
  return runChatPrompt('sovereign', request);
}
