/**
 * Reading a file the applicant wants to send with a message.
 *
 * The bytes are base64-encoded in the browser and travel with the send
 * request; nothing is uploaded when the file is chosen. Keeping the ceiling
 * well under the services' JSON limit means a large CV fails here with a clear
 * message rather than as a 413 from the proxy.
 */

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

/** The file as it crosses the wire, before the server validates it again. */
export interface EmailAttachment {
  fileName: string;
  mimeType: string;
  size: number;
  dataBase64: string;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/** Human-readable size for the chip in the dialog. */
export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * @throws {Error} a message written for the applicant, not a stack trace.
 */
export async function readEmailAttachment(file: File): Promise<EmailAttachment> {
  const extension = file.name.toLowerCase().split('.').pop() ?? '';
  const mimeType = MIME_BY_EXTENSION[extension];

  if (!mimeType) {
    throw new Error('Attach a PDF or Word (.docx) file.');
  }

  if (!file.size) {
    throw new Error('That file is empty.');
  }

  if (file.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(
      `That file is ${formatAttachmentSize(file.size)}. Attach one under 5 MB, or export a smaller PDF.`,
    );
  }

  const bytes = new Uint8Array(await file.arrayBuffer());

  // Spreading the whole array into fromCharCode overflows the call stack on
  // multi-megabyte files, so encode in chunks.
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }

  return { fileName: file.name, mimeType, size: file.size, dataBase64: btoa(binary) };
}
