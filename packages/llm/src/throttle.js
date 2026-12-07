import { AppError } from '@flow/shared';

/**
 * Spaces out calls to the free model engines.
 *
 * Gemini's free tier allows only a handful of requests per minute. A run used
 * to fire every step as soon as the previous one returned, so a three-target
 * pipeline spent the whole minute's budget in a few seconds and the rest of the
 * run received 429s. This module keeps a process-wide minimum gap between
 * request starts: the calls still all happen, they just take longer.
 *
 * The gap is per process. The three stage services run as separate processes,
 * which is why the orchestrator also paces step dispatch while the Gemini
 * engine is active — that keeps the combined rate under the limit instead of
 * giving each service its own full budget.
 *
 * Configure with FLOW_LLM_MIN_INTERVAL_MS. Set it to 0 to disable pacing.
 */

/** @type {Map<string, { tail: Promise<void>, nextAt: number }>} */
const pacers = new Map();

/**
 * The default gap for each engine. OpenAI is deliberately absent: this is
 * pacing for a free quota, not a general rate limit for paid traffic.
 * 12s is about five requests per minute, which is below the free tier of every
 * current Gemini flash model. Lower it only if the key's quota allows more.
 * SovereignEG's Student plan allows 20 requests a minute, so 6s (ten a minute)
 * leaves headroom for the two-at-a-time limit while still finishing a run.
 */
const DEFAULT_INTERVALS = { gemini: 12_000, sovereign: 6_000 };

/**
 * The minimum gap between two request starts for an engine, in milliseconds.
 * Returns 0 when pacing is disabled.
 * @param {string} engine
 * @returns {number}
 */
export function requestIntervalMs(engine) {
  const raw = process.env.FLOW_LLM_MIN_INTERVAL_MS?.trim();
  if (raw) {
    const value = Number(raw);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return DEFAULT_INTERVALS[engine] ?? 0;
}

/**
 * A setTimeout that rejects when the caller aborts, so a cancelled run does not
 * sit inside a pacing wait until the timer expires.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AppError('The model call was cancelled.', 499));
      return;
    }

    /** @type {ReturnType<typeof setTimeout>} */
    let timer;
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AppError('The model call was cancelled.', 499));
    };

    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Waits until this engine may start another request, then reserves the slot.
 *
 * Callers queue on a promise chain rather than each computing `Date.now()`
 * independently: two simultaneous calls must not both decide the coast is clear
 * and leave together.
 *
 * @param {string} engine
 * @param {AbortSignal} [signal]
 * @returns {Promise<number>} how long this call had to wait, for logging
 */
export async function paceRequest(engine, signal) {
  const interval = requestIntervalMs(engine);
  if (interval <= 0) return 0;

  let pacer = pacers.get(engine);
  if (!pacer) {
    pacer = { tail: Promise.resolve(), nextAt: 0 };
    pacers.set(engine, pacer);
  }

  const turn = pacer.tail.then(async () => {
    const now = Date.now();
    // Reserve before sleeping, so a caller behind this one sees the slot this
    // call is about to occupy rather than the one before it.
    const startAt = Math.max(now, pacer.nextAt);
    pacer.nextAt = startAt + interval;
    const waitMs = startAt - now;
    if (waitMs > 0) await sleep(waitMs, signal);
    return waitMs;
  });

  // The tail must never stay rejected: the next caller would inherit the error.
  pacer.tail = turn.then(
    () => undefined,
    () => undefined,
  );

  return turn;
}
