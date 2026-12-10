import { z } from 'zod';
import { DEFAULT_MODEL, DEFAULT_SOVEREIGN_MODEL } from '../constants.js';

const trimmed = z.string().trim();

export const settingsSchema = z.object({
  updatedAt: trimmed.default(''),

  /**
   * Which provider every model call uses. One choice for the whole app: a run,
  * a CV import, and the key test must not disagree about where the prompt goes.
   */
  provider: z.enum(['openai', 'sovereign']).default('openai'),
  openaiModel: trimmed.min(1).max(120).default(DEFAULT_MODEL),
  sovereignModel: trimmed.min(1).max(120).default(DEFAULT_SOVEREIGN_MODEL),

  // Kept for workspaces written before the model became a single provider-wide
  // choice. Nothing reads them any more; removing them would reject old records.
  researchModel: trimmed.max(120).default('gpt-5-mini'),
  analysisModel: trimmed.max(120).default('gpt-5-mini'),
  outreachModel: trimmed.max(120).default('gpt-5.1'),

  defaultLanguage: trimmed.max(20).default('en'),
  defaultTone: trimmed.max(40).default('professional'),
  defaultWordCount: z.number().int().min(80).max(1200).default(260),
  defaultConcurrency: z.number().int().min(1).max(8).default(2),

  /** Force demo mode even when a key is configured. */
  demoMode: z.boolean().default(false),
  /** Models the picker offers, on top of the built-in suggestions. */
  customModels: z.array(trimmed.max(120)).default([]),

  /**
   * Where direct mail is sent from. Only the address and display name live in
   * settings; credentials never leave `secrets.json`.
   */
  emailAddress: trimmed.max(320).default(''),
  emailFromName: trimmed.max(120).default(''),

  /**
   * How a message leaves the app.
   *
   * `app-password` talks to smtp.gmail.com with a 16-character app password,
   * which Google only issues to accounts it does not manage. `apps-script`
   * posts to a small script the applicant deploys inside their own Google
   * account, which works for a university or work account whose admin has
   * blocked app passwords.
   */
  emailMethod: z.enum(['app-password', 'apps-script']).default('app-password'),
});

export const settingsPatchSchema = settingsSchema.omit({ updatedAt: true }).partial();

/**
 * The connection panel writes one method at a time; fields belonging to the
 * other method are simply ignored rather than required.
 */
export const emailSettingsInputSchema = z.object({
  method: z.enum(['app-password', 'apps-script']).default('app-password'),
  emailAddress: z.string().trim().email('Enter a valid email address').max(320).optional(),
  emailFromName: z.string().trim().max(120).default(''),
  appPassword: z.string().trim().max(200).optional(),
  appsScriptUrl: z.string().trim().max(600).optional(),
  appsScriptSecret: z.string().trim().max(200).optional(),
});

/**
 * One file travelling with a message, base64-encoded.
 *
 * The ceiling is deliberately below the services' 8 MB JSON limit: 5 MB is
 * far more than a CV needs and leaves room for the message itself.
 */
export const emailAttachmentSchema = z.object({
  fileName: z.string().trim().min(1, 'Give the attachment a name').max(200),
  mimeType: z.string().trim().max(120).default('application/pdf'),
  dataBase64: z.string().min(1, 'The attachment is empty').max(7_000_000),
});

/** A message reviewed in the send dialog, with any edits the applicant made. */
export const emailSendInputSchema = z.object({
  to: z.string().trim().email('Enter a valid recipient address').max(320),
  subject: z.string().trim().max(500).default(''),
  body: z.string().trim().min(1, 'The message is empty').max(100_000),
  attachment: emailAttachmentSchema.optional(),
});

/**
 * Google shows an app password in four groups of four. Removing the spaces
 * means a pasted password works whether or not the spaces come with it.
 * @param {unknown} value
 * @returns {string}
 */
export function normaliseAppPassword(value) {
  return String(value ?? '').replace(/\s+/g, '');
}

/**
 * Gmail app passwords are exactly sixteen letters or digits. Checking here
 * turns "Invalid login" at send time into a useful message at save time.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isGmailAppPassword(value) {
  return /^[a-z0-9]{16}$/i.test(normaliseAppPassword(value));
}

export const apiKeyInputSchema = z.object({
  apiKey: trimmed.min(20, 'That does not look like a complete API key').max(400),
  provider: z.enum(['openai', 'sovereign']).default('openai'),
});

/**
 * Renders a key as a hint that proves which key is stored without exposing it.
 * The full value is never returned by any endpoint.
 * @param {string} key
 * @returns {string}
 */
export function maskApiKey(key) {
  const value = String(key ?? '');
  if (value.length < 12) return '••••';
  return `${value.slice(0, 5)}••••${value.slice(-4)}`;
}
