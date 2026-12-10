'use client';

import * as React from 'react';
import useSWR from 'swr';
import { AlertTriangle, Mail, Paperclip, Send, X } from 'lucide-react';
import { api, fetcher, ApiError, CLOUD_MODE } from '@/lib/api';
import type { EmailSettings, RunStep, StepDelivery } from '@/lib/types';
import { countWords } from '@/lib/utils';
import {
  formatAttachmentSize,
  readEmailAttachment,
  type EmailAttachment,
} from '@/lib/attachments';
import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/field';
import { Dialog, DialogContent, DialogBody, DialogFooter, DialogClose, Notice } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';

/**
 * The file chosen for a run, remembered between targets.
 *
 * Sending is one dialog per target; without this the applicant would pick the
 * same CV forty times. Scoped to the run, so a different applicant's messages
 * never inherit it.
 */
const rememberedAttachments = new Map<string, EmailAttachment>();

/**
 * Review-and-send dialog.
 *
 * The draft is editable here before it leaves, because the message a recipient
 * receives should be the one the applicant read. Sending is explicit — nothing
 * goes out on a keystroke — and the server records the exact text and recipient
 * on the run step.
 */
export function SendEmailDialog({
  runId,
  targetId,
  step,
  defaultSubject,
  defaultBody,
  open,
  onClose,
  onSent,
}: {
  runId: string;
  targetId: string;
  step: RunStep;
  defaultSubject: string;
  defaultBody: string;
  open: boolean;
  onClose: () => void;
  onSent: (delivery: StepDelivery) => void;
}) {
  const toast = useToast();
  const [to, setTo] = React.useState('');
  const [subject, setSubject] = React.useState(defaultSubject);
  const [body, setBody] = React.useState(defaultBody);
  const [attachment, setAttachment] = React.useState<EmailAttachment | null>(null);
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);

  // Both are fetched only while the dialog is open, so browsing a run does not
  // pay for a settings or target request per target.
  const { data: email, isLoading: checkingEmail } = useSWR<EmailSettings>(
    open ? '/api/settings/email' : null,
    fetcher,
  );
  const { data: target } = useSWR<{ email: string }>(open ? `/api/targets/${targetId}` : null, fetcher);

  React.useEffect(() => {
    if (!open) return;
    setSubject(defaultSubject);
    setBody(defaultBody);
    setTo(step.delivery?.to ?? '');
    setAttachment(rememberedAttachments.get(runId) ?? null);
    setError(null);
    // Resetting on open, not on every keystroke or background refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Fill the recipient from the target once it loads, but never replace an
  // address the applicant has already typed.
  React.useEffect(() => {
    if (!open || !target?.email) return;
    setTo((current) => current || target.email);
  }, [open, target?.email]);

  const send = async () => {
    if (!to.trim()) {
      setError('Add a recipient address.');
      return;
    }

    setSending(true);
    setError(null);
    try {
      const delivery = await api.post<StepDelivery>(
        `/api/runs/${runId}/items/${targetId}/steps/${step.key}/send`,
        {
          to: to.trim(),
          subject,
          body,
          ...(attachment
            ? {
                attachment: {
                  fileName: attachment.fileName,
                  mimeType: attachment.mimeType,
                  dataBase64: attachment.dataBase64,
                },
              }
            : {}),
        },
      );
      toast.success('Email sent', `Sent to ${delivery.to} from ${delivery.from}.`);
      onSent(delivery);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send the email.');
    } finally {
      setSending(false);
    }
  };

  const pickAttachment = async (file: File | undefined) => {
    if (!file) return;
    try {
      const next = await readEmailAttachment(file);
      rememberedAttachments.set(runId, next);
      setAttachment(next);
    } catch (err) {
      toast.error('Could not attach the file', err instanceof Error ? err.message : 'That file could not be read.');
    }
  };

  const removeAttachment = () => {
    rememberedAttachments.delete(runId);
    setAttachment(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const blocked = CLOUD_MODE || !email?.ready;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        wide
        title={step.delivery ? 'Send this message again' : 'Send this message'}
        description="This sends from your own connected Gmail account. Review the recipient and wording before sending."
      >
        <DialogBody className="space-y-4">
          {CLOUD_MODE ? (
            <Notice tone="warning" icon={<AlertTriangle />} title="Direct sending needs the self-hosted app">
              This hosted workspace keeps your data in the browser and cannot open a connection to Gmail. Run Flow locally to
              send.
            </Notice>
          ) : checkingEmail ? (
            <p className="text-[0.8125rem] text-[var(--color-text-faint)]">Checking your Gmail connection…</p>
          ) : email?.ready ? (
            <Notice tone="positive" icon={<Mail />}>
              Sending as <span className="font-medium">{email.address}</span>
              {email.fromName && ` (${email.fromName})`}. Replies come back to this address.
            </Notice>
          ) : (
            <Notice
              tone="warning"
              icon={<AlertTriangle />}
              title="No Gmail account connected"
              action={
                <Button asChild size="sm" variant="secondary">
                  <a href="/settings?tab=email">Connect Gmail</a>
                </Button>
              }
            >
              Add your Gmail address and a 16-character app password, or connect the Apps Script bridge, in Settings before
              sending.
            </Notice>
          )}

          {step.delivery && (
            <Notice tone="neutral">
              Already sent to <span className="font-medium">{step.delivery.to}</span> on{' '}
              {new Date(step.delivery.at).toLocaleString()}
              {step.delivery.attachments?.length
                ? ` with ${step.delivery.attachments.map((file) => file.name).join(', ')}`
                : ''}
              .
            </Notice>
          )}

          {error && (
            <Notice tone="negative" icon={<AlertTriangle />} title="Could not send">
              {error}
            </Notice>
          )}

          <Field label="To" required hint="The target's address, or any address you want to send to.">
            {({ id }) => (
              <Input
                id={id}
                type="email"
                value={to}
                onChange={(event) => setTo(event.target.value)}
                placeholder="name@university.edu"
                spellCheck={false}
                autoComplete="off"
              />
            )}
          </Field>

          <Field label="Subject">
            {({ id }) => <Input id={id} value={subject} onChange={(event) => setSubject(event.target.value)} />}
          </Field>

          <Field label="Message" aside={`${countWords(body)} words`}>
            {({ id }) => (
              <Textarea
                id={id}
                rows={14}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                className="leading-relaxed"
              />
            )}
          </Field>

          <Field
            label="Attachment"
            hint="Optional. A PDF or DOCX under 5 MB is sent with this message and is not stored on the server."
          >
            {() => (
              <div>
                {attachment ? (
                  <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface-sunken)] px-3 py-2">
                    <Paperclip className="size-4 shrink-0 text-[var(--color-text-faint)]" />
                    <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-[var(--color-text)]">
                      {attachment.fileName}
                    </span>
                    <span className="numeric shrink-0 text-[0.75rem] text-[var(--color-text-faint)]">
                      {formatAttachmentSize(attachment.size)}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="iconSm"
                      onClick={removeAttachment}
                      aria-label="Remove attachment"
                    >
                      <X />
                    </Button>
                  </div>
                ) : (
                  <Button type="button" variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>
                    <Paperclip />
                    Attach your CV
                  </Button>
                )}

                <input
                  ref={fileRef}
                  type="file"
                  accept=".pdf,.docx"
                  className="hidden"
                  onChange={(event) => {
                    void pickAttachment(event.target.files?.[0]);
                    event.target.value = '';
                  }}
                />

                {attachment && (
                  <p className="mt-1.5 text-[0.75rem] leading-relaxed text-[var(--color-text-faint)]">
                    The same file is offered for the next target in this run.
                  </p>
                )}
              </div>
            )}
          </Field>
        </DialogBody>

        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="button"
            variant="primary"
            onClick={send}
            loading={sending}
            disabled={blocked || !to.trim() || !body.trim()}
          >
            <Send />
            {step.delivery ? 'Send again' : 'Send email'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
