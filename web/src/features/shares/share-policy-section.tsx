import { useCallback, useMemo, useRef, useState } from 'react';

import { NumberInput } from '@/components/ui/number-input';
import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import {
  getRecommendedSharePolicy,
  normalizeSharePolicyFromConfig,
  patchSharePolicy,
  type SharePolicyState,
} from '@/features/shares/share-policy-api';
import { SettingsFormSection } from '@/features/settings/settings-form-section';
import { SettingsPanelSkeleton } from '@/features/settings/settings-loading-skeleton';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { settingsInputFocusClass } from '@/lib/form-field-width';
import { cn } from '@/lib/cn';
import { messages, type SharesSettingsMessages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

function inputClassName(): string {
  return cn(
    'w-full rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg',
    'placeholder:text-fg-subtle',
    settingsInputFocusClass,
    'dark:border-edge',
  );
}

type Props = {
  hasToken: boolean;
};

export function SharePolicySection({ hasToken }: Props) {
  const language = useLocaleStore((s) => s.language);
  const t = messages(language).sharesSettings;
  const { data, isLoading } = useGatewayConfigSwr(hasToken);

  const parsed = useMemo(
    () =>
      data?.payload?.config !== undefined
        ? structuredClone(normalizeSharePolicyFromConfig(data.payload.config))
        : null,
    [data],
  );

  const dirtyRef = useRef(false);
  const [localDraft, setLocalDraft] = useState<SharePolicyState | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveOk, setSaveOk] = useState(false);

  const form = localDraft ?? parsed;
  const baseline = parsed;

  const dirty = useMemo(() => {
    if (!form || !baseline) return false;
    return JSON.stringify(form) !== JSON.stringify(baseline);
  }, [form, baseline]);

  const update = useCallback((patch: Partial<SharePolicyState>) => {
    dirtyRef.current = true;
    setLocalDraft((prev) => {
      const base = prev ?? baseline;
      return base ? { ...base, ...patch } : null;
    });
  }, [baseline]);

  const save = useCallback(async () => {
    if (!form || saving) return;
    setSaving(true);
    setError(null);
    setSaveOk(false);
    try {
      await patchSharePolicy(form);
      dirtyRef.current = false;
      setLocalDraft(null);
      setSaveOk(true);
      window.setTimeout(() => setSaveOk(false), 2500);
    } catch (e) {
      setError(e instanceof Error ? e.message : t.policySaveError);
    } finally {
      setSaving(false);
    }
  }, [form, saving, t.policySaveError]);

  const discard = useCallback(() => {
    dirtyRef.current = false;
    setLocalDraft(null);
    setError(null);
    setSaveOk(false);
  }, []);

  if (!hasToken || !form) {
    if (isLoading) {
      return (
        <SettingsFormSection>
          <SettingsPanelSkeleton rows={2} />
        </SettingsFormSection>
      );
    }
    return null;
  }

  return (
    <SettingsFormSection>
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-fg">{t.policyTitle}</h2>
          <p className="mt-0.5 text-xs text-fg-muted">{t.policyHint}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {saveOk && !dirty ? <span className="text-xs font-medium text-success-fg" role="status">{t.policySaved}</span> : null}
          <Button
            type="button"
            variant="secondary"
            disabled={saving}
            onClick={() => update(getRecommendedSharePolicy())}
          >
            {t.policyUseRecommended}
          </Button>
          {dirty ? (
            <>
              <Button type="button" variant="secondary" disabled={saving} onClick={discard}>
                {t.policyDiscard}
              </Button>
              <Button type="button" variant="primary" disabled={saving} onClick={() => void save()}>
                {saving ? t.policySaving : t.policySave}
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {error ? (
        <p className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger-fg" role="alert">
          {error}
        </p>
      ) : null}
      <p className="mb-4 text-xs text-fg-subtle">{t.policyRestartHint}</p>

      <SharePolicyFields t={t} form={form} onChange={update} />
    </SettingsFormSection>
  );
}

function SharePolicyFields({
  t,
  form,
  onChange,
}: {
  t: SharesSettingsMessages;
  form: SharePolicyState;
  onChange: (patch: Partial<SharePolicyState>) => void;
}) {
  const cloudMode = isCloudModeEnabled();
  return (
    <div className="space-y-4">
      <div className="rounded-xl bg-surface-base/45 p-4">
        <div className="mb-4">
          <h3 className="text-sm font-semibold text-fg">{t.policyHostedSection}</h3>
          <p className="mt-0.5 text-xs text-fg-muted">{t.policyHostedSectionHint}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-sm font-medium text-fg" htmlFor="share-hosted-base-url">
              {t.policyHostedBaseUrl}
            </label>
            <input
              id="share-hosted-base-url"
              type="url"
              className={cn(inputClassName(), 'font-mono text-xs')}
              value={form.hostedBaseUrl}
              placeholder={t.policyHostedBaseUrlPlaceholder}
              onChange={(e) => onChange({ hostedBaseUrl: e.target.value })}
            />
            <p className="mt-1 text-xs text-fg-subtle">{t.policyHostedBaseUrlHint}</p>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-fg" htmlFor="share-hosted-auth-mode">
              {t.policyHostedAuthMode}
            </label>
            <Select
              id="share-hosted-auth-mode"
              value={form.hostedAuthMode}
              onChange={(e) =>
                onChange({ hostedAuthMode: e.target.value === 'bearer_token' ? 'bearer_token' : 'oauth' })
              }
            >
              <SelectOption value="oauth">{t.policyHostedAuthModeOAuth}</SelectOption>
              <SelectOption value="bearer_token">{t.policyHostedAuthModeBearer}</SelectOption>
            </Select>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-fg" htmlFor="share-hosted-bearer-token">
              {t.policyHostedBearerToken}
            </label>
            <input
              id="share-hosted-bearer-token"
              type="password"
              autoComplete="off"
              disabled={form.hostedAuthMode !== 'bearer_token'}
              className={cn(inputClassName(), 'font-mono text-xs disabled:opacity-60')}
              value={form.hostedBearerToken}
              onChange={(e) => onChange({ hostedBearerToken: e.target.value })}
            />
            <p className="mt-1 text-xs text-fg-subtle">{t.policyHostedBearerTokenHint}</p>
          </div>
        </div>
      </div>

      {!cloudMode ? (
        <div className="rounded-xl bg-surface-base/45 p-4">
        <div className="mb-4">
          <h3 className="text-sm font-semibold text-fg">{t.policyFileSection}</h3>
          <p className="mt-0.5 text-xs text-fg-muted">{t.policyFileSectionHint}</p>
        </div>
        <label className="mb-4 flex cursor-pointer items-center gap-2 text-sm text-fg">
          <input
            type="checkbox"
            className="ui-checkbox"
            checked={form.enabled}
            onChange={(e) => onChange({ enabled: e.target.checked })}
          />
          {t.policyEnabled}
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <NumberField
            id="share-default-ttl-hours"
            label={t.policyDefaultTtlHours}
            hint={t.policyDefaultTtlHint}
            value={form.defaultTtlHours}
            min={1}
            max={168}
            disabled={!form.enabled}
            onChange={(defaultTtlHours) => onChange({ defaultTtlHours })}
          />
          <NumberField
            id="share-max-ttl-days"
            label={t.policyMaxTtlDays}
            hint={t.policyMaxTtlHint}
            value={form.maxTtlDays}
            min={1}
            max={30}
            disabled={!form.enabled}
            onChange={(maxTtlDays) => onChange({ maxTtlDays })}
          />
          <NumberField
            id="share-max-active"
            label={t.policyMaxActiveShares}
            hint={t.policyMaxActiveSharesHint}
            value={form.maxActiveShares}
            min={1}
            max={10_000}
            disabled={!form.enabled}
            onChange={(maxActiveShares) => onChange({ maxActiveShares })}
          />
          <NumberField
            id="share-max-file-mb"
            label={t.policyMaxFileSizeMb}
            hint={t.policyMaxFileSizeHint}
            value={form.maxFileSizeMb}
            min={1}
            max={10_240}
            disabled={!form.enabled}
            onChange={(maxFileSizeMb) => onChange({ maxFileSizeMb })}
          />
          <NumberField
            id="share-directory-max-size-mb"
            label={t.policyDirectoryMaxFolderSizeMb}
            hint={t.policyDirectoryMaxFolderSizeHint}
            value={form.directoryMaxFolderSizeMb}
            min={1}
            max={10_240}
            disabled={!form.enabled}
            onChange={(directoryMaxFolderSizeMb) => onChange({ directoryMaxFolderSizeMb })}
          />
          <NumberField
            id="share-directory-max-files"
            label={t.policyDirectoryMaxFileCount}
            hint={t.policyDirectoryMaxFileCountHint}
            value={form.directoryMaxFileCount}
            min={1}
            max={100_000}
            disabled={!form.enabled}
            onChange={(directoryMaxFileCount) => onChange({ directoryMaxFileCount })}
          />
        </div>

        <MimeListField
          t={t}
          values={form.inlinePreviewMimes}
          disabled={!form.enabled}
          onChange={(inlinePreviewMimes) => onChange({ inlinePreviewMimes })}
        />
        </div>
      ) : null}

      {!cloudMode ? (
        <div className="rounded-xl bg-surface-base/45 p-4">
        <div className="mb-4">
          <h3 className="text-sm font-semibold text-fg">{t.policySiteSection}</h3>
          <p className="mt-0.5 text-xs text-fg-muted">{t.policySiteSectionHint}</p>
        </div>
        <label className="mb-4 flex cursor-pointer items-center gap-2 text-sm text-fg">
          <input
            type="checkbox"
            className="ui-checkbox"
            checked={form.siteEnabled}
            onChange={(e) => onChange({ siteEnabled: e.target.checked })}
          />
          {t.policySiteEnabled}
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <NumberField
            id="site-share-default-ttl-hours"
            label={t.policySiteDefaultTtlHours}
            hint={t.policySiteDefaultTtlHint}
            value={form.siteDefaultTtlHours}
            min={1}
            max={168}
            disabled={!form.siteEnabled}
            onChange={(siteDefaultTtlHours) => onChange({ siteDefaultTtlHours })}
          />
          <NumberField
            id="site-share-max-ttl-days"
            label={t.policySiteMaxTtlDays}
            hint={t.policySiteMaxTtlHint}
            value={form.siteMaxTtlDays}
            min={1}
            max={30}
            disabled={!form.siteEnabled}
            onChange={(siteMaxTtlDays) => onChange({ siteMaxTtlDays })}
          />
          <NumberField
            id="site-share-max-active"
            label={t.policyMaxActiveSites}
            hint={t.policyMaxActiveSitesHint}
            value={form.maxActiveSites}
            min={1}
            max={1_000}
            disabled={!form.siteEnabled}
            onChange={(maxActiveSites) => onChange({ maxActiveSites })}
          />
          <NumberField
            id="site-share-max-root-size-mb"
            label={t.policySiteMaxRootDirSizeMb}
            hint={t.policySiteMaxRootDirSizeHint}
            value={form.siteMaxRootDirSizeMb}
            min={1}
            max={10_240}
            disabled={!form.siteEnabled}
            onChange={(siteMaxRootDirSizeMb) => onChange({ siteMaxRootDirSizeMb })}
          />
          <NumberField
            id="site-share-max-files"
            label={t.policySiteMaxFileCount}
            hint={t.policySiteMaxFileCountHint}
            value={form.siteMaxFileCount}
            min={1}
            max={100_000}
            disabled={!form.siteEnabled}
            onChange={(siteMaxFileCount) => onChange({ siteMaxFileCount })}
          />
        </div>
        </div>
      ) : null}
    </div>
  );
}

function NumberField({
  id,
  label,
  hint,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-fg" htmlFor={id}>
        {label}
      </label>
      <NumberInput
        id={id}
        type="number"
        min={min}
        max={max}
        disabled={disabled}
        className={cn(inputClassName(), 'max-w-xs font-mono text-xs')}
        value={value}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(Math.max(min, Math.min(max, Math.floor(n))));
        }}
      />
      <p className="mt-1 text-xs text-fg-subtle">{hint}</p>
    </div>
  );
}

function MimeListField({
  t,
  values,
  disabled,
  onChange,
}: {
  t: SharesSettingsMessages;
  values: string[];
  disabled?: boolean;
  onChange: (values: string[]) => void;
}) {
  const language = useLocaleStore((s) => s.language);
  const [draft, setDraft] = useState('');

  const commitDraft = () => {
    const next = draft.trim();
    if (!next || values.includes(next) || values.length >= 32) return;
    onChange([...values, next]);
    setDraft('');
  };

  return (
    <div className="space-y-2 rounded-xl bg-surface-base/45 p-4">
      <div className="text-sm font-medium text-fg">{t.policyInlinePreviewMimes}</div>
      <p className="text-xs text-fg-subtle">{t.policyInlinePreviewMimesHint}</p>
      <div className="flex flex-wrap gap-1.5">
        {values.map((value) => (
          <span
            key={value}
            className="inline-flex items-center gap-1 rounded-md border border-edge bg-surface-panel px-2 py-0.5 font-mono text-xs text-fg"
          >
            {value}
            {!disabled ? (
              <button
                type="button"
                className="text-fg-muted hover:text-fg"
                aria-label={`Remove ${value}`}
                onClick={() => onChange(values.filter((x) => x !== value))}
              >
                ×
              </button>
            ) : null}
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <input
          className={cn(inputClassName(), 'min-w-0 flex-1 font-mono text-xs')}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={t.policyMimePlaceholder}
          disabled={disabled || values.length >= 32}
          autoComplete="off"
          spellCheck={false}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitDraft();
            }
          }}
        />
        <Button
          type="button"
          variant="secondary"
          className="shrink-0 px-3 text-xs"
          disabled={disabled || !draft.trim() || values.length >= 32}
          onClick={commitDraft}
        >
          {language === 'zh' ? '添加' : 'Add'}
        </Button>
      </div>
    </div>
  );
}
