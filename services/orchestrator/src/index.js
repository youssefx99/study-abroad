import 'dotenv/config';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createService, finaliseService, listen, route, httpJson } from '@flow/service-kit';
import { JsonRepository, JsonDocument, DATA_DIR } from '@flow/store';
import {
  ok,
  createId,
  AppError,
  NotFoundError,
  serviceUrl,
  getErrorMessage,
  runSchema,
  runInputSchema,
  runPatchSchema,
  runOptionsSchema,
  summariseRun,
  settingsSchema,
  settingsPatchSchema,
  apiKeyInputSchema,
  maskApiKey,
  profileSchema,
  targetSchema,
  emailSettingsInputSchema,
  emailSendInputSchema,
  isGmailAppPassword,
  normaliseAppPassword,
} from '@flow/shared';
import { assertGeminiDataPolicy } from '@flow/llm';
import { resolveEngineSelection, invalidateApiKeyCache } from '@flow/llm/secrets';
import { sendGmail, verifyGmail, plainTextToHtml } from './email.js';
import { isBridgeUrl, sendViaBridge, verifyBridge } from './mail-bridge.js';
import { executeRun } from './runner.js';

/**
 * Orchestrator. Owns runs, settings, and the API key.
 *
 * It is the only service that writes `data/secrets.json`; the stage services
 * read it locally so the key never travels between processes.
 */

const { app, logger } = createService({ name: 'orchestrator' });

const runs = new JsonRepository('runs');
const settingsStore = new JsonDocument('settings', settingsSchema.parse({}));
const SECRETS_FILE = path.join(DATA_DIR, 'secrets.json');

/** Live progress fan-out. Runs are in-process, so an emitter is enough. */
const bus = new EventEmitter();
bus.setMaxListeners(0);

/** @type {Map<string, AbortController>} */
const active = new Map();

const now = () => new Date().toISOString();
/** @param {unknown} record */
const hydrate = (record) => runSchema.parse(record);

/**
 * Persisting on every step keeps a refreshed browser in sync with a run in
 * flight, and means a crash loses at most one step rather than the whole run.
 * @param {string} runId
 * @param {(run: any) => any} updater
 */
async function patchRun(runId, updater) {
  const updated = await runs.update(runId, (current) => runSchema.parse(updater(hydrate(current))));
  if (!updated) throw new NotFoundError('Run', runId);
  return updated;
}

/**
 * @param {string} runId
 * @param {{ type: string, message: string, level?: string, targetId?: string | null, stepKey?: string | null }} event
 */
async function emit(runId, event) {
  const record = {
    at: now(),
    level: event.level ?? 'info',
    type: event.type,
    message: event.message,
    targetId: event.targetId ?? null,
    stepKey: event.stepKey ?? null,
  };

  // Keep the tail bounded: a 200-target run would otherwise grow the store
  // without limit, and the console only ever shows the recent history.
  await patchRun(runId, (run) => ({ ...run, events: [...run.events, record].slice(-400) }));
  bus.emit(runId, { kind: 'event', event: record });
}

/**
 * @param {string} runId
 * @param {string} targetId
 * @param {(item: any) => any} updater
 */
async function patchItem(runId, targetId, updater) {
  const updated = await patchRun(runId, (run) => ({
    ...run,
    items: run.items.map((item) => (item.targetId === targetId ? updater(item) : item)),
  }));

  const item = updated.items.find((i) => i.targetId === targetId);
  bus.emit(runId, { kind: 'item', item, summary: summariseRun(updated) });
  return updated;
}

// --------------------------------------------------------------------------
// Settings and the API key
// --------------------------------------------------------------------------

const KEY_FIELDS = { openai: 'openaiApiKey', sovereign: 'sovereignApiKey' };
const ENV_KEYS = { openai: 'OPENAI_API_KEY', sovereign: 'SOVEREIGN_API_KEY' };
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

/** @returns {Promise<Record<string, string>>} */
async function readStoredSecrets() {
  if (!existsSync(SECRETS_FILE)) return {};
  try {
    const parsed = JSON.parse(await readFile(SECRETS_FILE, 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * The key is never returned by any endpoint — only whether one exists, where it
 * came from, and a masked hint so the user can tell which key is stored.
 * @param {'openai' | 'sovereign'} provider
 */
async function describeKey(provider) {
  const fromEnv = process.env[ENV_KEYS[provider]]?.trim() ?? '';
  const stored = String((await readStoredSecrets())[KEY_FIELDS[provider]] ?? '').trim();
  const effective = fromEnv || stored;

  return {
    present: Boolean(effective),
    source: fromEnv ? 'environment' : stored ? 'settings' : 'none',
    hint: effective ? maskApiKey(effective) : '',
    // An env key cannot be changed from the UI; saying so avoids a confusing
    // "saved" message that changes nothing.
    editable: !fromEnv,
  };
}

/** @returns {Promise<Record<'openai' | 'sovereign', Awaited<ReturnType<typeof describeKey>>>>} */
async function describeKeys() {
  return {
    openai: await describeKey('openai'),
    sovereign: await describeKey('sovereign'),
  };
}

// --------------------------------------------------------------------------
// Email sending
// --------------------------------------------------------------------------

/**
 * Files a message may carry. A CV is the one attachment this app sends, so the
 * list stays short; anything else is refused before it reaches a mailbox.
 */
const ATTACHMENT_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

/**
 * Validates a base64 attachment once, so both delivery paths and the run
 * record agree on its name and size.
 * @param {unknown} input
 */
function normaliseAttachment(input) {
  if (!input) return null;

  const attachment = /** @type {Record<string, unknown>} */ (input);
  const mimeType = String(attachment.mimeType ?? '').trim().toLowerCase() || 'application/pdf';

  if (!ATTACHMENT_TYPES.has(mimeType)) {
    throw new AppError('Attach a PDF or Word (.docx) file. Other formats cannot be sent this way.', 422);
  }

  const dataBase64 = String(attachment.dataBase64 ?? '').replace(/\s+/g, '');
  if (!dataBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) {
    throw new AppError('The attachment could not be read. Choose the file again.', 422);
  }

  const content = Buffer.from(dataBase64, 'base64');
  if (!content.length) throw new AppError('The attachment is empty.', 422);

  if (content.length > MAX_ATTACHMENT_BYTES) {
    throw new AppError('That file is larger than 5 MB. Compress the CV or attach a smaller copy.', 422);
  }

  if (mimeType === 'application/pdf' && content.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new AppError('That file does not look like a PDF. Choose the file again.', 422);
  }

  const fileName =
    String(attachment.fileName ?? '')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160) || 'attachment.pdf';

  return { fileName, mimeType, size: content.length, dataBase64, content };
}

/** Shows the tail of a deployment URL instead of the whole capability. */
function maskBridgeUrl(url) {
  const match = /^https:\/\/script\.google\.com\/macros\/s\/([\w-]+)\/exec$/.exec(String(url ?? ''));
  return match ? `…${match[1].slice(-8)}/exec` : 'set';
}

/**
 * The connected mailbox. Only the address is returned; the credentials are
 * secrets, so the browser learns whether they exist and where they came from.
 * @param {Awaited<ReturnType<typeof settingsStore.read>>} settings
 */
async function describeEmail(settings) {
  const stored = await readStoredSecrets();
  const envAddress = (process.env.GMAIL_USER ?? '').trim();
  const envPassword = normaliseAppPassword(process.env.GMAIL_APP_PASSWORD ?? '');
  const storedPassword = normaliseAppPassword(stored.gmailAppPassword ?? '');
  const bridgeUrl = String(stored.appsScriptUrl ?? '').trim();
  const bridgeSecret = String(stored.appsScriptSecret ?? '').trim();

  // A password supplied by the environment means the deployment sends over
  // SMTP; the bridge is a per-user choice and cannot override that.
  const method = envPassword ? 'app-password' : settings.emailMethod;

  const address = envAddress || settings.emailAddress;
  const password = envPassword || storedPassword;

  return {
    supported: true,
    provider: 'gmail',
    method,
    address,
    fromName: settings.emailFromName,
    addressEditable: !envAddress && method !== 'apps-script',
    appPassword: {
      present: Boolean(password),
      source: envPassword ? 'environment' : storedPassword ? 'settings' : 'none',
      hint: password ? '•••• •••• •••• ••••' : '',
      editable: !envPassword,
    },
    bridge: {
      present: Boolean(bridgeUrl),
      urlHint: bridgeUrl ? maskBridgeUrl(bridgeUrl) : '',
      secretPresent: Boolean(bridgeSecret),
      editable: true,
    },
    // The bridge learns the address from the script during a test, so a saved
    // but untested bridge is not ready yet.
    ready:
      method === 'apps-script'
        ? Boolean(bridgeUrl && bridgeSecret && address)
        : Boolean(address && password),
  };
}

/**
 * One settings payload for both the settings screen and the dashboard, so the
 * active provider, its key, and demo mode can never disagree.
 * @param {Awaited<ReturnType<typeof settingsStore.read>>} settings
 */
async function settingsPayload(settings) {
  const providers = await describeKeys();
  const selection = await resolveEngineSelection();

  return {
    ...settings,
    // `apiKey` stays the key for the provider in use, which is what every
    // existing screen already reads. `providers` carries both for the switcher.
    apiKey: providers[settings.provider],
    providers,
    email: await describeEmail(settings),
    demoModeActive: settings.demoMode || !selection.hasCredential,
    engine: { provider: selection.provider, model: selection.model },
    dataDir: DATA_DIR,
  };
}

/**
 * Workspaces written before the provider switch existed have no `provider`
 * field. Seed it from FLOW_LLM_ENGINE once, so a deployment already running on
 * SovereignEG keeps doing so after the upgrade instead of silently switching to
 * OpenAI (which has no key).
 */
const settingsMigration = (async () => {
  try {
    if (!existsSync(SETTINGS_FILE)) return;
    const raw = JSON.parse(await readFile(SETTINGS_FILE, 'utf-8'));
    if (raw?.provider === 'openai' || raw?.provider === 'sovereign') return;

    const envEngine = process.env.FLOW_LLM_ENGINE?.trim().toLowerCase();
    const provider = envEngine === 'sovereign' ? 'sovereign' : 'openai';
    await settingsStore.update((current) => settingsSchema.parse({ ...current, provider }));
    logger.info(`settings: provider seeded as ${provider}`);
  } catch (error) {
    logger.warn(`settings: could not seed the provider (${getErrorMessage(error)}); continuing with defaults.`);
  }
})();

const PROVIDER_LABELS = { openai: 'OpenAI', sovereign: 'SovereignEG', gemini: 'Gemini', opencode: 'OpenCode' };

app.get(
  '/settings',
  route(async (_req, res) => {
    await settingsMigration;
    const settings = await settingsStore.read();
    res.json(ok(await settingsPayload(settings)));
  }),
);

app.patch(
  '/settings',
  route(async (req, res) => {
    await settingsMigration;
    const patch = settingsPatchSchema.parse(req.body ?? {});
    const updated = await settingsStore.update((current) =>
      settingsSchema.parse({ ...current, ...patch, updatedAt: now() }),
    );

    res.json(ok(await settingsPayload(updated)));
  }),
);

app.put(
  '/settings/api-key',
  route(async (req, res) => {
    const { apiKey, provider } = apiKeyInputSchema.parse(req.body ?? {});

    if (process.env[ENV_KEYS[provider]]?.trim()) {
      throw new AppError(
        `The ${PROVIDER_LABELS[provider]} key is set by the environment, so it cannot be changed here. Edit your .env file instead.`,
        409,
      );
    }

    const existing = await readStoredSecrets();
    await mkdir(DATA_DIR, { recursive: true });
    // Owner-only: on a shared machine the default umask would leave a plaintext
    // key readable by every other local account. The other provider's key is
    // kept, so switching back and forth does not lose it.
    await writeFile(
      SECRETS_FILE,
      JSON.stringify({ ...existing, [KEY_FIELDS[provider]]: apiKey, updatedAt: now() }, null, 2),
      { encoding: 'utf-8', mode: 0o600 },
    );

    invalidateApiKeyCache();
    logger.info(`${PROVIDER_LABELS[provider]} API key updated`);
    res.json(ok(await describeKeys()));
  }),
);

app.delete(
  '/settings/api-key',
  route(async (req, res) => {
    const provider = String(req.query.provider ?? req.body?.provider ?? 'openai') === 'sovereign' ? 'sovereign' : 'openai';

    if (process.env[ENV_KEYS[provider]]?.trim()) {
      throw new AppError(
        `The ${PROVIDER_LABELS[provider]} key comes from the environment. Remove it from your .env file to clear it.`,
        409,
      );
    }

    const existing = await readStoredSecrets();
    await writeFile(
      SECRETS_FILE,
      JSON.stringify({ ...existing, [KEY_FIELDS[provider]]: '', updatedAt: now() }, null, 2),
      { encoding: 'utf-8', mode: 0o600 },
    );

    invalidateApiKeyCache();
    logger.info(`${PROVIDER_LABELS[provider]} API key cleared`);
    res.json(ok(await describeKeys()));
  }),
);

/**
 * Verifies the active provider's key with the cheapest possible live call, so
 * the user finds out the key is wrong on the settings page rather than forty
 * targets into a run.
 */
app.post(
  '/settings/api-key/test',
  route(async (_req, res) => {
    await settingsMigration;
    invalidateApiKeyCache();
    const selection = await resolveEngineSelection();
    const label = PROVIDER_LABELS[selection.provider];

    // OpenCode carries its own credential, so it can be tested without a key.
    if (selection.provider !== 'opencode' && !selection.apiKey) {
      res.json(
        ok({
          ok: false,
          message: `No ${label} API key is configured for "${selection.model}". Add one above, or Flow stays in demo mode.`,
          provider: selection.provider,
          model: selection.model,
        }),
      );
      return;
    }

    try {
      const { runPrompt } = await import('@flow/llm');
      const result = await runPrompt({
        userPrompt: 'Reply with the single word: ready',
        config: { model: selection.model, temperature: null, reasoningEffort: null, maxOutputTokens: 16, webSearch: false },
        outputSchema: null,
        apiKey: selection.apiKey,
        provider: selection.provider,
        model: selection.model,
        baseUrl: selection.baseUrl,
        demoMode: false,
        logger,
      });

      res.json(
        ok({
          ok: true,
          message: `${label} works. "${selection.model}" answered in ${result.usage.totalTokens} tokens.`,
          provider: selection.provider,
          model: selection.model,
        }),
      );
    } catch (error) {
      res.json(ok({ ok: false, message: getErrorMessage(error), provider: selection.provider, model: selection.model }));
    }
  }),
);

// --------------------------------------------------------------------------
// Email sending
// --------------------------------------------------------------------------

app.get(
  '/settings/email',
  route(async (_req, res) => {
    await settingsMigration;
    const settings = await settingsStore.read();
    res.json(ok(await describeEmail(settings)));
  }),
);

/**
 * Saves the connected mailbox. The address and display name are ordinary
 * settings; credentials go to `secrets.json` and are never returned.
 *
 * Switching methods keeps the other method's credential, so going back and
 * forth does not force a new app password or a new script deployment.
 */
app.put(
  '/settings/email',
  route(async (req, res) => {
    const input = emailSettingsInputSchema.parse(req.body ?? {});
    const method = input.method;
    const envAddress = (process.env.GMAIL_USER ?? '').trim();
    const envPassword = normaliseAppPassword(process.env.GMAIL_APP_PASSWORD ?? '');

    if (envPassword && method === 'apps-script') {
      throw new AppError(
        'GMAIL_APP_PASSWORD is set in your environment, so Flow sends through Gmail SMTP. Remove it from .env to use the script bridge.',
        409,
      );
    }

    const current = await settingsStore.read();
    const stored = await readStoredSecrets();
    const secrets = { ...stored };
    /** @type {Record<string, unknown>} */
    const patch = {
      emailMethod: method,
      emailFromName: input.emailFromName ?? '',
      updatedAt: now(),
    };

    if (method === 'app-password') {
      const address = String(input.emailAddress ?? '').trim();
      if (!address) {
        throw new AppError('Add the Gmail address that should send the message.', 422);
      }
      if (envAddress && address !== envAddress) {
        throw new AppError(
          'The sending address comes from GMAIL_USER in your environment, so it cannot be changed here. Edit your .env file instead.',
          409,
        );
      }

      const password = normaliseAppPassword(input.appPassword ?? '');
      if (password) {
        if (envPassword) {
          throw new AppError(
            'The Gmail app password comes from GMAIL_APP_PASSWORD in your environment, so it cannot be changed here. Edit your .env file instead.',
            409,
          );
        }
        if (!isGmailAppPassword(password)) {
          throw new AppError(
            'Gmail app passwords are exactly 16 letters or digits. Google shows them in four groups; the spaces are optional. Create one at myaccount.google.com/apppasswords.',
            422,
          );
        }
        secrets.gmailAppPassword = password;
      } else if (!stored.gmailAppPassword && !envPassword) {
        throw new AppError('Add the 16-character app password for this address.', 422);
      }

      patch.emailAddress = envAddress || address;
    } else {
      const url = String(input.appsScriptUrl ?? '').trim();
      const secret = String(input.appsScriptSecret ?? '').trim();

      if (!url && !stored.appsScriptUrl) {
        throw new AppError('Paste the web app URL from your Apps Script deployment. It ends with /exec.', 422);
      }
      if (url && !isBridgeUrl(url)) {
        throw new AppError(
          'That does not look like an Apps Script deployment URL. Copy it from Deploy -> Manage deployments; it starts with https://script.google.com/macros/s/ and ends with /exec.',
          422,
        );
      }
      if (secret && secret.length < 16) {
        throw new AppError('Use a shared secret of at least 16 characters so the URL alone cannot send mail.', 422);
      }
      if (!secret && !stored.appsScriptSecret) {
        throw new AppError('Add the shared secret you put at the top of the script.', 422);
      }

      if (url) secrets.appsScriptUrl = url;
      if (secret) secrets.appsScriptSecret = secret;

      // A saved address only means something once the script has confirmed it.
      // A new URL or a switch to this method invalidates the old one.
      const urlChanged = Boolean(url) && url !== String(stored.appsScriptUrl ?? '').trim();
      const methodChanged = current.emailMethod !== method;
      patch.emailAddress =
        envAddress || (urlChanged || methodChanged ? '' : current.emailAddress);
    }

    const updated = await settingsStore.update((existing) =>
      settingsSchema.parse({ ...existing, ...patch }),
    );

    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(
      SECRETS_FILE,
      JSON.stringify({ ...secrets, updatedAt: now() }, null, 2),
      { encoding: 'utf-8', mode: 0o600 },
    );

    logger.info(`email connection saved (${method})`);
    res.json(ok(await describeEmail(updated)));
  }),
);

app.delete(
  '/settings/email',
  route(async (_req, res) => {
    if (normaliseAppPassword(process.env.GMAIL_APP_PASSWORD ?? '')) {
      throw new AppError(
        'The Gmail app password comes from GMAIL_APP_PASSWORD in your environment. Remove it from your .env file to disconnect.',
        409,
      );
    }

    const existing = await readStoredSecrets();
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(
      SECRETS_FILE,
      JSON.stringify(
        {
          ...existing,
          gmailAppPassword: '',
          appsScriptUrl: '',
          appsScriptSecret: '',
          updatedAt: now(),
        },
        null,
        2,
      ),
      { encoding: 'utf-8', mode: 0o600 },
    );

    const updated = await settingsStore.update((current) =>
      settingsSchema.parse({ ...current, emailAddress: '', emailFromName: '', updatedAt: now() }),
    );

    logger.info('email connection removed');
    res.json(ok(await describeEmail(updated)));
  }),
);

/** Signs in, or asks the script which account it runs as, without sending. */
app.post(
  '/settings/email/test',
  route(async (_req, res) => {
    await settingsMigration;
    const settings = await settingsStore.read();
    const email = await describeEmail(settings);

    if (email.method === 'apps-script') {
      const stored = await readStoredSecrets();
      try {
        const result = await verifyBridge({
          url: String(stored.appsScriptUrl ?? ''),
          secret: String(stored.appsScriptSecret ?? ''),
        });

        // The test is where the bridge reveals its address, so save it. Send
        // stays disabled until this has succeeded once.
        const updated = await settingsStore.update((current) =>
          settingsSchema.parse({ ...current, emailAddress: result.email, updatedAt: now() }),
        );
        const quota =
          result.quota > 0 ? ` Google allows ${result.quota} more recipients from this account today.` : '';
        const attachmentNote = result.attachments
          ? ''
          : ' This script is an older version and cannot attach files: click New next to the shared secret, copy the updated script, and redeploy it.';

        res.json(
          ok({
            ok: true,
            message: `The script answered as ${result.email}.${quota}${attachmentNote}`,
            ...(await describeEmail(updated)),
          }),
        );
      } catch (error) {
        res.json(ok({ ok: false, message: getErrorMessage(error), ...email }));
      }
      return;
    }

    if (!email.ready) {
      res.json(
        ok({
          ok: false,
          message: 'Add your Gmail address and a 16-character app password first.',
          ...email,
        }),
      );
      return;
    }

    try {
      await verifyGmail({ user: email.address, appPassword: await currentAppPassword() });
      res.json(ok({ ok: true, message: `Gmail accepted the sign-in for ${email.address}.`, ...email }));
    } catch (error) {
      res.json(ok({ ok: false, message: getErrorMessage(error), ...email }));
    }
  }),
);

/** The effective app password, preferring the environment over the stored one. */
async function currentAppPassword() {
  const envPassword = normaliseAppPassword(process.env.GMAIL_APP_PASSWORD ?? '');
  if (envPassword) return envPassword;
  const stored = await readStoredSecrets();
  return normaliseAppPassword(stored.gmailAppPassword ?? '');
}

// --------------------------------------------------------------------------
// Runs
// --------------------------------------------------------------------------

app.get(
  '/runs',
  route(async (req, res) => {
    const rows = (await runs.readAll()).map(hydrate);
    const profileId = String(req.query.profileId ?? '').trim();
    const limit = Math.min(Number(req.query.limit ?? 50) || 50, 200);

    const filtered = profileId ? rows.filter((r) => r.profileId === profileId) : rows;
    const sorted = [...filtered].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);

    res.json(
      ok(
        sorted.map((run) => ({
          id: run.id,
          label: run.label,
          status: run.status,
          createdAt: run.createdAt,
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
          profileId: run.profileId,
          profileName: run.profileName,
          pipelineName: run.pipelineName,
          options: run.options,
          summary: summariseRun(run),
        })),
        { total: filtered.length },
      ),
    );
  }),
);

app.get(
  '/runs/:id',
  route(async (req, res) => {
    const record = await runs.findById(req.params.id);
    if (!record) throw new NotFoundError('Run', req.params.id);

    const run = hydrate(record);
    res.json(ok({ ...run, summary: summariseRun(run), live: active.has(run.id) }));
  }),
);

/**
 * Creates a run and starts it in the background. The response returns as soon
 * as the record exists so the browser can navigate to the live console instead
 * of holding a request open for the length of the run.
 */
app.post(
  '/runs',
  route(async (req, res) => {
    const input = runInputSchema.parse(req.body ?? {});
    const settings = await settingsStore.read();

    const profileResponse = await httpJson(`${serviceUrl('profiles')}/profiles/${input.profileId}`, {
      serviceName: 'profiles',
    }).catch(() => null);
    if (!profileResponse?.success) throw new NotFoundError('Applicant', input.profileId);
    const profile = profileSchema.parse(profileResponse.data);

    const planResponse = await httpJson(`${serviceUrl('prompts')}/internal/plan/${input.pipelineId}`, {
      serviceName: 'prompts',
    });
    if (!planResponse?.success) throw new AppError(planResponse?.error ?? 'The pipeline could not be prepared.', 422);
    const plan = planResponse.data;

    /** @type {any[]} */
    const targets = [];
    for (const id of input.targetIds) {
      const response = await httpJson(`${serviceUrl('targets')}/targets/${id}`, { serviceName: 'targets' }).catch(() => null);
      if (response?.success) targets.push(targetSchema.parse(response.data));
    }
    if (!targets.length) throw new AppError('None of the selected targets could be loaded.', 422);

    const selection = await resolveEngineSelection();

    const options = runOptionsSchema.parse({
      concurrency: settings.defaultConcurrency,
      language: settings.defaultLanguage,
      tone: settings.defaultTone,
      wordCount: settings.defaultWordCount,
      ...(input.options ?? {}),
      // Demo mode is forced when the selected provider has no credential: a run
      // that silently produced nothing would be far more confusing than one
      // labelled as a demo. OpenCode carries its own, so it is never forced.
      demoMode: Boolean(input.options?.demoMode) || settings.demoMode || !selection.hasCredential,
    });

    // The Gemini free tier may use prompts to improve Google products, so real
    // applicant data must be opted in. Seeded profiles carry the "sample" tag.
    // Demo runs send no data, so they are not blocked.
    if (selection.provider === 'gemini' && !options.demoMode) assertGeminiDataPolicy(profile);

    const createdAt = now();
    const run = runSchema.parse({
      id: createId('run'),
      createdAt,
      label: input.label ?? `${plan.pipeline.name} · ${targets.length} target${targets.length === 1 ? '' : 's'}`,
      profileId: profile.id,
      profileName: profile.fullName,
      pipelineId: input.pipelineId,
      pipelineName: plan.pipeline.name,
      targetIds: targets.map((t) => t.id),
      status: 'queued',
      options,
      items: targets.map((target) => ({
        targetId: target.id,
        targetName: target.name,
        status: 'pending',
        steps: plan.steps.map((step) => ({
          key: step.key,
          title: step.title,
          service: step.service,
          promptKey: step.promptKey,
          promptVersion: step.promptVersion,
          status: 'pending',
        })),
      })),
      events: [],
    });

    await runs.create(run);
    logger.info(`run ${run.id} queued: ${targets.length} targets x ${plan.steps.length} steps`);

    startRun(run, profile, targets, plan).catch((error) => {
      logger.error(`run ${run.id} crashed`, error);
    });

    res.status(201).json(ok({ ...run, summary: summariseRun(run) }));
  }),
);

/**
 * @param {any} run
 * @param {any} profile
 * @param {any[]} targets
 * @param {any} plan
 */
async function startRun(run, profile, targets, plan) {
  const controller = new AbortController();
  active.set(run.id, controller);

  await patchRun(run.id, (current) => ({ ...current, status: 'running', startedAt: now() }));
  bus.emit(run.id, { kind: 'status', status: 'running' });

  try {
    await executeRun({
      run,
      profile,
      targets,
      plan,
      signal: controller.signal,
      logger,
      onEvent: (event) => {
        emit(run.id, event).catch((error) => logger.error('failed to record event', error));
      },
      onItemChange: (targetId, updater) => patchItem(run.id, targetId, updater),
    });
  } catch (error) {
    const message = getErrorMessage(error);
    logger.error(`run ${run.id} failed`, error);
    await patchRun(run.id, (current) => ({ ...current, error: message }));
    await emit(run.id, { type: 'run.failed', level: 'error', message });
  } finally {
    active.delete(run.id);

    const finished = await patchRun(run.id, (current) => {
      const succeeded = current.items.filter((i) => i.status === 'succeeded').length;
      const failed = current.items.filter((i) => i.status === 'failed').length;

      const status = controller.signal.aborted
        ? 'cancelled'
        : failed === 0 && succeeded > 0
          ? 'completed'
          : succeeded > 0
            ? 'partial'
            : 'failed';

      return { ...current, status, finishedAt: now() };
    });

    const summary = summariseRun(finished);
    await emit(run.id, {
      type: 'run.finished',
      level: finished.status === 'completed' ? 'success' : finished.status === 'cancelled' ? 'warning' : 'error',
      message:
        finished.status === 'cancelled'
          ? 'Run cancelled.'
          : `${summary.succeeded} of ${summary.targets} finished` +
            (summary.failed ? `, ${summary.failed} failed` : '') +
            `. ${summary.totalTokens.toLocaleString('en-US')} tokens used.`,
    });

    bus.emit(run.id, { kind: 'status', status: finished.status, summary });
    bus.emit(run.id, { kind: 'done' });

    // Record the run against each target so the targets table shows progress.
    for (const item of finished.items) {
      if (item.status !== 'succeeded') continue;
      httpJson(`${serviceUrl('targets')}/targets/${item.targetId}`, {
        method: 'PATCH',
        serviceName: 'targets',
        retries: 1,
        body: { lastRunId: finished.id, lastRunAt: finished.finishedAt, status: 'ready' },
      }).catch(() => undefined);
    }
  }
}

app.post(
  '/runs/:id/cancel',
  route(async (req, res) => {
    const controller = active.get(req.params.id);
    if (!controller) throw new AppError('That run is not currently going, so there is nothing to cancel.', 409);

    controller.abort();
    await emit(req.params.id, { type: 'run.cancelled', level: 'warning', message: 'Cancelling. Steps already in flight will finish first.' });
    res.json(ok({ id: req.params.id, cancelling: true }));
  }),
);

/**
 * Renames a run.
 *
 * The label is the only editable field on purpose: options and results are the
 * record of what happened, and rewriting them would make the history lie.
 */
app.patch(
  '/runs/:id',
  route(async (req, res) => {
    const { label } = runPatchSchema.parse(req.body ?? {});
    const updated = await patchRun(req.params.id, (run) => ({ ...run, label }));
    res.json(ok({ ...updated, summary: summariseRun(updated), live: active.has(updated.id) }));
  }),
);

app.delete(
  '/runs/:id',
  route(async (req, res) => {
    if (active.has(req.params.id)) throw new AppError('Cancel the run before deleting it.', 409);

    const removed = await runs.delete(req.params.id);
    if (!removed) throw new NotFoundError('Run', req.params.id);
    res.json(ok({ id: req.params.id, deleted: true }));
  }),
);

/**
 * Saves an edited step output.
 *
 * Generated drafts are a starting point, not a verdict. Editing in place keeps
 * the applicant's final wording next to the run that produced it, which is
 * where they will look for it later.
 */
app.patch(
  '/runs/:id/items/:targetId/steps/:stepKey',
  route(async (req, res) => {
    const { output } = req.body ?? {};
    if (output === undefined) throw new AppError('Send the edited output under an "output" key.', 422);

    const updated = await patchRun(req.params.id, (run) => ({
      ...run,
      items: run.items.map((item) =>
        item.targetId === req.params.targetId
          ? {
              ...item,
              steps: item.steps.map((step) =>
                step.key === req.params.stepKey
                  // The sent text no longer matches the stored text, so the
                  // previous delivery record would be misleading.
                  ? { ...step, output, delivery: null }
                  : step,
              ),
            }
          : item,
      ),
    }));

    const item = updated.items.find((i) => i.targetId === req.params.targetId);
    if (!item) throw new NotFoundError('Target in this run', req.params.targetId);

    res.json(ok(item.steps.find((s) => s.key === req.params.stepKey)));
  }),
);

/**
 * Sends a reviewed message through the connected Gmail account.
 *
 * Editing and sending are one action: the body and subject in the request
 * become the stored step output, so the run records exactly what went out.
 */
app.post(
  '/runs/:id/items/:targetId/steps/:stepKey/send',
  route(async (req, res) => {
    const input = emailSendInputSchema.parse(req.body ?? {});
    const record = await runs.findById(req.params.id);
    if (!record) throw new NotFoundError('Run', req.params.id);

    const run = hydrate(record);
    if (active.has(run.id)) {
      throw new AppError('This run is still going. Wait for it to finish before sending.', 409);
    }

    const item = run.items.find((i) => i.targetId === req.params.targetId);
    if (!item) throw new NotFoundError('Target in this run', req.params.targetId);

    const step = item.steps.find((s) => s.key === req.params.stepKey);
    if (!step) throw new NotFoundError('Step in this run', req.params.stepKey);
    if (step.status !== 'succeeded') {
      throw new AppError('That step has not produced a message yet.', 409);
    }

    const settings = await settingsStore.read();
    const email = await describeEmail(settings);
    if (!email.ready) {
      throw new AppError(
        email.method === 'apps-script'
          ? 'Test the Google script under Settings -> Email sending before sending.'
          : 'Connect your Gmail account under Settings -> Email sending before sending.',
        409,
      );
    }

    const attachment = normaliseAttachment(input.attachment);
    const fromName = settings.emailFromName || run.profileName;
    const html = plainTextToHtml(input.body);
    let result;
    try {
      if (email.method === 'apps-script') {
        const stored = await readStoredSecrets();
        result = await sendViaBridge({
          url: String(stored.appsScriptUrl ?? ''),
          secret: String(stored.appsScriptSecret ?? ''),
          fromName,
          to: input.to,
          subject: input.subject,
          body: input.body,
          html,
          attachment: attachment
            ? {
                fileName: attachment.fileName,
                mimeType: attachment.mimeType,
                dataBase64: attachment.dataBase64,
              }
            : undefined,
        });
      } else {
        result = await sendGmail({
          user: email.address,
          appPassword: await currentAppPassword(),
          fromName,
          to: input.to,
          subject: input.subject,
          body: input.body,
          attachments: attachment
            ? [
                {
                  filename: attachment.fileName,
                  content: attachment.content,
                  contentType: attachment.mimeType,
                },
              ]
            : [],
        });
      }
    } catch (error) {
      const message = getErrorMessage(error);
      await emit(run.id, {
        type: 'email.failed',
        level: 'warning',
        message: `Could not send to ${input.to}: ${message}`,
        targetId: item.targetId,
        stepKey: step.key,
      });
      throw new AppError(message, 502);
    }

    const delivery = {
      provider: 'gmail',
      method: email.method,
      from: email.address,
      to: input.to,
      subject: input.subject,
      messageId: result.messageId,
      attachments: attachment ? [{ name: attachment.fileName, size: attachment.size }] : [],
      at: now(),
    };

    const wordCount = String(input.body).trim().split(/\s+/).filter(Boolean).length;

    await patchItem(run.id, item.targetId, (current) => ({
      ...current,
      steps: current.steps.map((s) =>
        s.key === step.key
          ? {
              ...s,
              output: {
                ...(s.output && typeof s.output === 'object' ? s.output : {}),
                subject: input.subject,
                body: input.body,
                word_count: wordCount,
              },
              delivery,
            }
          : s,
      ),
    }));

    await emit(run.id, {
      type: 'email.sent',
      level: 'success',
      message: `Sent "${input.subject || '(no subject)'}" to ${input.to}.`,
      targetId: item.targetId,
      stepKey: step.key,
    });

    res.json(ok(delivery));
  }),
);

/**
 * Live progress over server-sent events.
 *
 * A snapshot goes out first so a browser opened halfway through a run renders
 * the current state immediately instead of an empty console.
 */
app.get(
  '/runs/:id/stream',
  route(async (req, res) => {
    const record = await runs.findById(req.params.id);
    if (!record) throw new NotFoundError('Run', req.params.id);

    const run = hydrate(record);

    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });

    const send = (payload) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    send({ kind: 'snapshot', run: { ...run, summary: summariseRun(run), live: active.has(run.id) } });

    if (!active.has(run.id) && run.status !== 'queued' && run.status !== 'running') {
      send({ kind: 'done' });
      res.end();
      return;
    }

    const listener = (payload) => {
      send(payload);
      if (payload.kind === 'done') {
        cleanup();
        res.end();
      }
    };

    // Proxies and load balancers drop idle connections; a comment line every
    // 20 seconds keeps the stream open through a long research step.
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 20_000);

    const cleanup = () => {
      clearInterval(heartbeat);
      bus.off(run.id, listener);
    };

    bus.on(run.id, listener);
    req.on('close', cleanup);
  }),
);

/** Dashboard aggregate, so the overview screen makes one request. */
app.get(
  '/overview',
  route(async (_req, res) => {
    const allRuns = (await runs.readAll()).map(hydrate);
    const settings = await settingsStore.read();
    const payload = await settingsPayload(settings);

    const totals = allRuns.reduce(
      (acc, run) => {
        const summary = summariseRun(run);
        return {
          runs: acc.runs + 1,
          drafts: acc.drafts + summary.succeeded,
          failed: acc.failed + summary.failed,
          tokens: acc.tokens + summary.totalTokens,
          estimatedCostUsd: acc.estimatedCostUsd + summary.estimatedCostUsd,
        };
      },
      { runs: 0, drafts: 0, failed: 0, tokens: 0, estimatedCostUsd: 0 },
    );

    res.json(
      ok({
        totals: { ...totals, estimatedCostUsd: Number(totals.estimatedCostUsd.toFixed(4)) },
        recentRuns: [...allRuns]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, 6)
          .map((run) => ({
            id: run.id,
            label: run.label,
            status: run.status,
            createdAt: run.createdAt,
            profileName: run.profileName,
            pipelineName: run.pipelineName,
            summary: summariseRun(run),
          })),
        activeRuns: [...active.keys()],
        demoModeActive: payload.demoModeActive,
        apiKey: payload.apiKey,
        providers: payload.providers,
        provider: payload.provider,
        engine: payload.engine,
      }),
    );
  }),
);

finaliseService(app, logger);
listen(app, process.env.ORCHESTRATOR_PORT ?? 4007, logger);
