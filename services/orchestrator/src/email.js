import nodemailer from 'nodemailer';

/**
 * Gmail SMTP.
 *
 * The applicant connects their own mailbox with a Google app password, so Flow
 * never holds an OAuth client secret and never sees the account's normal
 * password. Sending from the authenticated account is the point: the recipient
 * gets a message from a real address they can reply to.
 *
 * Nodemailer in this version predates the messageId guarantee, so callers get a
 * small, explicit result rather than the library object.
 */

const SMTP = {
  host: 'smtp.gmail.com',
  port: 465,
  secure: true,
};

/**
 * @param {{ user: string, appPassword: string }} credentials
 * @returns {import('nodemailer').Transporter}
 */
function createTransport({ user, appPassword }) {
  return nodemailer.createTransport({
    ...SMTP,
    auth: { user, pass: appPassword },
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Plain text is the source of truth; this gives mail clients an HTML version
 * that preserves line breaks and lets them pick direction (RTL/LTR) correctly.
 */
export function plainTextToHtml(body) {
  return `<div dir="auto" style="white-space:pre-wrap;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;text-align:start;">${escapeHtml(body)}</div>`;
}

/**
 * Turns a nodemailer/SMTP failure into advice the applicant can act on.
 * Gmail's raw errors ("Invalid login: 535-5.7.8 ...") are accurate and useless
 * to someone who just wants to know which box to fix.
 * @param {unknown} error
 * @returns {string}
 */
export function describeSmtpError(error) {
  const code = String(/** @type {any} */ (error)?.code ?? '');
  const response = String(/** @type {any} */ (error)?.response ?? '');
  const message = error instanceof Error ? error.message : String(error ?? '');
  const combined = `${response} ${message}`;

  if (code === 'EAUTH' || /535|534|invalid login|username and password not accepted/i.test(combined)) {
    return 'Gmail rejected the sign-in. Check that 2-Step Verification is on, that you pasted a 16-character app password (not your normal password), and that the address matches the Google account.';
  }

  if (code === 'EENVELOPE' || /recipient address rejected/i.test(combined)) {
    return 'Gmail did not accept one of the addresses on this message. Check the recipient and your own address, then try again.';
  }

  if (code === 'ETIMEDOUT' || code === 'ESOCKET' || /timed? ?out|socket/i.test(combined)) {
    return 'Could not finish talking to smtp.gmail.com. Check your internet connection or firewall, then try again.';
  }

  if (code === 'ECONNECTION' || code === 'EDNS' || /getaddrinfo|enotfound|econnrefused/i.test(combined)) {
    return 'Could not reach smtp.gmail.com. Check your internet connection, then try again.';
  }

  return message || 'Gmail could not send the message.';
}

/**
 * Signs in to Gmail without sending anything. This is the settings-page test:
 * a wrong app password should be found here, not forty targets into a run.
 * @param {{ user: string, appPassword: string }} credentials
 * @returns {Promise<void>}
 */
export async function verifyGmail({ user, appPassword }) {
  const transport = createTransport({ user, appPassword });
  try {
    await transport.verify();
  } catch (error) {
    throw new Error(describeSmtpError(error));
  } finally {
    transport.close();
  }
}

/**
 * Sends one plain-text message from the connected Gmail account.
 * @param {{
 *   user: string,
 *   appPassword: string,
 *   fromName?: string,
 *   to: string,
 *   subject: string,
 *   body: string,
 *   attachments?: { filename: string, content: Buffer, contentType: string }[],
 * }} input
 * @returns {Promise<{ messageId: string, accepted: string[] }>}
 */
export async function sendGmail({ user, appPassword, fromName, to, subject, body, attachments = [] }) {
  const transport = createTransport({ user, appPassword });

  // A display name or subject is applicant-controlled text. Removing carriage
  // returns and quotes keeps a stray newline from becoming a header of its own.
  const safeName = String(fromName ?? '')
    .replace(/[\r\n"]/g, ' ')
    .trim();
  const safeSubject = String(subject ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim();

  try {
    const info = await transport.sendMail({
      // Quoting the display name keeps commas and unicode from confusing the
      // header parser. The address itself is always the authenticated one.
      from: safeName ? `"${safeName}" <${user}>` : user,
      to,
      subject: safeSubject || '(no subject)',
      text: body,
      // HTML preserves line breaks and gives clients a direction hint, which
      // avoids "stacked"/misaligned plain-text rendering in RTL mail UIs.
      html: plainTextToHtml(body),
      // Nodemailer takes the bytes directly, so the base64 round trip ends here.
      attachments: attachments.length ? attachments : undefined,
    });

    const accepted = Array.isArray(info.accepted) ? info.accepted.map(String) : [];
    if (!accepted.length) {
      throw new Error(`Gmail did not accept ${to}. Check the address and try again.`);
    }

    return { messageId: String(info.messageId ?? ''), accepted };
  } catch (error) {
    throw new Error(describeSmtpError(error));
  } finally {
    transport.close();
  }
}
