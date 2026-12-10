import { AppError, getErrorMessage } from '@flow/shared';

/**
 * Web search as a first-class pipeline input.
 *
 * The OpenCode dev engine's one-shot endpoint cannot run provider tools, and
 * paid engines only search natively when they do. So the executor treats
 * search as data: it searches for the target here, then hands the results to
 * the model inside the prompt — which keeps research grounded no matter which
 * engine answers, and costs a single search call per step.
 *
 * Tavily is the provider: a free-tier search API authenticated with a Bearer
 * key from TAVILY_API_KEY. Verified contract (live): POST /search with
 * `{ query, max_results }` answers `{ results: [{ title, url, content, score }] }`.
 */

const ENDPOINT = 'https://api.tavily.com/search';
const EXTRACT_ENDPOINT = 'https://api.tavily.com/extract';
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_RESULTS_LIMIT = 20;
// Enough of a page to establish identity, current role, and recent work, while
// keeping a prompt with three pages inside a sane token budget.
const MAX_EXTRACT_CHARS = 6_000;

/**
 * Searches the web and returns trimmed, URL-bearing results.
 *
 * @param {string} query
 * @param {{ maxResults?: number, timeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<Array<{ title: string, url: string, snippet: string }>>}
 */
export async function searchWeb(query, options = {}) {
  const { maxResults = 5, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = options;

  if (!query || !query.trim()) {
    throw new AppError('The search query was empty.', 422);
  }

  const apiKey = process.env.TAVILY_API_KEY?.trim();
  if (!apiKey) {
    throw new AppError(
      'Web search is not configured: set TAVILY_API_KEY in .env (free key at tavily.com) so research steps get live results.',
      503,
    );
  }

  let response;
  try {
    response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        query: query.trim(),
        max_results: Math.min(Math.max(maxResults, 1), MAX_RESULTS_LIMIT),
      }),
      signal: signal ?? AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new AppError(`The search provider could not be reached: ${getErrorMessage(error)}`, 502);
  }

  if (!response.ok) {
    let detail = '';
    try {
      detail = JSON.stringify(await response.json()).slice(0, 200);
    } catch {
      /* a body that is not JSON says nothing worth keeping */
    }
    if (response.status === 401 || response.status === 403) {
      throw new AppError('Tavily rejected the API key. Check TAVILY_API_KEY in .env, or generate a new one at app.tavily.com.', 401);
    }
    if (response.status === 429) {
      const retryAfter = Number(response.headers.get('retry-after'));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? ` Retry in about ${Math.ceil(retryAfter / 60)} min.` : '';
      throw new AppError(`Tavily rate-limited the search.${wait}`, 429);
    }
    throw new AppError(`Tavily search failed with HTTP ${response.status}. ${detail}`.trim(), 502);
  }

  /** @type {any} */
  let data;
  try {
    data = await response.json();
  } catch {
    throw new AppError('Tavily returned something that is not JSON.', 502);
  }

  const results = (Array.isArray(data?.results) ? data.results : [])
    .filter((entry) => typeof entry?.url === 'string' && entry.url)
    .map((entry) => ({
      title: typeof entry.title === 'string' ? entry.title : '',
      url: entry.url,
      snippet: typeof entry.content === 'string' ? entry.content : '',
    }));

  if (!results.length) {
    throw new AppError(`Tavily returned no results for "${query.trim().slice(0, 80)}".`, 502);
  }

  return results;
}

/**
 * Renders search results as a prompt appendix the model can reason over.
 *
 * Kept next to the fetcher so the wire format and the prompt format stay one
 * decision.
 *
 * @param {string} query
 * @param {Array<{ title: string, url: string, snippet: string }>} results
 * @returns {string}
 */
export function renderSearchResults(query, results) {
  return [
    '',
    '---',
    `Web search results for "${query}" (fetched live via Tavily just before this request):`,
    ...results.map((result, index) => `[${index + 1}] ${result.title}\n    ${result.url}\n    ${result.snippet.trim()}`),
    '',
    'Treat these results as your primary evidence where relevant, and name the source URLs you relied on.',
    'If the results do not cover something the request asks for, say so explicitly instead of inventing it.',
  ].join('\n');
}

/**
 * Reads specific pages instead of searching for them.
 *
 * A target arrives with its own links — the faculty page, a lab page, Google
 * Scholar. A search for the person's name may or may not surface those pages,
 * and its snippets are too short to establish a current role or recent work.
 * Tavily's extract endpoint fetches each URL and returns the page text, which
 * is the evidence the research prompt expects when it says every link was
 * opened. Failed or empty pages are skipped rather than failing the step.
 *
 * Verified contract (live): POST /extract with `{ urls }` answers
 * `{ results: [{ url, raw_content }], failed_results: [{ url, error }] }`.
 *
 * @param {Array<string | { url?: string }>} urls
 * @param {{ timeoutMs?: number, signal?: AbortSignal, maxCharsPerPage?: number, maxPages?: number }} [options]
 * @returns {Promise<Array<{ url: string, content: string }>>}
 */
export async function extractPages(urls, options = {}) {
  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal,
    maxCharsPerPage = MAX_EXTRACT_CHARS,
    maxPages = 3,
  } = options;

  const apiKey = process.env.TAVILY_API_KEY?.trim();
  if (!apiKey) {
    throw new AppError(
      'Page extraction is not configured: set TAVILY_API_KEY in .env (free key at tavily.com) so research steps can read the target’s own pages.',
      503,
    );
  }

  const unique = [
    ...new Set(
      (urls ?? [])
        .map((entry) => (typeof entry === 'string' ? entry : entry?.url))
        .map((url) => String(url ?? '').trim())
        .filter(Boolean),
    ),
  ].slice(0, maxPages);

  if (!unique.length) return [];

  let response;
  try {
    response = await fetch(EXTRACT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ urls: unique }),
      signal: signal ?? AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new AppError(`The page extractor could not be reached: ${getErrorMessage(error)}`, 502);
  }

  if (!response.ok) {
    let detail = '';
    try {
      detail = JSON.stringify(await response.json()).slice(0, 200);
    } catch {
      /* a body that is not JSON says nothing worth keeping */
    }
    if (response.status === 401 || response.status === 403) {
      throw new AppError('Tavily rejected the API key while extracting pages. Check TAVILY_API_KEY in .env.', 401);
    }
    if (response.status === 429) {
      const retryAfter = Number(response.headers.get('retry-after'));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? ` Retry in about ${Math.ceil(retryAfter / 60)} min.` : '';
      throw new AppError(`Tavily rate-limited page extraction.${wait}`, 429);
    }
    throw new AppError(`Tavily page extraction failed with HTTP ${response.status}. ${detail}`.trim(), 502);
  }

  /** @type {any} */
  let data;
  try {
    data = await response.json();
  } catch {
    throw new AppError('Tavily returned something that is not JSON while extracting pages.', 502);
  }

  return (Array.isArray(data?.results) ? data.results : [])
    .filter((entry) => typeof entry?.url === 'string' && entry.url)
    .map((entry) => ({
      url: entry.url,
      content: String(entry.raw_content ?? entry.content ?? '').trim().slice(0, maxCharsPerPage),
    }))
    // A page that returned only a cookie banner or a redirect shell is not
    // evidence; leaving it out is better than asking the model to interpret it.
    .filter((entry) => entry.content.length >= 100);
}

/**
 * Renders extracted pages as a prompt appendix, next to the search results so
 * the model can tell which URLs are first-hand and which are second-hand.
 *
 * @param {Array<{ url: string, content: string }>} pages
 * @returns {string}
 */
export function renderPageEvidence(pages) {
  return [
    '',
    '---',
    "Pages fetched live by Flow from the target's own links just before this request:",
    ...pages.map((page, index) => `[${index + 1}] ${page.url}\n${page.content}`),
    '',
    'Treat these pages as the primary evidence for whether the target exists, what they work on, and what they require.',
    'If a page is missing, blocked, or describes a different person or programme, say so in gaps instead of guessing.',
  ].join('\n');
}
