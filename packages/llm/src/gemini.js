import { AppError } from '@flow/shared';
import { chatModelId, runChatPrompt } from './chat-completions.js';

/**
 * The Gemini dev engine.
 *
 * Gemini 4 Hydrogen is on Google's free tier, served through an
 * OpenAI-compatible Chat Completions endpoint. The wire adapter, pacing and
 * retries live in `chat-completions.js`, which SovereignEG shares; this module
 * only holds the Gemini-specific model id and its data policy.
 *
 * Data policy matters here: free-tier content may be used to improve Google
 * products, so the orchestrator refuses non-sample profiles unless
 * FLOW_GEMINI_ALLOW_REAL_DATA=1 is set explicitly.
 */

/**
 * The model id for this deployment. Free-tier model availability changes, so
 * it is an env override rather than a hardcoded constant.
 * @returns {string}
 */
export function geminiModelId() {
  return chatModelId('gemini');
}

/**
 * Refuses to send a non-sample applicant through the free tier unless the
 * deployment has explicitly opted in. Google may use free-tier prompts to
 * improve its products; the paid OpenAI path and seeded sample data are not
 * affected.
 *
 * The caller decides whether the Gemini engine is active — this function is
 * purely the data policy, which keeps it easy to test directly.
 *
 * @param {{ tags?: string[] }} profile
 * @throws {AppError} 403 when the profile is not a sample and no override is set
 */
export function assertGeminiDataPolicy(profile) {
  if (process.env.FLOW_GEMINI_ALLOW_REAL_DATA === '1') return;
  if ((profile?.tags ?? []).includes('sample')) return;

  throw new AppError(
    'The Gemini free engine may use prompts to improve Google products, so it only runs sample profiles unless FLOW_GEMINI_ALLOW_REAL_DATA=1 is set in .env.',
    403,
  );
}

/**
 * Runs one prompt through Gemini's OpenAI-compatible Chat Completions endpoint.
 *
 * @param {{
 *   systemPrompt?: string,
 *   userPrompt: string,
 *   config: { model: string, maxOutputTokens?: number | null },
 *   outputSchema?: Record<string, unknown> | null,
 *   schemaName?: string,
 *   signal?: AbortSignal,
 *   logger?: { warn: (m: string) => void, debug: (m: string) => void }
 * }} request
 * @returns {Promise<{ text: string, usage: { promptTokens: number, completionTokens: number, reasoningTokens: number, totalTokens: number, model: string } }>}
 */
export function runGeminiPrompt(request) {
  return runChatPrompt('gemini', request);
}
