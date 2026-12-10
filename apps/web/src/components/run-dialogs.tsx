'use client';

import * as React from 'react';
import { AlertTriangle, Pencil, Trash2 } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import type { RunStatus } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';
import { Dialog, DialogContent, DialogBody, DialogFooter, DialogClose, Notice } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';

/**
 * Rename and delete dialogs for a run.
 *
 * Both are used from the run history and the run detail page, so the behaviour
 * and wording stay in one place. Only the label is editable — results are the
 * record of what happened and must not be rewritten from here.
 */

export interface RunRef {
  id: string;
  label: string;
  status?: RunStatus;
}

function isLive(status?: RunStatus) {
  return status === 'running' || status === 'queued';
}

export function RenameRunDialog({
  run,
  open,
  onClose,
  onRenamed,
}: {
  run: RunRef;
  open: boolean;
  onClose: () => void;
  onRenamed?: (label: string) => void;
}) {
  const toast = useToast();
  const [label, setLabel] = React.useState(run.label);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Each opening starts from the current name rather than whatever was typed
  // and abandoned last time.
  React.useEffect(() => {
    if (!open) return;
    setLabel(run.label);
    setError(null);
  }, [open, run.label]);

  const trimmed = label.trim();

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!trimmed) return;
    if (trimmed === run.label) {
      onClose();
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await api.patch(`/api/runs/${run.id}`, { label: trimmed });
      toast.success('Run renamed', trimmed);
      onRenamed?.(trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not rename the run.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent title="Rename run" description="Only the name changes; the results stay exactly as they were.">
        <form onSubmit={submit}>
          <DialogBody className="space-y-4">
            {error && (
              <Notice tone="negative" icon={<AlertTriangle />} title="Could not rename">
                {error}
              </Notice>
            )}
            <Field label="Run name" required hint="Up to 200 characters.">
              {({ id }) => (
                <Input
                  id={id}
                  autoFocus
                  value={label}
                  maxLength={200}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="e.g. Canada — March outreach"
                />
              )}
            </Field>
          </DialogBody>

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={saving} disabled={!trimmed}>
              <Pencil />
              Save name
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteRunDialog({
  run,
  open,
  onClose,
  onDeleted,
}: {
  run: RunRef;
  open: boolean;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const toast = useToast();
  const [deleting, setDeleting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setError(null);
  }, [open]);

  const live = isLive(run.status);

  const remove = async () => {
    setDeleting(true);
    setError(null);
    try {
      await api.delete(`/api/runs/${run.id}`);
      toast.success('Run deleted', run.label);
      onDeleted?.();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete the run.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent title="Delete run" description="This cannot be undone.">
        <DialogBody className="space-y-4">
          {error && (
            <Notice tone="negative" icon={<AlertTriangle />} title="Could not delete">
              {error}
            </Notice>
          )}

          {live ? (
            <Notice tone="warning" icon={<AlertTriangle />} title="This run is still going">
              Cancel it first, then delete it. A run that is working holds results that have not been written yet.
            </Notice>
          ) : (
            <p className="text-sm leading-relaxed text-[var(--color-text-muted)]">
              Delete <span className="font-medium text-[var(--color-text)]">{run.label}</span> and every draft and result it
              produced? This cannot be undone.
            </p>
          )}
        </DialogBody>

        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              {live ? 'Close' : 'Keep it'}
            </Button>
          </DialogClose>
          <Button type="button" variant="danger" onClick={remove} loading={deleting} disabled={live}>
            <Trash2 />
            Delete run
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
