import { ChevronRight, Minimize2, Plus, X } from 'lucide-react';
import { useCallback, useMemo, useReducer, useRef, useState } from 'react';
import useSWR from 'swr';

import { AutosaveStatus } from '@/components/ui/autosave-status';
import { Button } from '@/components/ui/button';
import { NumberInput } from '@/components/ui/number-input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  CONFIGURED_MODELS_SWR_KEY,
  fetchConfiguredModelsCached,
} from '@/features/chat/api/registry-api';
import { ModelSelector } from '@/features/chat/model/model-selector';
import { useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import {
  CompactSwitch,
  InfoHintButton,
  InlineInfoTip,
  UnitInputFrame,
} from '@/features/settings/agent-defaults/settings-compact-ui';
import {
  DEFAULT_CONTEXT_COMPACTION_CONFIG,
  normalizeContextCompactionFromConfig,
  patchContextCompactionConfig,
  type ContextCompactionConfigState,
  validateContextCompactionConfig,
} from '@/features/settings/context-compaction-config-api';
import {
  SettingsFormSection,
  SettingsFormSectionHeader,
} from '@/features/settings/settings-form-section';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { settingsInputFocusClass } from '@/lib/form-field-width';
import { interaction } from '@/lib/interaction';
import { createFormDraftReducer, syncFormDraftFromParsed } from '@/lib/settings-form-draft';
import { useAutosave } from '@/lib/use-autosave';
import { useLocaleStore } from '@/stores/locale-store';

type PresetId = 'balanced' | 'preserve' | 'early' | 'custom';

const PREVIEW_CONTEXT_WINDOW = 128_000;

const PRESET_VALUES: Record<Exclude<PresetId, 'custom'>, ContextCompactionConfigState> = {
  balanced: DEFAULT_CONTEXT_COMPACTION_CONFIG,
  preserve: {
    ...DEFAULT_CONTEXT_COMPACTION_CONFIG,
    triggerThreshold: 0.88,
    keepRecentTokens: 32_000,
    recentTurnsPreserve: 5,
    maxActiveTranscriptBytes: 4_000_000,
  },
  early: {
    ...DEFAULT_CONTEXT_COMPACTION_CONFIG,
    triggerThreshold: 0.65,
    reserveTokens: 12_000,
    minMessagesBeforeCompact: 6,
    keepRecentTokens: 12_000,
    recentTurnsPreserve: 2,
  },
};

const ADVANCED_KEYS = [
  'minMessagesBeforeCompact',
  'maxActiveTranscriptBytes',
  'summaryMaxTokens',
  'summaryChunkTokens',
  'summaryTimeoutMs',
  'summaryRetries',
  'minToolResultKeepChars',
] as const;

const formReducer = createFormDraftReducer<ContextCompactionConfigState>();

const unitInputClass = 'w-full bg-transparent px-2.5 py-1.5 text-right text-sm text-fg placeholder:text-fg-subtle outline-none tabular-nums disabled:cursor-not-allowed disabled:opacity-55';

function plainInputClassName(): string {
  return cn(
    'w-full rounded-lg border border-edge bg-surface-panel px-3 py-1.5 text-sm text-fg disabled:cursor-not-allowed disabled:opacity-55',
    settingsInputFocusClass,
  );
}

function presetComparable(state: ContextCompactionConfigState): string {
  const {
    enabled: _enabled,
    model: _model,
    postCompactionSections: _sections,
    ...rest
  } = state;
  return JSON.stringify(rest);
}

function detectPreset(state: ContextCompactionConfigState): PresetId {
  const comparable = presetComparable(state);
  for (const [id, preset] of Object.entries(PRESET_VALUES)) {
    if (comparable === presetComparable(preset)) return id as Exclude<PresetId, 'custom'>;
  }
  return 'custom';
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 1)}m`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value % 1_000 === 0 ? 0 : 1)}k`;
  return String(value);
}

function CompactNumberField({
  id,
  label,
  unit,
  hint,
  value,
  min,
  max,
  step = 1,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  unit: string;
  hint?: string;
  value: number;
  min: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-fg-muted" htmlFor={id}>
        {label}
      </label>
      <UnitInputFrame unit={unit}>
        <NumberInput
          id={id}
          type="number"
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          className={unitInputClass}
          value={value}
          onChange={(event) => {
            if (!event.target.value.trim()) return;
            const next = Number(event.target.value);
            if (Number.isFinite(next)) onChange(next);
          }}
        />
      </UnitInputFrame>
      {hint ? <p className="mt-1 text-[11px] text-fg-subtle">{hint}</p> : null}
    </div>
  );
}

export function ContextCompactionConfigSection({ hasToken }: { hasToken: boolean }) {
  const language = useLocaleStore((state) => state.language);
  const zh = language === 'zh';
  const t = messages(language).sessions.compaction;
  const { data, isLoading } = useGatewayConfigSwr(hasToken);
  const { data: configuredModels = [], isLoading: modelsLoading } = useSWR(
    hasToken ? CONFIGURED_MODELS_SWR_KEY : null,
    fetchConfiguredModelsCached,
    { revalidateOnFocus: false },
  );
  const parsed = useMemo(
    () => data?.payload?.config !== undefined
      ? normalizeContextCompactionFromConfig(data.payload.config)
      : null,
    [data],
  );
  const [draft, dispatch] = useReducer(formReducer, { form: null, baseline: null });
  const [sectionDraft, setSectionDraft] = useState('');
  const [showFormula, setShowFormula] = useState(false);
  const [tuningOpen, setTuningOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const dirtyRef = useRef(false);
  const formRef = useRef(draft.form);
  formRef.current = draft.form;
  const trackedParsedRef = useRef<ContextCompactionConfigState | null>(null);

  syncFormDraftFromParsed({
    enabled: hasToken,
    parsed,
    dirty: dirtyRef.current,
    trackedParsedRef,
    dispatch,
    onResetDirty: () => {
      dirtyRef.current = false;
    },
  });

  const form = draft.form;
  const baseline = draft.baseline;
  const dirty = Boolean(form && baseline && JSON.stringify(form) !== JSON.stringify(baseline));
  const update = useCallback((patch: Partial<ContextCompactionConfigState>) => {
    dirtyRef.current = true;
    dispatch({ type: 'patch', patch });
  }, []);

  const fieldLabel = useCallback((field: keyof ContextCompactionConfigState): string => {
    const labels: Record<keyof ContextCompactionConfigState, string> = {
      enabled: t.enabled,
      triggerThreshold: t.triggerThreshold,
      reserveTokens: t.reserveTokens,
      minMessagesBeforeCompact: t.minMessagesBeforeCompact,
      keepRecentTokens: t.keepRecentTokens,
      recentTurnsPreserve: t.recentTurnsPreserve,
      summaryMaxTokens: t.summaryMaxTokens,
      summaryChunkTokens: t.summaryChunkTokens,
      summaryTimeoutMs: t.summaryTimeoutSeconds,
      summaryRetries: t.summaryRetries,
      qualityGuard: t.qualityGuard,
      gapAudit: t.gapAudit,
      model: t.summaryModel,
      minToolResultKeepChars: t.minToolResultKeepChars,
      maxActiveTranscriptBytes: t.maxActiveTranscriptMb,
      postCompactionSections: t.postCompactionSections,
    };
    return labels[field];
  }, [t]);

  const save = useCallback(async (snapshot: ContextCompactionConfigState) => {
    try {
      await patchContextCompactionConfig(snapshot);
      dispatch({ type: 'saved', value: snapshot });
      dirtyRef.current = Boolean(
        formRef.current && JSON.stringify(formRef.current) !== JSON.stringify(snapshot),
      );
    } catch (cause) {
      throw new Error(cause instanceof Error ? cause.message : t.saveError);
    }
  }, [t.saveError]);

  const autosave = useAutosave({
    value: form,
    dirty,
    onSave: save,
    validate: (snapshot) => {
      const invalidField = validateContextCompactionConfig(snapshot);
      return invalidField ? t.invalidValue.replace('{{field}}', fieldLabel(invalidField)) : null;
    },
  });

  if (!hasToken || !form) {
    return isLoading ? (
      <SettingsFormSection>
        <div className="space-y-3" aria-busy>
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
      </SettingsFormSection>
    ) : null;
  }

  const activePreset = detectPreset(form);
  const hardLimitTokens = Math.max(0, PREVIEW_CONTEXT_WINDOW - form.reserveTokens);
  const thresholdTokens = Math.min(
    Math.floor(PREVIEW_CONTEXT_WINDOW * form.triggerThreshold),
    hardLimitTokens,
  );
  const recentTokens = Math.min(form.keepRecentTokens, thresholdTokens);
  const compactableTokens = Math.max(0, thresholdTokens - recentTokens);
  const gapTokens = Math.max(0, hardLimitTokens - thresholdTokens);

  const oldPct = (compactableTokens / PREVIEW_CONTEXT_WINDOW) * 100;
  const recentPct = (recentTokens / PREVIEW_CONTEXT_WINDOW) * 100;
  const gapPct = (gapTokens / PREVIEW_CONTEXT_WINDOW) * 100;
  const reservePct = (Math.min(form.reserveTokens, PREVIEW_CONTEXT_WINDOW) / PREVIEW_CONTEXT_WINDOW) * 100;
  const triggerPct = Math.min(100, (thresholdTokens / PREVIEW_CONTEXT_WINDOW) * 100);

  const selectedSummaryModel = form.model
    ? configuredModels.find((model) => model.id === form.model)
    : undefined;
  const summaryBudgetWarning = selectedSummaryModel?.contextWindow
    && form.summaryChunkTokens + form.summaryMaxTokens + 4_096 > selectedSummaryModel.contextWindow;
  const retentionWarning = form.keepRecentTokens + form.reserveTokens > thresholdTokens;
  const maxAttemptSeconds = Math.round((form.summaryTimeoutMs * (form.summaryRetries + 1)) / 1_000);

  const referenceDefaults = activePreset === 'custom'
    ? DEFAULT_CONTEXT_COMPACTION_CONFIG
    : PRESET_VALUES[activePreset];
  const customizedAdvancedCount = ADVANCED_KEYS.filter((key) => form[key] !== referenceDefaults[key]).length;

  const applyPreset = (presetId: Exclude<PresetId, 'custom'>) => {
    const preset = PRESET_VALUES[presetId];
    update({
      ...preset,
      ...(form.model ? { model: form.model } : { model: undefined }),
      postCompactionSections: form.postCompactionSections,
    });
  };

  const presetCards = [
    {
      id: 'early' as const,
      title: t.presetEarly,
      tag: t.presetEarlyTag,
      metrics: zh ? '65% 触发 · 留 2 轮 / 12k' : '65% · 2 turns / 12k',
      highlightTag: false,
    },
    {
      id: 'balanced' as const,
      title: t.presetBalanced,
      tag: t.presetBalancedTag,
      metrics: zh ? '80% 触发 · 留 3 轮 / 20k' : '80% · 3 turns / 20k',
      highlightTag: true,
    },
    {
      id: 'preserve' as const,
      title: t.presetPreserve,
      tag: t.presetPreserveTag,
      metrics: zh ? '88% 触发 · 留 5 轮 / 32k' : '88% · 5 turns / 32k',
      highlightTag: false,
    },
  ];

  const addSection = () => {
    const next = sectionDraft.trim();
    if (!next
      || form.postCompactionSections.includes(next)
      || form.postCompactionSections.length >= 12) return;
    update({ postCompactionSections: [...form.postCompactionSections, next] });
    setSectionDraft('');
  };

  const thresholdDisplay = Number((form.triggerThreshold * 100).toFixed(1));
  const tuningSummary = zh
    ? `${thresholdDisplay}% · 预留 ${formatTokens(form.reserveTokens)} · ${form.recentTurnsPreserve} 轮 / ${formatTokens(form.keepRecentTokens)}`
    : `${thresholdDisplay}% · ${formatTokens(form.reserveTokens)} reserve · ${form.recentTurnsPreserve}t / ${formatTokens(form.keepRecentTokens)}`;

  const advancedCountText = customizedAdvancedCount === 0
    ? t.advancedCountDefault
    : t.advancedCountCustom.replace('{{count}}', String(customizedAdvancedCount));
  const advancedSummary = `${advancedCountText} · ${t.advancedSectionsCount.replace('{{count}}', String(form.postCompactionSections.length))}`;

  return (
    <SettingsFormSection onBlurCapture={autosave.onBlurCapture} className="py-4">
      <SettingsFormSectionHeader
        icon={Minimize2}
        title={t.title}
        className="mb-3"
        titleAccessory={activePreset === 'custom' && form.enabled ? (
          <span className="rounded-full bg-surface-base px-2 py-0.5 text-[11px] font-medium text-fg-muted">
            {t.presetCustom}
          </span>
        ) : null}
        trailing={(
          <div className="flex items-center gap-3">
            <AutosaveStatus status={autosave.status} error={autosave.error} />
            <CompactSwitch
              checked={form.enabled}
              onChange={(enabled) => update({ enabled })}
              ariaLabel={t.title}
            />
          </div>
        )}
      />

      {autosave.error ? (
        <p className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-fg" role="alert">
          {autosave.error}
        </p>
      ) : null}

      {!form.enabled ? (
        <p className="rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning-fg">
          {t.disabledWarning}
        </p>
      ) : (
        <div className="space-y-3.5">
          <div className="grid gap-2 sm:grid-cols-3" role="group" aria-label={t.presetTitle}>
            {presetCards.map((preset) => {
              const selected = activePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => applyPreset(preset.id)}
                  className={cn(
                    'cursor-pointer rounded-xl border px-3.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                    selected
                      ? 'border-accent/50 bg-accent-soft text-accent-fg shadow-surface'
                      : 'border-edge-subtle bg-surface-panel/75 text-fg hover:bg-surface-hover',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">{preset.title}</span>
                    <span className={cn('text-[11px]', preset.highlightTag || selected ? 'font-medium text-accent-fg' : 'text-fg-subtle')}>
                      {preset.tag}
                    </span>
                  </div>
                  <span className="mt-1 block font-mono text-[11.5px] text-fg-muted">
                    {preset.metrics}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="rounded-xl border border-edge-subtle bg-surface-panel/75 px-3.5 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 text-fg-muted">
                <span>{t.budgetWindowExample}</span>
                <InfoHintButton
                  open={showFormula}
                  onToggle={() => setShowFormula((open) => !open)}
                  ariaLabel={t.budgetPreview}
                  controlsId="compaction-budget-formula"
                />
              </span>
              <span className="text-fg-muted">
                {t.compactionTrigger}{' '}
                <strong className="font-mono font-semibold text-fg">{formatTokens(thresholdTokens)}</strong>
              </span>
            </div>

            <InlineInfoTip id="compaction-budget-formula" open={showFormula} className="mt-2">
              {t.budgetFormula}
            </InlineInfoTip>

            <div className="relative my-3">
              <div className="flex h-2 overflow-hidden rounded-full bg-surface-active">
                <div className="h-full bg-fg-disabled/75" style={{ width: `${oldPct}%` }} />
                <div className="h-full bg-accent" style={{ width: `${recentPct}%` }} />
                <div className="h-full bg-transparent" style={{ width: `${gapPct}%` }} />
                <div className="h-full bg-fg-subtle/80" style={{ width: `${reservePct}%` }} />
              </div>
              <div
                aria-hidden
                className="pointer-events-none absolute -top-0.5 -bottom-0.5 w-0.5 -translate-x-1/2 rounded-full bg-fg"
                style={{ left: `${Math.max(1, Math.min(99, triggerPct))}%` }}
              />
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-fg-muted">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-fg-disabled/75" aria-hidden />
                {t.budgetLegendOld}
                <strong className="font-mono font-medium text-fg">{formatTokens(compactableTokens)}</strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-accent" aria-hidden />
                {t.budgetLegendRecent}
                <strong className="font-mono font-medium text-fg">
                  {formatTokens(form.keepRecentTokens)} · {zh ? `${form.recentTurnsPreserve}轮` : `${form.recentTurnsPreserve}t`}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-fg-subtle/80" aria-hidden />
                {t.budgetLegendReserve}
                <strong className="font-mono font-medium text-fg">{formatTokens(form.reserveTokens)}</strong>
              </span>
            </div>
          </div>

          {retentionWarning ? (
            <p className="rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning-fg">
              {t.retentionWarning}
            </p>
          ) : null}

          <div className="divide-y divide-edge-subtle rounded-xl border border-edge-subtle bg-surface-panel/75">
            <div className="flex flex-col gap-2 px-3.5 py-3 md:flex-row md:items-center md:justify-between md:gap-4">
              <span className="text-sm font-medium text-fg">{t.summaryModel}</span>
              <div className="flex min-w-0 items-center gap-2 md:w-72">
                <ModelSelector
                  value={form.model ?? ''}
                  disabled={!form.enabled}
                  placeholder={t.summaryModelInherited}
                  searchPlaceholder={t.summaryModelSearch}
                  noMatches={t.summaryModelNoMatches}
                  models={configuredModels}
                  modelsLoading={modelsLoading}
                  className="min-w-0 flex-1 justify-between"
                  contentAlign="start"
                  showProviderSettingsFooter
                  onChange={(model) => update({ model })}
                />
                {form.model ? (
                  <Button type="button" variant="ghost" className="h-8 shrink-0 px-2 text-xs" onClick={() => update({ model: undefined })}>
                    {t.summaryModelUseSession}
                  </Button>
                ) : null}
              </div>
            </div>

            {summaryBudgetWarning ? (
              <div className="px-3.5 py-2.5">
                <p className="rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning-fg">
                  {t.summaryBudgetWarning}
                </p>
              </div>
            ) : null}

            {/* Layer 2: Trigger & Retention */}
            <div>
              <button
                type="button"
                aria-expanded={tuningOpen}
                onClick={() => setTuningOpen((open) => !open)}
                className="flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-hover/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className="inline-flex items-center gap-1.5 text-sm font-medium text-fg">
                  <ChevronRight
                    className={cn('size-4 shrink-0 text-fg-subtle transition-transform duration-150 motion-reduce:transition-none', tuningOpen && 'rotate-90')}
                    aria-hidden
                  />
                  {t.tuningTitle}
                </span>
                <span className="truncate font-mono text-xs text-fg-subtle">{tuningSummary}</span>
              </button>

              {tuningOpen ? (
                <div className="space-y-3.5 border-t border-edge-subtle bg-surface-base/40 px-3.5 py-3.5">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <CompactNumberField
                      id="compaction-trigger-threshold"
                      label={t.triggerThreshold}
                      unit="%"
                      value={Number((form.triggerThreshold * 100).toFixed(2))}
                      min={10}
                      max={98}
                      step={0.1}
                      onChange={(value) => update({ triggerThreshold: value / 100 })}
                    />
                    <CompactNumberField
                      id="compaction-reserve-tokens"
                      label={t.reserveTokens}
                      unit="tokens"
                      value={form.reserveTokens}
                      min={1_024}
                      step={1_024}
                      onChange={(reserveTokens) => update({ reserveTokens: Math.floor(reserveTokens) })}
                    />
                    <CompactNumberField
                      id="compaction-recent-turns"
                      label={t.recentTurnsPreserve}
                      unit={zh ? '轮' : 'turns'}
                      value={form.recentTurnsPreserve}
                      min={1}
                      max={12}
                      onChange={(recentTurnsPreserve) => update({ recentTurnsPreserve: Math.floor(recentTurnsPreserve) })}
                    />
                    <CompactNumberField
                      id="compaction-keep-recent-tokens"
                      label={t.keepRecentTokens}
                      unit="tokens"
                      value={form.keepRecentTokens}
                      min={1_000}
                      step={1_000}
                      onChange={(keepRecentTokens) => update({ keepRecentTokens: Math.floor(keepRecentTokens) })}
                    />
                  </div>

                  <div className="divide-y divide-edge-subtle border-t border-edge-subtle pt-1">
                    <div className="flex items-center justify-between gap-4 py-2.5">
                      <div className="min-w-0">
                        <span className="text-xs font-medium text-fg">{t.qualityGuard}</span>
                        <span className="ml-2 text-xs text-fg-subtle">{t.qualityGuardHint}</span>
                      </div>
                      <CompactSwitch
                        size="sm"
                        checked={form.qualityGuard}
                        onChange={(qualityGuard) => update({ qualityGuard })}
                        ariaLabel={t.qualityGuard}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-4 py-2.5 last:pb-0">
                      <div className="min-w-0">
                        <span className="text-xs font-medium text-fg">{t.gapAudit}</span>
                        <span className="ml-2 text-xs text-fg-subtle">{t.gapAuditHint}</span>
                      </div>
                      <CompactSwitch
                        size="sm"
                        checked={form.gapAudit}
                        onChange={(gapAudit) => update({ gapAudit })}
                        ariaLabel={t.gapAudit}
                      />
                    </div>
                  </div>

                  {!form.qualityGuard ? (
                    <p className="rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning-fg">
                      {t.qualityGuardWarning}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* Layer 3: Advanced Execution */}
            <div>
              <button
                type="button"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((open) => !open)}
                className="flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-hover/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className="inline-flex items-center gap-1.5 text-sm font-medium text-fg">
                  <ChevronRight
                    className={cn('size-4 shrink-0 text-fg-subtle transition-transform duration-150 motion-reduce:transition-none', advancedOpen && 'rotate-90')}
                    aria-hidden
                  />
                  {t.advancedTitle}
                </span>
                <span className="truncate font-mono text-xs text-fg-subtle">{advancedSummary}</span>
              </button>

              {advancedOpen ? (
                <div className="space-y-4 border-t border-edge-subtle bg-surface-base/40 px-3.5 py-3.5">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <CompactNumberField
                      id="compaction-min-messages"
                      label={t.minMessagesBeforeCompact}
                      unit={zh ? '条' : 'msgs'}
                      value={form.minMessagesBeforeCompact}
                      min={2}
                      onChange={(minMessagesBeforeCompact) => update({ minMessagesBeforeCompact: Math.floor(minMessagesBeforeCompact) })}
                    />
                    <CompactNumberField
                      id="compaction-max-transcript-mb"
                      label={t.maxActiveTranscriptMb}
                      unit="MB"
                      value={Number((form.maxActiveTranscriptBytes / 1_000_000).toFixed(3))}
                      min={0.064}
                      step={0.1}
                      onChange={(value) => update({ maxActiveTranscriptBytes: Math.max(64_000, Math.round(value * 1_000_000)) })}
                    />
                    <CompactNumberField
                      id="compaction-summary-max-tokens"
                      label={t.summaryMaxTokens}
                      unit="tokens"
                      value={form.summaryMaxTokens}
                      min={256}
                      step={256}
                      onChange={(summaryMaxTokens) => update({ summaryMaxTokens: Math.floor(summaryMaxTokens) })}
                    />
                    <CompactNumberField
                      id="compaction-summary-chunk-tokens"
                      label={t.summaryChunkTokens}
                      unit="tokens"
                      value={form.summaryChunkTokens}
                      min={1_000}
                      step={1_000}
                      onChange={(summaryChunkTokens) => update({ summaryChunkTokens: Math.floor(summaryChunkTokens) })}
                    />
                    <CompactNumberField
                      id="compaction-summary-timeout"
                      label={t.summaryTimeoutSeconds}
                      unit={zh ? '秒' : 's'}
                      hint={zh ? `含重试最多约 ${maxAttemptSeconds} 秒` : `Up to ~${maxAttemptSeconds}s with retries`}
                      value={form.summaryTimeoutMs / 1_000}
                      min={1}
                      max={600}
                      onChange={(seconds) => update({ summaryTimeoutMs: Math.round(seconds * 1_000) })}
                    />
                    <CompactNumberField
                      id="compaction-summary-retries"
                      label={t.summaryRetries}
                      unit={zh ? '次' : 'tries'}
                      value={form.summaryRetries}
                      min={0}
                      max={5}
                      onChange={(summaryRetries) => update({ summaryRetries: Math.floor(summaryRetries) })}
                    />
                    <CompactNumberField
                      id="compaction-min-tool-result-chars"
                      label={t.minToolResultKeepChars}
                      unit={zh ? '字符' : 'chars'}
                      value={form.minToolResultKeepChars}
                      min={200}
                      step={100}
                      onChange={(minToolResultKeepChars) => update({ minToolResultKeepChars: Math.floor(minToolResultKeepChars) })}
                    />
                  </div>

                  <div className="border-t border-edge-subtle pt-3">
                    <div className="text-xs font-medium text-fg-muted">{t.postCompactionSections}</div>
                    {form.postCompactionSections.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {form.postCompactionSections.map((section) => (
                          <span
                            key={section}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-2.5 py-1 text-xs text-fg"
                          >
                            {section}
                            <button
                              type="button"
                              className={cn('cursor-pointer text-fg-muted hover:text-fg', interaction.press)}
                              aria-label={t.removeSection.replace('{{section}}', section)}
                              onClick={() => update({
                                postCompactionSections: form.postCompactionSections.filter((value) => value !== section),
                              })}
                            >
                              <X className="size-3.5" aria-hidden />
                            </button>
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-1.5 text-xs text-fg-subtle">{t.postCompactionSectionsEmpty}</p>
                    )}
                    <div className="mt-2.5 flex gap-2">
                      <input
                        className={plainInputClassName()}
                        value={sectionDraft}
                        maxLength={120}
                        disabled={form.postCompactionSections.length >= 12}
                        placeholder={t.postCompactionSectionsPlaceholder}
                        onChange={(event) => setSectionDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            addSection();
                          }
                        }}
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        className="shrink-0"
                        disabled={!sectionDraft.trim() || form.postCompactionSections.length >= 12}
                        onClick={addSection}
                      >
                        <Plus className="size-4" aria-hidden />
                        {t.addSection}
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </SettingsFormSection>
  );
}
