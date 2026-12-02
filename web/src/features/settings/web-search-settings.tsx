import { Cloud, Plus, Plug, ShieldCheck, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useCallback, useMemo, useReducer, useRef, type ReactNode } from 'react';

import { SettingsAdvancedSection } from '@/features/settings/settings-advanced-section';
import { NumberInput } from '@/components/ui/number-input';
import { Button } from '@/components/ui/button';
import { AutosaveStatus } from '@/components/ui/autosave-status';
import { SecretInput, type SecretInputLabels } from '@/components/ui/secret-input';
import { useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import {
  normalizeWebSearchSettingsFromConfig,
  patchWebSearchSettings,
  revealWebSearchApiKey,
  hasUsableManualSearchProvider,
  type SearchProviderRow,
  type WebSearchSettingsState,
} from '@/features/settings/web-search-config-api';
import { SettingsFormSection, SettingsFormSectionHeader } from '@/features/settings/settings-form-section';
import { SettingsPanelSkeleton } from '@/features/settings/settings-loading-skeleton';
import { selectFieldMaxWidthClass, selectTriggerClass, settingsInputFocusClass } from '@/lib/form-field-width';
import { secretInputLabelsFromChannels } from '@/lib/secret-input-labels';
import { cn } from '@/lib/cn';
import { messages, type WebSearchSettingsMessages } from '@/i18n/messages';
import { createFormDraftReducer, syncFormDraftFromParsed } from '@/lib/settings-form-draft';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { useAutosave } from '@/lib/use-autosave';

function Field({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-sm font-medium text-fg">{label}</div>
      {children}
      {description ? <p className="text-xs leading-relaxed text-fg-subtle">{description}</p> : null}
    </div>
  );
}

function inputClassName(): string {
  return cn(
    'w-full rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg',
    'placeholder:text-fg-subtle',
    settingsInputFocusClass,
    'dark:border-edge',
  );
}

function selectClassName(): string {
  return cn(selectTriggerClass, selectFieldMaxWidthClass);
}

const PROVIDER_TYPES: SearchProviderRow['type'][] = ['brave', 'tavily', 'bing', 'searxng', 'deepseek'];

function emptyProviderRow(): SearchProviderRow {
  return { clientKey: crypto.randomUUID(), type: 'brave', apiKey: '', url: '', disabled: false };
}

const webSearchFormReducer = createFormDraftReducer<WebSearchSettingsState>();

export function WebSearchSettingsPanel() {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const w = m.webSearchSettings;
  const logs = m.logs;
  const token = useGatewayStore((st) => st.conversationId);
  const hasToken = Boolean(token);

  const [formDraft, dispatchForm] = useReducer(webSearchFormReducer, { form: null, baseline: null });
  const form = formDraft.form;
  const baseline = formDraft.baseline;
  const dirtyRef = useRef(false);
  const formRef = useRef(form);
  formRef.current = form;
  const trackedParsedRef = useRef<WebSearchSettingsState | null>(null);

  const { data, error: swrError, isLoading, mutate } = useGatewayConfigSwr(hasToken);

  const parsed = useMemo(
    () =>
      data?.payload?.config !== undefined
        ? normalizeWebSearchSettingsFromConfig(data.payload.config)
        : null,
    [data],
  );

  syncFormDraftFromParsed({
    enabled: hasToken,
    parsed,
    dirty: dirtyRef.current,
    trackedParsedRef,
    dispatch: dispatchForm,
    onResetDirty: () => {
      dirtyRef.current = false;
    },
  });

  const loading = Boolean(hasToken && isLoading && data === undefined && !swrError);
  const fetchError =
    swrError instanceof Error ? swrError.message : swrError ? String(swrError) : null;

  const dirty = useMemo(() => {
    if (!form || !baseline) return false;
    return JSON.stringify(form) !== JSON.stringify(baseline);
  }, [form, baseline]);

  const update = useCallback((patch: Partial<WebSearchSettingsState>) => {
    dirtyRef.current = true;
    dispatchForm({ type: 'patch', patch });
  }, []);

  const save = useCallback(async (snapshot: WebSearchSettingsState) => {
    try {
      await patchWebSearchSettings(snapshot);
      dispatchForm({ type: 'saved', value: snapshot });
      dirtyRef.current = Boolean(
        formRef.current && JSON.stringify(formRef.current) !== JSON.stringify(snapshot),
      );
    } catch (e) {
      throw new Error(e instanceof Error ? e.message : w.saveError);
    }
  }, [w.saveError]);

  const autosave = useAutosave({ value: form, dirty, onSave: save });

  if (!hasToken) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-fg-muted">{w.needToken}</p>
      </div>
    );
  }

  if (loading) {
    return <SettingsPanelSkeleton rows={3} />;
  }

  if (!form) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-fg-muted">{fetchError ?? w.loadError}</p>
        <Button type="button" variant="secondary" onClick={() => void mutate()}>
          {logs.refresh}
        </Button>
      </div>
    );
  }

  const hasManualProvider = hasUsableManualSearchProvider(form.providers);

  return (
    <div className="flex flex-col gap-5" onBlurCapture={autosave.onBlurCapture}>
      {autosave.error ? (
        <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger-fg" role="alert">
          {autosave.error}
        </p>
      ) : null}

      <SettingsFormSection>
        <SettingsFormSectionHeader
          icon={Plug}
          title={w.sectionSearch}
          subtitle={w.sectionSearchHint}
          trailing={<AutosaveStatus status={autosave.status} error={autosave.error} />}
        />
        <div className="flex max-w-2xl flex-col gap-3">
          <div className="flex items-start gap-3 rounded-lg border border-edge bg-surface-base/55 px-4 py-3">
            <Cloud className="mt-0.5 size-5 shrink-0 text-accent" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-fg">{w.cloudProvider}</span>
                <span className={cn(
                  'rounded-full px-2 py-0.5 text-[11px] font-medium',
                  hasManualProvider
                    ? 'bg-surface-panel text-fg-muted'
                    : 'bg-accent-soft text-accent',
                )}>
                  {hasManualProvider ? w.cloudOverridden : w.cloudAutomatic}
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-fg-subtle">
                {hasManualProvider ? w.cloudOverriddenHint : w.cloudAutomaticHint}
              </p>
            </div>
          </div>
          <div className="text-xs font-medium text-fg-muted">{w.providersTitle}</div>
          {form.providers.map((row, index) => (
            <ProviderRowEditor
              key={row.clientKey ?? index}
              row={row}
              providerIndex={index}
              labels={w}
              secretLabels={secretInputLabelsFromChannels(m.providersSettings)}
              onChange={(next) => {
                const nextRows = [...form.providers];
                nextRows[index] = next;
                update({ providers: nextRows });
              }}
              onRemove={() => {
                update({ providers: form.providers.filter((_, i) => i !== index) });
              }}
            />
          ))}
          <Button
            type="button"
            variant="secondary"
            className="w-fit gap-1.5 text-sm"
            onClick={() => update({ providers: [...form.providers, emptyProviderRow()] })}
          >
            <Plus className="size-4" />
            {w.addProvider}
          </Button>
        </div>
      </SettingsFormSection>

      <SettingsFormSection>
        <SettingsFormSectionHeader icon={SlidersHorizontal} title={w.sectionPreferences} />
        <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
          <Field label={w.regionLabel} description={w.regionDesc}>
            <Select
              className={selectClassName()}
              value={form.regionMode}
              onChange={(e) =>
                update({
                  regionMode: e.target.value as WebSearchSettingsState['regionMode'],
                })
              }
            >
              <SelectOption value="auto">{w.regionAuto}</SelectOption>
              <SelectOption value="cn">{w.regionCn}</SelectOption>
              <SelectOption value="global">{w.regionGlobal}</SelectOption>
            </Select>
          </Field>
          <SettingsAdvancedSection title={w.maxResultsLabel} summary={form.maxResults}>
            <Field label={w.maxResultsLabel} description={w.maxResultsDesc}>
              <NumberInput
                type="number"
                min={1}
                max={50}
                className={inputClassName()}
                value={form.maxResults}
                onChange={(e) => update({ maxResults: Math.max(1, Math.min(50, Number(e.target.value) || 5)) })}
              />
            </Field>
          </SettingsAdvancedSection>
        </div>
      </SettingsFormSection>

      <SettingsFormSection>
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 [&::-webkit-details-marker]:hidden">
            <div className="flex min-w-0 items-center gap-2.5">
              <ShieldCheck className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-fg">{w.sectionBlocklist}</div>
                <p className="mt-0.5 text-xs text-fg-muted">{w.sectionBlocklistHint}</p>
              </div>
            </div>
            <span className="shrink-0 rounded-full bg-surface-hover px-2 py-0.5 text-xs tabular-nums text-fg-muted">
              {form.blocklistEnabled ? form.blocklistDomains.length : 0}
            </span>
          </summary>
          <div className="mt-4 flex max-w-2xl flex-col gap-4 border-t border-edge-subtle pt-4">
            <label className="flex cursor-pointer items-start gap-2.5 text-sm text-fg">
              <input
                type="checkbox"
                className="ui-checkbox mt-0.5"
                checked={form.blocklistEnabled}
                onChange={(e) => update({ blocklistEnabled: e.target.checked })}
              />
              <span>
                <span className="font-medium">{w.blocklistEnabled}</span>
                <span className="mt-0.5 block text-xs text-fg-subtle">{w.blocklistEnabledDesc}</span>
              </span>
            </label>
            {form.blocklistEnabled ? (
              <Field label={w.blocklistDomains} description={w.blocklistDomainsDesc}>
                <textarea
                  className={cn(inputClassName(), 'min-h-[6rem] font-mono text-xs')}
                  value={form.blocklistDomains.join('\n')}
                  placeholder={w.blocklistDomainsPlaceholder}
                  onChange={(e) => {
                    const domains = e.target.value.split(/\r?\n/).flatMap((line) => {
                      const v = line.trim().toLowerCase();
                      return v ? [v] : [];
                    });
                    update({ blocklistDomains: domains });
                  }}
                />
              </Field>
            ) : null}
          </div>
        </details>
      </SettingsFormSection>

    </div>
  );
}

function ProviderRowEditor({
  row,
  providerIndex,
  labels,
  secretLabels,
  onChange,
  onRemove,
}: {
  row: SearchProviderRow;
  providerIndex: number;
  labels: WebSearchSettingsMessages;
  secretLabels: SecretInputLabels;
  onChange: (r: SearchProviderRow) => void;
  onRemove: () => void;
}) {
  const reveal = useCallback(
    () => revealWebSearchApiKey(providerIndex).then((payload) => payload.apiKey ?? null),
    [providerIndex],
  );

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-surface-panel/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Select
          className={cn(selectClassName(), 'min-w-[8rem]')}
          value={row.type}
          onChange={(e) =>
            onChange({
              ...row,
              type: e.target.value as SearchProviderRow['type'],
              url: '',
              apiKey: '',
            })
          }
        >
          {PROVIDER_TYPES.map((t) => (
            <SelectOption key={t} value={t}>
              {labels.providerTypes[t]}
            </SelectOption>
          ))}
        </Select>
        <div className="flex items-center gap-2">
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-fg-muted">
            <input
              type="checkbox"
              className="ui-checkbox"
              checked={row.disabled}
              onChange={(e) => onChange({ ...row, disabled: e.target.checked })}
            />
            {labels.disabled}
          </label>
          <Button type="button" variant="ghost" className="h-8 px-2 text-fg-muted" onClick={onRemove}>
            <Trash2 className="size-4" />
          </Button>
        </div>
      </div>
      {row.type === 'searxng' || row.type === 'deepseek' ? (
        <Field label={row.type === 'deepseek' ? labels.deepseekUrlLabel : labels.urlLabel} description={row.type === 'deepseek' ? labels.deepseekUrlDesc : labels.urlDesc}>
          <input
            type="url"
            className={inputClassName()}
            value={row.url}
            placeholder={row.type === 'deepseek' ? 'https://api.deepseek.com' : 'http://localhost:8080'}
            onChange={(e) => onChange({ ...row, url: e.target.value })}
          />
        </Field>
      ) : null}
      <Field label={labels.apiKeyLabel} description={labels.apiKeyDesc}>
        <SecretInput
          value={row.apiKey}
          onChange={(apiKey) => onChange({ ...row, apiKey })}
          placeholder={labels.keyPlaceholder}
          labels={secretLabels}
          reveal={reveal}
          loadFailedLabel={labels.saveError}
          notInConfigFile={labels.keyPlaceholderMasked}
        />
      </Field>
    </div>
  );
}
