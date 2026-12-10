'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import useSWR from 'swr';
import { KeyRound, Save, Trash2, CheckCircle2, XCircle, Lock, Server, RefreshCw, Palette, Sun, Moon, Monitor, Download, Sparkles, ExternalLink, Mail } from 'lucide-react';
import { useTheme } from 'next-themes';
import { LLM_PROVIDERS } from '@flow/shared';
import { api, fetcher, ApiError, CLOUD_MODE } from '@/lib/api';
import { ApiKeyCard } from '@/components/api-key-card';
import { exportWorkspace, clearWorkspace, workspaceSize } from '@/lib/cloud/store';
import { downloadFile } from '@/lib/utils';
import type { Settings, Meta, HealthReport, LlmProvider, LlmProviderOption, EmailSettings } from '@/lib/types';
import { cn, formatDuration } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, ComboInput } from '@/components/ui/field';
import { Panel, PanelHeader, Tabs, TabsList, TabsTrigger, TabsContent, Badge, Notice, SwitchRow } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/toast';
import { PageBody, PageHeader, LoadingBlock, ErrorBlock } from '@/components/shared';

const PROVIDERS = LLM_PROVIDERS as unknown as LlmProviderOption[];

function providerMeta(value: LlmProvider): LlmProviderOption {
  return PROVIDERS.find((entry) => entry.value === value) ?? PROVIDERS[0];
}

/** The model field that belongs to a provider. */
function modelFor(settings: Settings, provider: LlmProvider): string {
  return provider === 'sovereign' ? settings.sovereignModel : settings.openaiModel;
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<PageBody><Panel><LoadingBlock /></Panel></PageBody>}>
      <SettingsContent />
    </Suspense>
  );
}

/**
 * Settings.
 *
 * The API key panel is the important one. The key is never sent back to the
 * browser after it is stored — only whether one exists, where it came from, and
 * a masked hint — so a shared screen or a screenshot cannot leak it.
 */
function SettingsContent() {
  const searchParams = useSearchParams();
  const toast = useToast();

  const { data, error, isLoading, mutate } = useSWR<Settings>('/api/settings', fetcher);
  const { data: meta } = useSWR<Meta>('/api/meta', fetcher);

  const [tab, setTab] = React.useState(searchParams.get('tab') ?? 'keys');
  const [draft, setDraft] = React.useState<Settings | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [switching, setSwitching] = React.useState(false);

  React.useEffect(() => {
    if (data && !draft) setDraft(data);
  }, [data, draft]);

  // Only these fields are edited on this page. Key state and the resolved
  // engine change without an edit — a test, a switch, a key removal — and
  // comparing them would leave the Save button permanently enabled.
  const editableFields = (settings: Settings) => ({
    provider: settings.provider,
    openaiModel: settings.openaiModel,
    sovereignModel: settings.sovereignModel,
    defaultLanguage: settings.defaultLanguage,
    defaultTone: settings.defaultTone,
    defaultWordCount: settings.defaultWordCount,
    defaultConcurrency: settings.defaultConcurrency,
    demoMode: settings.demoMode,
  });

  const dirty = React.useMemo(() => {
    if (!draft || !data) return false;
    return JSON.stringify(editableFields(draft)) !== JSON.stringify(editableFields(data));
  }, [draft, data]);

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const saved = await api.patch<Settings>('/api/settings', {
        provider: draft.provider,
        openaiModel: draft.openaiModel,
        sovereignModel: draft.sovereignModel,
        defaultLanguage: draft.defaultLanguage,
        defaultTone: draft.defaultTone,
        defaultWordCount: draft.defaultWordCount,
        defaultConcurrency: draft.defaultConcurrency,
        demoMode: draft.demoMode,
      });
      setDraft(saved);
      await mutate(saved, false);
      toast.success('Settings saved');
    } catch (err) {
      toast.error('Could not save', err instanceof ApiError ? err.message : 'Unexpected error');
    } finally {
      setSaving(false);
    }
  };

  /**
   * Switching provider is saved at once rather than waiting for the Save
   * button: the key panel below, the header badge, and every later run all
   * read the saved choice, and a key added under the wrong provider would be
   * filed in the wrong slot.
   */
  const switchProvider = async (provider: LlmProvider) => {
    if (!draft || draft.provider === provider || switching) return;

    const previous = draft.provider;
    setSwitching(true);
    setDraft({ ...draft, provider });

    try {
      const saved = await api.patch<Settings>('/api/settings', { provider });
      // Merge only the provider-owned fields, so unsaved edits elsewhere on
      // this page survive the switch.
      setDraft((current) =>
        current
          ? {
              ...current,
              provider: saved.provider,
              updatedAt: saved.updatedAt,
              apiKey: saved.apiKey,
              providers: saved.providers,
              engine: saved.engine,
              demoModeActive: saved.demoModeActive,
            }
          : saved,
      );
      await mutate(saved, false);
      toast.success(`Using ${providerMeta(provider).label}`, 'Every model call now uses this provider.');
    } catch (err) {
      setDraft((current) => (current ? { ...current, provider: previous } : current));
      toast.error('Could not switch provider', err instanceof ApiError ? err.message : 'Unexpected error');
    } finally {
      setSwitching(false);
    }
  };

  if (error) {
    return (
      <PageBody>
        <ErrorBlock error={error} onRetry={() => mutate()} />
      </PageBody>
    );
  }

  if (isLoading || !draft) {
    return (
      <PageBody>
        <Panel>
          <LoadingBlock label="Loading settings" />
        </Panel>
      </PageBody>
    );
  }

  return (
    <>
      <PageHeader
        title="Settings"
        description="Which provider and model every stage uses, your keys, and the defaults every new run starts from."
        action={
          <Button variant="primary" onClick={save} loading={saving} disabled={!dirty}>
            <Save />
            {dirty ? 'Save changes' : 'Saved'}
          </Button>
        }
      />

      <PageBody>
        <Panel className="overflow-hidden">
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="px-2">
              <TabsTrigger value="keys">API key</TabsTrigger>
              <TabsTrigger value="email">Email sending</TabsTrigger>
              <TabsTrigger value="defaults">Run defaults</TabsTrigger>
              <TabsTrigger value="appearance">Appearance</TabsTrigger>
              <TabsTrigger value="system">System</TabsTrigger>
            </TabsList>

            <div className="p-5">
              <TabsContent value="keys">
                <div className="max-w-2xl space-y-6">
                  <ProviderChooser
                    settings={data ?? draft}
                    active={draft.provider}
                    switching={switching}
                    onSelect={switchProvider}
                  />

                  <ModelPicker
                    settings={draft}
                    provider={draft.provider}
                    onChange={(model) =>
                      setDraft(
                        draft.provider === 'sovereign'
                          ? { ...draft, sovereignModel: model }
                          : { ...draft, openaiModel: model },
                      )
                    }
                  />

                  {/* Read from the SWR copy for key state, not the local draft:
                      the key is server-owned and `draft` is seeded once, so a
                      saved or cleared key would otherwise keep showing the old
                      value. */}
                  {CLOUD_MODE ? (
                    <ApiKeyCard provider={draft.provider} onChanged={() => mutate()} />
                  ) : (
                    <ApiKeyPanel settings={data ?? draft} provider={draft.provider} onChanged={() => mutate()} />
                  )}
                </div>
              </TabsContent>

              <TabsContent value="email" className="max-w-2xl space-y-5">
                <EmailPanel />
              </TabsContent>

              <TabsContent value="defaults" className="max-w-2xl space-y-5">
                <p className="text-[0.8125rem] leading-relaxed text-[var(--color-text-muted)]">
                  What the run wizard starts from. Every one can still be changed per run.
                </p>

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Language">
                    {({ id }) => (
                      <Select id={id} value={draft.defaultLanguage} onChange={(e) => setDraft({ ...draft, defaultLanguage: e.target.value })}>
                        {(meta?.languages ?? []).map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>

                  <Field label="Tone" hint={meta?.tones.find((t) => t.value === draft.defaultTone)?.hint}>
                    {({ id }) => (
                      <Select id={id} value={draft.defaultTone} onChange={(e) => setDraft({ ...draft, defaultTone: e.target.value })}>
                        {(meta?.tones ?? []).map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Message length" hint="Words.">
                    {({ id }) => (
                      <Input
                        id={id}
                        type="number"
                        min={80}
                        max={1200}
                        step={10}
                        value={draft.defaultWordCount}
                        onChange={(e) => setDraft({ ...draft, defaultWordCount: Number(e.target.value) })}
                      />
                    )}
                  </Field>

                  <Field label="Targets at once" hint="Lower this if you hit rate limits.">
                    {({ id }) => (
                      <Select
                        id={id}
                        value={String(draft.defaultConcurrency)}
                        onChange={(e) => setDraft({ ...draft, defaultConcurrency: Number(e.target.value) })}
                      >
                        {[1, 2, 3, 4, 6, 8].map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                </div>

                <div className="border-t border-[var(--color-border)]">
                  <SwitchRow
                    label="Always use demo mode"
                    hint="Never call a model, even when a key is configured. Useful for showing the product to someone without spending anything."
                    checked={draft.demoMode}
                    onCheckedChange={(value) => setDraft({ ...draft, demoMode: value })}
                  />
                </div>
              </TabsContent>

              <TabsContent value="appearance" className="max-w-2xl">
                <ThemePicker />
              </TabsContent>

              <TabsContent value="system" className="space-y-5">
                {CLOUD_MODE ? <WorkspacePanel /> : <SystemPanel dataDir={draft.dataDir} />}
              </TabsContent>
            </div>
          </Tabs>
        </Panel>
      </PageBody>
    </>
  );
}

function ProviderChooser({
  settings,
  active,
  switching,
  onSelect,
}: {
  settings: Settings;
  active: LlmProvider;
  switching: boolean;
  onSelect: (provider: LlmProvider) => void;
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-2">
        <Sparkles className="size-4 text-[var(--color-text-faint)]" />
        <h3 className="text-[0.9375rem] font-semibold text-[var(--color-text)]">Provider</h3>
      </div>
      <p className="text-[0.8125rem] leading-relaxed text-[var(--color-text-muted)]">
        Every model call — a run, a CV import, the key test — uses this provider, its key, and its model. The other
        provider&rsquo;s key is kept, so switching back does not lose it.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        {PROVIDERS.map((provider) => {
          const selected = active === provider.value;
          const key = settings.providers?.[provider.value] ?? settings.apiKey;
          const model = modelFor(settings, provider.value);

          return (
            <button
              key={provider.value}
              type="button"
              onClick={() => onSelect(provider.value)}
              disabled={switching}
              aria-pressed={selected}
              className={cn(
                'rounded-[var(--radius-control)] border p-4 text-left transition-colors disabled:opacity-60',
                selected
                  ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)]'
                  : 'border-[var(--color-border)] hover:bg-[var(--color-surface-sunken)]',
              )}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p
                    className={cn(
                      'text-[0.9375rem] font-medium',
                      selected ? 'text-[var(--color-accent)]' : 'text-[var(--color-text)]',
                    )}
                  >
                    {provider.label}
                  </p>
                  <p className="mt-1 text-[0.75rem] leading-relaxed text-[var(--color-text-muted)]">{provider.hint}</p>
                </div>
                <span
                  className={cn(
                    'mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border',
                    selected
                      ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white'
                      : 'border-[var(--color-border-strong)] text-transparent',
                  )}
                  aria-hidden
                >
                  <CheckCircle2 className="size-3.5" />
                </span>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Badge tone={key?.present ? 'positive' : 'warning'}>{key?.present ? 'Key saved' : 'No key yet'}</Badge>
                <span className="truncate font-[family-name:var(--font-mono)] text-[0.6875rem] text-[var(--color-text-faint)]">
                  {model}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function ModelPicker({
  settings,
  provider,
  onChange,
}: {
  settings: Settings;
  provider: LlmProvider;
  onChange: (model: string) => void;
}) {
  const meta = providerMeta(provider);
  const current = modelFor(settings, provider);
  const suggestions = Array.from(new Set([current, ...meta.models.map((model) => model.value)].filter(Boolean)));
  const hint = meta.models.find((model) => model.value === current)?.hint ?? 'Any model id this key can reach.';

  return (
    <Field label={`${meta.label} model`} hint={hint}>
      {({ id }) => (
        <ComboInput
          id={id}
          listId={`flow-models-${provider}`}
          options={suggestions}
          value={current}
          onChange={(event) => onChange(event.target.value)}
          placeholder={meta.defaultModel}
          spellCheck={false}
        />
      )}
    </Field>
  );
}

function ApiKeyPanel({
  settings,
  provider,
  onChanged,
}: {
  settings: Settings;
  provider: LlmProvider;
  onChanged: () => void;
}) {
  const toast = useToast();
  const meta = providerMeta(provider);
  const key = settings.providers?.[provider] ?? settings.apiKey;
  const envVar = provider === 'sovereign' ? 'SOVEREIGN_API_KEY' : 'OPENAI_API_KEY';

  const [value, setValue] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [testResult, setTestResult] = React.useState<{ ok: boolean; message: string } | null>(null);

  const save = async () => {
    setSaving(true);
    try {
      await api.put('/api/settings/api-key', { apiKey: value.trim(), provider });
      setValue('');
      setTestResult(null);
      onChanged();
      toast.success(`${meta.label} key saved`, 'Test it below to confirm it works.');
    } catch (err) {
      toast.error('Could not save the key', err instanceof ApiError ? err.message : 'Unexpected error');
    } finally {
      setSaving(false);
    }
  };

  const clear = async () => {
    try {
      await api.delete(`/api/settings/api-key?provider=${provider}`);
      setTestResult(null);
      onChanged();
      toast.success(`${meta.label} key cleared`, 'Flow is back in demo mode if this was the active provider.');
    } catch (err) {
      toast.error('Could not clear the key', err instanceof ApiError ? err.message : 'Unexpected error');
    }
  };

  const test = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await api.post<{ ok: boolean; message: string }>('/api/settings/api-key/test');
      setTestResult(result);
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof ApiError ? err.message : 'Unexpected error' });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-5">
      {key.present ? (
        <Notice tone="positive" icon={<CheckCircle2 />} title={`${meta.label} key configured`}>
          <span className="font-[family-name:var(--font-mono)]">{key.hint}</span>
          {key.source === 'environment' && ' — set by the environment, so it cannot be changed here.'}
        </Notice>
      ) : (
        <Notice tone="warning" icon={<KeyRound />} title={`No ${meta.label} key yet, so Flow is in demo mode`}>
          Every stage returns representative output instead of calling a model. The whole product works; nothing is real.
        </Notice>
      )}

      {key.editable ? (
        <>
          <Field
            label={meta.keyLabel}
            hint="Stored on this machine in data/secrets.json, which is gitignored. It is never sent back to the browser."
          >
            {({ id }) => (
              <Input
                id={id}
                type="password"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={key.present ? 'Enter a new key to replace the current one' : meta.keyPlaceholder}
                autoComplete="off"
                spellCheck={false}
              />
            )}
          </Field>

          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={save} loading={saving} disabled={value.trim().length < 20}>
              <Save />
              {key.present ? 'Replace key' : 'Save key'}
            </Button>
            <Button variant="secondary" onClick={test} loading={testing} disabled={!key.present}>
              Test the key
            </Button>
            {key.present && (
              <Button variant="dangerGhost" onClick={clear}>
                <Trash2 />
                Clear
              </Button>
            )}
            <Button asChild variant="ghost">
              <a href={meta.keyUrl} target="_blank" rel="noreferrer noopener">
                Get a key
                <ExternalLink />
              </a>
            </Button>
          </div>
        </>
      ) : (
        <div className="space-y-4">
          <Notice tone="neutral" icon={<Lock />}>
            The key comes from <code className="font-[family-name:var(--font-mono)]">{envVar}</code> in your environment.
            Edit your <code className="font-[family-name:var(--font-mono)]">.env</code> file to change it.
          </Notice>
          <Button variant="secondary" onClick={test} loading={testing}>
            Test the key
          </Button>
        </div>
      )}

      {testResult && (
        <Notice tone={testResult.ok ? 'positive' : 'negative'} icon={testResult.ok ? <CheckCircle2 /> : <XCircle />}>
          {testResult.message}
        </Notice>
      )}

      <div className="rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface-sunken)] p-4">
        <h3 className="text-[0.8125rem] font-medium text-[var(--color-text)]">How the key is handled</h3>
        <ul className="mt-2 space-y-1.5 text-[0.8125rem] leading-relaxed text-[var(--color-text-muted)]">
          <li>Written to a gitignored file on this machine, never to the browser or a third-party server.</li>
          <li>Each provider keeps its own key, so switching back does not discard the other credential.</li>
          <li>The stage services read it from disk rather than receiving it in a request, so it stays out of logs.</li>
          <li>Only a masked hint is ever returned by the API.</li>
        </ul>
      </div>
    </div>
  );
}

/**
 * The connected sending mailbox.
 *
 * A Gmail app password is the whole integration: no Google Cloud project and no
 * token expiry. The password is write-only from the browser's point of view —
 * the API returns a masked presence flag and never the value.
 */
function EmailPanel() {
  const toast = useToast();
  const { data, error, isLoading, mutate } = useSWR<EmailSettings>('/api/settings/email', fetcher);

  const [address, setAddress] = React.useState('');
  const [fromName, setFromName] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [removing, setRemoving] = React.useState(false);
  const [testResult, setTestResult] = React.useState<{ ok: boolean; message: string } | null>(null);

  React.useEffect(() => {
    if (!data) return;
    setAddress(data.address);
    setFromName(data.fromName);
  }, [data?.address, data?.fromName]);

  if (CLOUD_MODE) {
    return (
      <Notice tone="warning" icon={<Lock />} title="Direct sending needs the self-hosted app">
        This hosted workspace keeps your data in the browser and cannot open a connection to Gmail. Run Flow locally with
        <code className="mx-1 font-[family-name:var(--font-mono)]">npm run dev</code>
        to send from your own account.
      </Notice>
    );
  }

  if (error) {
    return (
      <Notice tone="negative" icon={<XCircle />} title="Could not read the email connection">
        {error instanceof ApiError ? error.message : 'Something went wrong while loading the connection.'}
      </Notice>
    );
  }

  if (isLoading || !data) {
    return <LoadingBlock label="Checking the email connection" />;
  }

  const save = async () => {
    if (!address.trim()) {
      toast.error('Add your Gmail address', 'That is the account the message is sent from.');
      return;
    }
    if (!data.appPassword.present && !password.trim()) {
      toast.error('Add an app password', 'Gmail needs a 16-character app password to send on your behalf.');
      return;
    }

    setSaving(true);
    try {
      const saved = await api.put<EmailSettings>('/api/settings/email', {
        emailAddress: address.trim(),
        emailFromName: fromName.trim(),
        ...(password.trim() ? { appPassword: password } : {}),
      });
      setPassword('');
      setTestResult(null);
      await mutate(saved, false);
      toast.success('Gmail connection saved', 'Test it below to confirm Gmail accepts the password.');
    } catch (err) {
      toast.error('Could not save the connection', err instanceof ApiError ? err.message : 'Unexpected error');
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await api.post<{ ok: boolean; message: string }>('/api/settings/email/test');
      setTestResult(result);
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof ApiError ? err.message : 'Unexpected error' });
    } finally {
      setTesting(false);
    }
  };

  const remove = async () => {
    setRemoving(true);
    try {
      await api.delete('/api/settings/email');
      setPassword('');
      setTestResult(null);
      await mutate();
      toast.success('Gmail disconnected', 'Flow will not send until you connect an account again.');
    } catch (err) {
      toast.error('Could not disconnect', err instanceof ApiError ? err.message : 'Unexpected error');
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className="space-y-5">
      {data.ready ? (
        <Notice tone="positive" icon={<CheckCircle2 />} title="Gmail connected">
          Messages send from <span className="font-medium">{data.address}</span>, so replies come straight back to you.
        </Notice>
      ) : (
        <Notice tone="warning" icon={<Mail />} title="No sending account yet">
          Add your Gmail address and an app password, then send drafts straight from the run results.
        </Notice>
      )}

      {!data.addressEditable && (
        <Notice tone="neutral" icon={<Lock />}>
          The sending address comes from <code className="font-[family-name:var(--font-mono)]">GMAIL_USER</code> in your
          environment. Edit your <code className="font-[family-name:var(--font-mono)]">.env</code> file to change it.
        </Notice>
      )}

      {!data.appPassword.editable && (
        <Notice tone="neutral" icon={<Lock />}>
          The app password comes from <code className="font-[family-name:var(--font-mono)]">GMAIL_APP_PASSWORD</code> in your
          environment. Edit your <code className="font-[family-name:var(--font-mono)]">.env</code> file to change it.
        </Notice>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Gmail address"
          required
          hint="The account that sends the message. It must match the app password."
        >
          {({ id }) => (
            <Input
              id={id}
              type="email"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder="you@gmail.com"
              disabled={!data.addressEditable}
              spellCheck={false}
              autoComplete="email"
            />
          )}
        </Field>

        <Field label="Display name" hint="Shown in the recipient's inbox. Defaults to the applicant name.">
          {({ id }) => (
            <Input
              id={id}
              value={fromName}
              onChange={(event) => setFromName(event.target.value)}
              placeholder="Ahmed Foda"
            />
          )}
        </Field>
      </div>

      <Field
        label="Gmail app password"
        hint="16 letters or digits. This is not your normal Google password."
      >
        {({ id }) => (
          <Input
            id={id}
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={
              data.appPassword.present
                ? 'Enter a new app password to replace the current one'
                : 'Paste the 16-character app password'
            }
            disabled={!data.appPassword.editable}
            autoComplete="new-password"
            spellCheck={false}
          />
        )}
      </Field>

      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={save} loading={saving}>
          <Save />
          {data.ready ? 'Save changes' : 'Connect Gmail'}
        </Button>
        <Button variant="secondary" onClick={test} loading={testing} disabled={!data.ready}>
          Test the connection
        </Button>
        {data.appPassword.present && data.appPassword.editable && (
          <Button variant="dangerGhost" onClick={remove} loading={removing}>
            <Trash2 />
            Remove
          </Button>
        )}
        <Button asChild variant="ghost">
          <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer noopener">
            Create an app password
            <ExternalLink />
          </a>
        </Button>
      </div>

      {testResult && (
        <Notice tone={testResult.ok ? 'positive' : 'negative'} icon={testResult.ok ? <CheckCircle2 /> : <XCircle />}>
          {testResult.message}
        </Notice>
      )}

      <div className="rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface-sunken)] p-4">
        <h3 className="text-[0.8125rem] font-medium text-[var(--color-text)]">How to get an app password</h3>
        <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-[0.8125rem] leading-relaxed text-[var(--color-text-muted)]">
          <li>Turn on 2-Step Verification for the Google account you want to send from.</li>
          <li>Open the app passwords page, name the password &ldquo;Flow&rdquo;, and create it.</li>
          <li>Paste the 16 characters here. Google shows them in four groups; the spaces are optional.</li>
        </ol>
        <p className="mt-3 text-[0.75rem] leading-relaxed text-[var(--color-text-faint)]">
          The app password is stored on this machine in <code className="font-[family-name:var(--font-mono)]">data/secrets.json</code>,
          which is gitignored. It is never returned to the browser, and removing the connection deletes it.
        </p>
      </div>
    </div>
  );
}

function ThemePicker() {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);

  const options = [
    { value: 'light', label: 'Light', icon: Sun },
    { value: 'dark', label: 'Dark', icon: Moon },
    { value: 'system', label: 'Match system', icon: Monitor },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Palette className="size-4 text-[var(--color-text-faint)]" />
        <h3 className="text-[0.9375rem] font-semibold text-[var(--color-text)]">Theme</h3>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        {options.map((option) => {
          const Icon = option.icon;
          const active = mounted && theme === option.value;

          return (
            <button
              key={option.value}
              type="button"
              onClick={() => setTheme(option.value)}
              className={cn(
                'flex items-center gap-2.5 rounded-[var(--radius-control)] border px-4 py-3 text-left transition-colors',
                active
                  ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] text-[var(--color-accent)]'
                  : 'border-[var(--color-border)] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-sunken)]',
              )}
            >
              <Icon className="size-4" />
              <span className="text-[0.8125rem] font-medium">{option.label}</span>
            </button>
          );
        })}
      </div>

      <p className="text-[0.8125rem] text-[var(--color-text-muted)]">
        Stored in this browser only.
      </p>
    </div>
  );
}

function SystemPanel({ dataDir }: { dataDir: string }) {
  const { data, mutate, isValidating } = useSWR<HealthReport>('/api/health', fetcher, { refreshInterval: 15_000 });

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Server className="size-4 text-[var(--color-text-faint)]" />
          <h3 className="text-[0.9375rem] font-semibold text-[var(--color-text)]">Services</h3>
        </div>
        <Button variant="ghost" size="sm" onClick={() => mutate()} loading={isValidating}>
          <RefreshCw />
          Check now
        </Button>
      </div>

      <p className="text-[0.8125rem] leading-relaxed text-[var(--color-text-muted)]">
        Flow runs as eight independent services behind one gateway. If a stage is down, only the steps that use it fail;
        everything else keeps working.
      </p>

      <Panel className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--color-border)] px-4 py-3">
          <div>
            <p className="text-[0.8125rem] font-medium text-[var(--color-text)]">Gateway</p>
            <p className="font-[family-name:var(--font-mono)] text-[0.6875rem] text-[var(--color-text-faint)]">
              http://localhost:4000
            </p>
          </div>
          <Badge tone={data ? 'positive' : 'negative'}>{data ? 'ok' : 'unreachable'}</Badge>
        </div>

        {(data?.services ?? []).map((service) => (
          <div key={service.service} className="flex items-center justify-between border-b border-[var(--color-border)] px-4 py-3 last:border-b-0">
            <div className="min-w-0">
              <p className="text-[0.8125rem] font-medium text-[var(--color-text)]">{service.label}</p>
              <p className="truncate font-[family-name:var(--font-mono)] text-[0.6875rem] text-[var(--color-text-faint)]">
                {service.url}
              </p>
              {service.error && <p className="mt-0.5 text-[0.6875rem] text-[var(--color-rose)]">{service.error}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-3">
              <span className="numeric text-[0.6875rem] text-[var(--color-text-faint)]">
                {formatDuration(service.latencyMs)}
              </span>
              <Badge tone={service.status === 'ok' ? 'positive' : service.status === 'degraded' ? 'warning' : 'negative'}>
                {service.status}
              </Badge>
            </div>
          </div>
        ))}
      </Panel>

      <div className="rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface-sunken)] p-4">
        <h4 className="text-[0.8125rem] font-medium text-[var(--color-text)]">Where your data lives</h4>
        <p className="mt-1.5 font-[family-name:var(--font-mono)] text-xs text-[var(--color-text-muted)]">{dataDir}</p>
        <p className="mt-2 text-[0.8125rem] leading-relaxed text-[var(--color-text-muted)]">
          Applicants, targets, prompts, pipelines, and runs are plain JSON files on this machine. Nothing is uploaded
          anywhere except the model calls you trigger yourself.
        </p>
      </div>
    </div>
  );
}


/**
 * Cloud mode has no services to report on. What matters instead is where the
 * visitor's data actually is, and how to take it with them or wipe it — the
 * two things anyone should be able to do with data held in their own browser.
 */
function WorkspacePanel() {
  const toast = useToast();
  const [bytes, setBytes] = React.useState(0);

  React.useEffect(() => setBytes(workspaceSize()), []);

  const download = () => {
    downloadFile(`flow-workspace-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(exportWorkspace(), null, 2));
    toast.success('Workspace exported', 'Your API key is deliberately not included.');
  };

  const reset = () => {
    clearWorkspace();
    toast.success('Workspace cleared', 'Reload the page to start fresh.');
    setBytes(0);
  };

  return (
    <div className="max-w-2xl space-y-5">
      <div className="flex items-center gap-2">
        <Server className="size-4 text-[var(--color-text-faint)]" />
        <h3 className="text-[0.9375rem] font-semibold text-[var(--color-text)]">Your workspace</h3>
      </div>

      <p className="text-[0.8125rem] leading-relaxed text-[var(--color-text-muted)]">
        This deployment stores nothing. Your applicants, targets, prompts, pipelines, and runs live in this browser, on
        this device. Nobody else can read them, including whoever deployed the app — and they will not follow you to
        another browser.
      </p>

      <Panel className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--color-border)] px-4 py-3">
          <div>
            <p className="text-[0.8125rem] font-medium text-[var(--color-text)]">Stored here</p>
            <p className="text-[0.6875rem] text-[var(--color-text-faint)]">Browser local storage</p>
          </div>
          <span className="numeric text-[var(--color-text)]">{(bytes / 1024).toFixed(0)} KB</span>
        </div>
        <div className="flex items-center justify-between px-4 py-3">
          <div>
            <p className="text-[0.8125rem] font-medium text-[var(--color-text)]">Model calls</p>
            <p className="text-[0.6875rem] text-[var(--color-text-faint)]">Sent from here to OpenAI, with your key</p>
          </div>
          <Badge tone="positive">direct</Badge>
        </div>
      </Panel>

      <Notice tone="warning">
        Browser storage is finite and can be cleared by the browser itself. Export a copy of anything you would mind
        losing. Only the most recent 40 runs are kept.
      </Notice>

      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={download}>
          <Download />
          Export everything
        </Button>
        <Button variant="dangerGhost" onClick={reset}>
          <Trash2 />
          Clear this workspace
        </Button>
      </div>
    </div>
  );
}
