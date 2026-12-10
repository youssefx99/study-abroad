/**
 * Google Apps Script bridge.
 *
 * A managed Google account (university, employer) usually cannot create an app
 * password, and Workspace no longer accepts the account password over SMTP. A
 * small Apps Script deployed inside the applicant's own account runs with their
 * Gmail authority instead: the message still leaves from their address, lands
 * in their Sent folder, and replies come back to them. No Cloud project, OAuth
 * client, or administrator is involved.
 *
 * The deployment URL is a capability. It is stored beside the app password in
 * `secrets.json`, never returned to the browser, and paired with a shared
 * secret so a leaked URL alone cannot send mail.
 */

const MAX_RESPONSE_CHARS = 100_000;

/** The shape Apps Script serves: https://script.google.com/macros/s/<id>/exec */
const DEPLOYMENT_URL = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;

/**
 * A deployment URL is long and easy to truncate. Rejecting the obvious
 * mistakes at save time is friendlier than a 404 at send time.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isBridgeUrl(value) {
  return DEPLOYMENT_URL.test(String(value ?? '').trim());
}

/**
 * Posts one JSON command to the deployed script and returns its JSON reply.
 *
 * The body is sent as `text/plain` so Apps Script does not answer a CORS
 * preflight, and redirects are followed because every deployment redirects to
 * script.googleusercontent.com before returning the result.
 * @param {string} url
 * @param {Record<string, unknown>} payload
 * @returns {Promise<Record<string, unknown>>}
 */
async function callBridge(url, payload) {
  if (!isBridgeUrl(url)) {
    throw new Error(
      'That does not look like an Apps Script web app URL. It should start with https://script.google.com/macros/s/ and end with /exec — copy it from the deployment, not from the editor.',
    );
  }

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow',
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    const name = String(/** @type {any} */ (error)?.name ?? '');
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new Error('The Google script did not answer in time. Check your connection and try again.');
    }
    throw new Error('Could not reach the Google script. Check the deployment URL and your internet connection.');
  }

  // A deployment that is not open to anyone redirects to a Google sign-in.
  if (/accounts\.google\.com/.test(String(response.url ?? ''))) {
    throw new Error(
      'Google asked for a sign-in, so the script is not public. Deploy it again with "Who has access: Anyone".',
    );
  }

  const text = (await response.text()).slice(0, MAX_RESPONSE_CHARS);

  if (response.status === 401 || response.status === 403) {
    throw new Error(
      'Google refused the request. Open the script, deploy it as a web app with "Execute as: Me" and "Who has access: Anyone", then try again.',
    );
  }

  let reply;
  try {
    reply = JSON.parse(text);
  } catch {
    throw new Error(
      /<(!doctype|html)/i.test(text)
        ? 'The deployment returned a web page instead of a reply. Open the script, deploy it as a web app, and copy the /exec URL from the deployment.'
        : 'The script returned something Flow could not read. Make sure the code was pasted in full and redeployed.',
    );
  }

  if (!reply || reply.ok !== true) {
    const detail = typeof reply?.error === 'string' ? reply.error : 'The script refused the request.';
    if (/secret/i.test(detail)) {
      throw new Error(
        'The shared secret does not match the one in the script. Copy the secret again, paste it into the script, and redeploy.',
      );
    }
    throw new Error(detail);
  }

  return reply;
}

/**
 * Asks the script which account it runs as. This is the settings-page test:
 * a wrong URL, secret, or deployment setting should be found here rather than
 * on the first target of a run.
 * @param {{ url: string, secret: string }} connection
 * @returns {Promise<{ email: string, quota: number, attachments: boolean }>}
 */
export async function verifyBridge({ url, secret }) {
  const reply = await callBridge(url, { action: 'ping', secret });
  const email = String(reply.email ?? '').trim();

  if (!email) {
    throw new Error(
      'The script answered but did not report an address. Paste the current script code again and redeploy it.',
    );
  }

  return {
    email,
    quota: Number(reply.quota ?? 0),
    // The first release of the script had no attachment branch. The settings
    // test warns about it here rather than letting the first real send fail.
    attachments: reply.attachments === true || Number(reply.version ?? 0) >= 2,
  };
}

/**
 * Sends one plain-text message through the script's Gmail account.
 * @param {{
 *   url: string,
 *   secret: string,
 *   fromName?: string,
 *   to: string,
 *   subject: string,
 *   body: string,
 *   html?: string,
 *   attachment?: { fileName: string, mimeType: string, dataBase64: string },
 * }} input
 * @returns {Promise<{ messageId: string, accepted: string[] }>}
 */
export async function sendViaBridge({ url, secret, fromName, to, subject, body, html, attachment }) {
  // Gmail caps a subject at 250 characters, and a newline would start a new
  // header. Flattening both is the script's job too, but doing it here keeps
  // the failure out of the script's less detailed error path.
  const safeSubject = String(subject ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 250);
  const safeName = String(fromName ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim();

  /** @type {Record<string, unknown>} */
  const payload = {
    action: 'send',
    secret,
    to,
    subject: safeSubject || '(no subject)',
    body,
    name: safeName,
  };

  if (html) {
    payload.html = html;
  }

  if (attachment) {
    // A distinct action rather than an extra field: the first release of the
    // script answers "Unknown action", so an outdated deployment fails loudly
    // instead of quietly dropping the CV.
    payload.action = 'send-with-attachment';
    payload.attachment = {
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      data: attachment.dataBase64,
    };
  }

  let reply;
  try {
    reply = await callBridge(url, payload);
  } catch (error) {
    if (attachment && /unknown action/i.test(error.message)) {
      throw new Error(
        'The deployed Google script is an older version that cannot attach files. In Settings -> Email sending click New next to the shared secret, copy the updated script, redeploy it, and click Connect.',
      );
    }
    throw error;
  }

  return { messageId: String(reply.id ?? ''), accepted: [to] };
}
