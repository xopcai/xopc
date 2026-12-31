import { Database } from 'lucide-react';
import { useCallback, useMemo, useReducer, useRef, useState } from 'react';

import { AutosaveStatus } from '@/components/ui/autosave-status';
import { NumberInput } from '@/components/ui/number-input';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import {
  InfoHintButton,
  InlineInfoTip,
  UnitInputFrame,
} from '@/features/settings/agent-defaults/settings-compact-ui';
import {
  normalizeSessionConfigFromConfig,
  patchSessionConfig,
  type SessionConfigState,
  type SessionDmScope,
} from '@/features/settings/session-config-api';
import { SettingsFormSection, SettingsFormSectionHeader } from '@/features/settings/settings-form-section';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { settingsInputFocusClass } from '@/lib/form-field-width';
import { createFormDraftReducer, syncFormDraftFromParsed } from '@/lib/settings-form-draft';
import { useAutosave } from '@/lib/use-autosave';
import { useLocaleStore } from '@/stores/locale-store';

const compactNumberClass = 'w-full bg-transparent px-2.5 py-1.5 text-right text-sm text-fg placeholder:text-fg-subtle outline-none tabular-nums';

function selectClassName(): string {
  return cn(
    'w-full rounded-lg border border-edge bg-surface-panel px-3 py-1.5 text-sm text-fg md:w-56',
    settingsInputFocusClass,
  );
}

const sessionFormReducer = createFormDraftReducer<SessionConfigState>();

export function SessionConfigSection({ hasToken }: { hasToken: boolean }) {
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const t = messages(language).sessions.config;
  const { data, isLoading } = useGatewayConfigSwr(hasToken);
  const parsed = useMemo(
    () => (data?.payload?.config !== undefined ? normalizeSessionConfigFromConfig(data.payload.config) : null),
    [data],
  );
  const [formDraft, dispatchForm] = useReducer(sessionFormReducer, { form: null, baseline: null });
  const [showDmInfo, setShowDmInfo] = useState(false);
  const form = formDraft.form;
  const baseline = formDraft.baseline;
  const dirtyRef = useRef(false);
  const formRef = useRef(form);
  formRef.current = form;
  const trackedParsedRef = useRef<SessionConfigState | null>(null);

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

  const dirty = Boolean(form && baseline && JSON.stringify(form) !== JSON.stringify(baseline));
  const update = useCallback((patch: Partial<SessionConfigState>) => {
    dirtyRef.current = true;
    dispatchForm({ type: 'patch', patch });
  }, []);

  const save = useCallback(async (snapshot: SessionConfigState) => {
    try {
      await patchSessionConfig(snapshot);
      dispatchForm({ type: 'saved', value: snapshot });
      dirtyRef.current = Boolean(
        formRef.current && JSON.stringify(formRef.current) !== JSON.stringify(snapshot),
      );
    } catch (cause) {
      throw new Error(cause instanceof Error ? cause.message : t.saveError);
    }
  }, [t.saveError]);

  const autosave = useAutosave({ value: form, dirty, onSave: save });

  if (!hasToken || !form) {
    return isLoading ? (
      <SettingsFormSection>
        <div className="space-y-3" aria-busy>
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
      </SettingsFormSection>
    ) : null;
  }

  return (
    <SettingsFormSection onBlurCapture={autosave.onBlurCapture} className="py-4">
      <SettingsFormSectionHeader
        icon={Database}
        title={t.title}
        className="mb-2"
        trailing={<AutosaveStatus status={autosave.status} error={autosave.error} />}
      />

      <div className="divide-y divide-edge-subtle">
        <div className="py-3 first:pt-1">
          <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between md:gap-4">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-medium text-fg">{t.dmScope}</span>
              <InfoHintButton
                open={showDmInfo}
                onToggle={() => setShowDmInfo((open) => !open)}
                ariaLabel={t.dmScope}
                controlsId="session-dm-scope-help"
              />
            </div>
            <Select
              aria-label={t.dmScope}
              className={selectClassName()}
              value={form.dmScope}
              onChange={(e) => update({ dmScope: e.target.value as SessionDmScope })}
            >
              <SelectOption value="main">{t.dmScopeMain}</SelectOption>
              <SelectOption value="per-peer">{t.dmScopePerPeer}</SelectOption>
              <SelectOption value="per-channel-peer">{t.dmScopePerChannelPeer}</SelectOption>
              <SelectOption value="per-account-channel-peer">{t.dmScopePerAccountChannelPeer}</SelectOption>
            </Select>
          </div>
          <InlineInfoTip id="session-dm-scope-help" open={showDmInfo} className="mt-2.5">
            {t.dmScopeHint}
          </InlineInfoTip>
        </div>

        <div className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between md:gap-4">
          <label htmlFor="session-prune-after-days" className="text-sm font-medium text-fg">
            {t.pruneAfterDays}
          </label>
          <UnitInputFrame unit={zh ? '天' : 'days'} className="w-full md:w-44">
            <NumberInput
              id="session-prune-after-days"
              allowEmpty
              type="number"
              min={0}
              className={compactNumberClass}
              value={form.pruneAfterDays ?? ''}
              placeholder={zh ? '不清理' : 'Never'}
              onChange={(e) => {
                const raw = e.target.value.trim();
                update({ pruneAfterDays: raw === '' ? null : Math.max(0, Math.floor(Number(raw) || 0)) });
              }}
            />
          </UnitInputFrame>
        </div>

        <div className="flex flex-col gap-2 py-3 last:pb-0 md:flex-row md:items-center md:justify-between md:gap-4">
          <label htmlFor="session-max-entries" className="text-sm font-medium text-fg">
            {t.maxEntries}
          </label>
          <UnitInputFrame unit={zh ? '条' : 'items'} className="w-full md:w-44">
            <NumberInput
              id="session-max-entries"
              allowEmpty
              type="number"
              min={1}
              className={compactNumberClass}
              value={form.maxEntries ?? ''}
              placeholder={zh ? '不限制' : 'No limit'}
              onChange={(e) => {
                const raw = e.target.value.trim();
                update({ maxEntries: raw === '' ? null : Math.max(1, Math.floor(Number(raw) || 1)) });
              }}
            />
          </UnitInputFrame>
        </div>
      </div>
    </SettingsFormSection>
  );
}
