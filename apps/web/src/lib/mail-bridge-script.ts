/**
 * The Apps Script the applicant deploys once.
 *
 * A managed Google account (university, employer) cannot create an app
 * password, so the sending code runs inside the account instead. The script is
 * deliberately small: one POST handler, a shared secret, and GmailApp. It is
 * shown verbatim in Settings, so nothing hidden runs under the applicant's
 * name, and it is theirs to audit, edit, or delete.
 */

const SECRET_PLACEHOLDER = 'PASTE_YOUR_SHARED_SECRET_HERE';

const TEMPLATE = `/**
 * Flow mail bridge.
 *
 * Deploy this inside the Google account that should send the mail:
 *   1. script.google.com -> New project -> paste this file.
 *   2. Deploy -> New deployment -> Web app.
 *   3. Execute as: Me.  Who has access: Anyone.
 *   4. Copy the /exec URL and paste it into Flow, with the shared secret.
 */

var SHARED_SECRET = '${SECRET_PLACEHOLDER}';
var BRIDGE_VERSION = 2;

function doPost(e) {
  try {
    var body = JSON.parse((e.postData && e.postData.contents) || '{}');

    if (body.secret !== SHARED_SECRET) {
      return reply({ ok: false, error: 'Shared secret did not match.' });
    }

    if (body.action === 'ping') {
      return reply({
        ok: true,
        version: BRIDGE_VERSION,
        attachments: true,
        email: Session.getEffectiveUser().getEmail(),
        quota: MailApp.getRemainingDailyQuota(),
      });
    }

    if (body.action === 'send' || body.action === 'send-with-attachment') {
      if (!body.to || !body.body) {
        return reply({ ok: false, error: 'Missing recipient or message.' });
      }

      var options = { name: String(body.name || '') };
      if (body.html) {
        options.htmlBody = String(body.html);
      }

      if (body.action === 'send-with-attachment') {
        if (!body.attachment || !body.attachment.data) {
          return reply({ ok: false, error: 'Missing attachment.' });
        }
        options.attachments = [
          Utilities.newBlob(
            Utilities.base64Decode(String(body.attachment.data)),
            String(body.attachment.mimeType || 'application/octet-stream'),
            String(body.attachment.fileName || 'attachment')
          ),
        ];
      }

      GmailApp.sendEmail(
        String(body.to),
        String(body.subject || '(no subject)').slice(0, 250),
        String(body.body),
        options
      );
      return reply({ ok: true, version: BRIDGE_VERSION });
    }

    return reply({ ok: false, error: 'Unknown action.' });
  } catch (error) {
    return reply({ ok: false, error: String(error) });
  }
}

function doGet() {
  return reply({ ok: true, service: 'Flow mail bridge' });
}

function reply(value) {
  return ContentService
    .createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
`;

/**
 * The script with the generated secret filled in. Only word characters and
 * dashes survive, so the secret can never terminate the string literal.
 * @param {string} secret
 * @returns {string}
 */
export function mailBridgeScript(secret: string): string {
  return TEMPLATE.replace(SECRET_PLACEHOLDER, secret.replace(/[^\w-]/g, ''));
}

/**
 * A shared secret the applicant pastes into both sides. 48 hex characters is
 * far beyond guessing and short enough to copy by hand if needed.
 * @returns {string}
 */
export function generateBridgeSecret(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
