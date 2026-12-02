import { AlertCircle, CheckCircle2, Download, Loader2, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { useCallback, useMemo, useReducer, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { NumberInput } from '@/components/ui/number-input';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import { SettingsAdvancedGate } from '@/features/settings/settings-advanced-gate';
import { SettingsFormSection, SettingsFormSectionHeader } from '@/features/settings/settings-form-section';
import { SettingsPageSkeleton } from '@/features/settings/settings-loading-skeleton';
import { SettingsPageFrame, SettingsPageHeader } from '@/features/settings/settings-page-layout';
import {
  normalizeUpdateSettingsFromConfig,
  patchUpdateSettings,
  type UpdatePackageChannel,
  type UpdateSettingsState,
} from '@/features/settings/updates-config-api';
import { XOPC_ELECTRON_UPDATE_RECHECK_EVENT } from '@/features/updater/use-update-reminder';
import {
  npmUpdateRestartIsAutomatic,
  useUpdateStatus,
} from '@/features/updater/use-update-status';
import { messages } from '@/i18n/messages';
import { webBuildInfo } from '@/lib/build-info';
import { cn } from '@/lib/cn';
import { settingsInputFocusClass } from '@/lib/form-field-width';
import { uiPatchReducer } from '@/lib/settings-form-draft';
import { docsGuidePageUrl } from '@/navigation';
import { showActivity } from '@/stores/activity-store';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useSettingsModeStore } from '@/stores/settings-mode-store';

function inputClassName(): string {
  return cn(
    'w-full rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg',
    'placeholder:text-fg-subtle',
    settingsInputFocusClass,
    'dark:border-edge',
  );
}

type UpdateDraft = {
  form: UpdateSettingsState | null;
  baseline: UpdateSettingsState | null;
};

type UpdateDraftAction =
  | { type: 'reset' }
  | { type: 'sync'; value: UpdateSettingsState }
  | { type: 'set-form'; updater: (prev: UpdateSettingsState) => UpdateSettingsState }
  | { type: 'discard' }
  | { type: 'saved'; value: UpdateSettingsState };

function updateDraftReducer(state: UpdateDraft, action: UpdateDraftAction): UpdateDraft {
  switch (action.type) {
    case 'reset':
      return { form: null, baseline: null };
    case 'sync': {
      const snapshot = structuredClone(action.value);
      return { form: snapshot, baseline: structuredClone(snapshot) };
    }
    case 'set-form':
      return state.form ? { ...state, form: action.updater(state.form) } : state;
    case 'discard':
      return state.baseline ? { ...state, form: structuredClone(state.baseline) } : state;
    case 'saved': {
      const snapshot = structuredClone(action.value);
      return { form: snapshot, baseline: structuredClone(snapshot) };
    }
  }
}

type UpdatesUi = {
  saving: boolean;
  error: string | null;
  saveOk: boolean;
};

const initialUpdatesUi: UpdatesUi = {
  saving: false,
  error: null,
  saveOk: false,
};

export function UpdatesSettingsPanel() {
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const m = messages(language);
  const g = m.gatewaySettings;
  const tp = m.updatePanel;
  const settingsMode = useSettingsModeStore((s) => s.mode);
  const showAdvanced = settingsMode === 'advanced';
  const hasToken = Boolean(useGatewayStore((s) => s.conversationId));

  const {
    isElectron,
    electron,
    electronCheck,
    electronQuitAndInstall,
    checkNow,
    npm,
    runNpmUpdate,
    npmUpdateRunning,
  } = useUpdateStatus();

  const [checking, setChecking] = useState(false);
  const [checkedUpToDate, setCheckedUpToDate] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [upgradeError, setUpgradeError] = useState<string | null>(null);

  const [draft, dispatchDraft] = useReducer(updateDraftReducer, { form: null, baseline: null });
  const [ui, dispatchUi] = useReducer(uiPatchReducer<UpdatesUi>, initialUpdatesUi);
  const dirtyRef = useRef(false);
  const trackedParsedRef = useRef<UpdateSettingsState | null>(null);

  const { data, error: swrError, isLoading, mutate } = useGatewayConfigSwr(hasToken);

  const parsed = useMemo(
    () =>
      data?.payload?.config !== undefined
        ? structuredClone(normalizeUpdateSettingsFromConfig(data.payload.config))
        : null,
    [data],
  );

  if (!hasToken) {
    if (trackedParsedRef.current !== null) {
      trackedParsedRef.current = null;
      dirtyRef.current = false;
      dispatchDraft({ type: 'reset' });
    }
  } else if (parsed !== null && !dirtyRef.current && trackedParsedRef.current !== parsed) {
    trackedParsedRef.current = parsed;
    dispatchDraft({ type: 'sync', value: parsed });
    dispatchUi({ type: 'patch', patch: { saveOk: false } });
  }

  const form = draft.form;
  const baseline = draft.baseline;
  const dirty = useMemo(() => {
    if (!form || !baseline) return false;
    return JSON.stringify(form) !== JSON.stringify(baseline);
  }, [form, baseline]);

  const loading = Boolean(hasToken && isLoading && data === undefined && !swrError);
  const fetchError =
    swrError instanceof Error ? swrError.message : swrError ? String(swrError) : null;

  const updateForm = useCallback((updater: (prev: UpdateSettingsState) => UpdateSettingsState) => {
    dirtyRef.current = true;
    dispatchDraft({ type: 'set-form', updater });
    dispatchUi({ type: 'patch', patch: { saveOk: false } });
  }, []);

  const handleSave = useCallback(async () => {
    if (!form || ui.saving) return;
    dispatchUi({ type: 'patch', patch: { saving: true, error: null, saveOk: false } });
    try {
      await patchUpdateSettings(form);
      dirtyRef.current = false;
      dispatchDraft({ type: 'saved', value: form });
      dispatchUi({ type: 'patch', patch: { saveOk: true } });
    } catch (e) {
      dispatchUi({ type: 'patch', patch: { error: e instanceof Error ? e.message : g.saveError } });
    } finally {
      dispatchUi({ type: 'patch', patch: { saving: false } });
    }
  }, [form, ui.saving, g.saveError]);

  const handleDiscard = useCallback(() => {
    if (!baseline) return;
    dirtyRef.current = false;
    dispatchDraft({ type: 'discard' });
    dispatchUi({ type: 'patch', patch: { error: null, saveOk: false } });
  }, [baseline]);

  const handleCheckUpdates = useCallback(async () => {
    setCheckError(null);
    setUpgradeError(null);
    setCheckedUpToDate(false);
    if (isElectron) {
      window.dispatchEvent(new Event(XOPC_ELECTRON_UPDATE_RECHECK_EVENT));
      electronCheck();
      return;
    }
    setChecking(true);
    try {
      const ok = await checkNow();
      if (!ok) {
        setCheckError(zh ? '检查更新失败，请稍后重试。' : 'Failed to check for updates. Try again later.');
      } else {
        setCheckedUpToDate(true);
      }
    } finally {
      setChecking(false);
    }
  }, [checkNow, electronCheck, isElectron, zh]);

  const handleNpmUpgrade = useCallback(async () => {
    setUpgradeError(null);
    const result = await runNpmUpdate();
    if (result.ok) {
      showActivity({
        tone: 'success',
        title: tp.updateSuccess,
        message: npmUpdateRestartIsAutomatic(result.result)
          ? tp.updateSuccessAutoRestartDetail
          : tp.updateSuccessDetail,
        source: zh ? '软件更新' : 'Software updates',
        dedupeKey: 'system-update',
      });
      return;
    }
    const title =
      result.error === 'git-checkout'
        ? tp.updateErrorGit
        : result.error === 'busy'
          ? tp.updateErrorBusy
          : tp.updateErrorFailed;
    setUpgradeError(`${title}: ${result.message}`);
  }, [runNpmUpdate, tp, zh]);

  const currentVersion = npm?.currentVersion || webBuildInfo.version || '—';
  const electronChecking = isElectron && electron?.state === 'checking';
  const electronDownloading = isElectron && electron?.state === 'downloading';
  const electronReady = isElectron && electron?.state === 'downloaded';
  const electronError = isElectron && electron?.state === 'error';
  const electronUpToDate = isElectron && electron?.state === 'not-available';
  const npmAvailable = !isElectron && Boolean(npm?.updateAvailable && npm.latestVersion);
  const npmUpToDate = !isElectron && checkedUpToDate && npm && !npm.updateAvailable;

  return (
    <SettingsPageFrame gap="gap-6">
      <SettingsPageHeader
        title={m.settingsSections.updates}
        subtitle={g.updatesTabHint}
        docsLink={docsGuidePageUrl(language, 'update')}
        docsLabel={zh ? '更新文档' : 'Update documentation'}
      />

      {/* Section 1: Current version & live update check */}
      <SettingsFormSection>
        <SettingsFormSectionHeader
          icon={Download}
          title={zh ? '当前版本与检查' : 'Current version & check'}
          subtitle={
            isElectron
              ? (zh ? '检查并安装桌面端与内嵌服务的新版本。' : 'Check for and install desktop app updates.')
              : (zh ? '检查网关与 CLI 是否有可用的新版本。' : 'Check if a newer gateway and CLI release is available.')
          }
          trailing={
            <div className="flex flex-wrap items-center gap-2">
              {electronReady ? (
                <Button type="button" variant="primary" onClick={electronQuitAndInstall}>
                  <Download className="mr-1.5 size-3.5" aria-hidden />
                  {tp.restartToUpdate}
                </Button>
              ) : npmAvailable ? (
                <Button type="button" variant="primary" disabled={npmUpdateRunning} onClick={() => void handleNpmUpgrade()}>
                  {npmUpdateRunning ? (
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden />
                  ) : (
                    <Download className="mr-1.5 size-3.5" aria-hidden />
                  )}
                  {npmUpdateRunning ? tp.updateRunning : tp.updateNow}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="secondary"
                disabled={checking || electronChecking || electronDownloading || npmUpdateRunning}
                onClick={() => void handleCheckUpdates()}
              >
                {checking || electronChecking ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden />
                ) : (
                  <RefreshCw className="mr-1.5 size-3.5" aria-hidden />
                )}
                {zh ? '检查更新' : 'Check for updates'}
              </Button>
            </div>
          }
        />

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-panel/70 px-3.5 py-2.5 text-sm">
            <span className="text-fg-muted">{zh ? '当前版本' : 'Current version'}</span>
            <span className="font-mono text-xs font-medium text-fg">v{currentVersion}</span>
          </div>

          {electronDownloading ? (
            <div className="flex items-center gap-2 rounded-lg bg-accent-soft px-3 py-2 text-xs text-accent-fg" role="status">
              <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
              <span>
                {tp.reminderDownloading.replace('{{percent}}', String(Math.round(electron?.percent ?? 0)))}
              </span>
            </div>
          ) : null}

          {electronReady && electron?.version ? (
            <div className="flex items-center gap-2 rounded-lg bg-success-soft px-3 py-2 text-xs text-success-fg" role="status">
              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
              <span>{tp.reminderElectronReady.replace('{{version}}', electron.version)}</span>
            </div>
          ) : null}

          {npmAvailable && npm?.latestVersion ? (
            <div className="flex items-center gap-2 rounded-lg bg-accent-soft px-3 py-2 text-xs text-accent-fg" role="status">
              <Download className="size-3.5 shrink-0" aria-hidden />
              <span>{tp.reminderNpm.replace('{{version}}', npm.latestVersion)}</span>
            </div>
          ) : null}

          {electronUpToDate || npmUpToDate ? (
            <div className="flex items-center gap-2 rounded-lg bg-success-soft px-3 py-2 text-xs text-success-fg" role="status">
              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
              <span>{zh ? '当前已是最新版本。' : 'You are on the latest version.'}</span>
            </div>
          ) : null}

          {electronError ? (
            <div className="flex items-start gap-2 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-fg" role="alert">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>{electron?.message || tp.reminderElectronUpdateError}</span>
            </div>
          ) : null}

          {checkError || upgradeError ? (
            <div className="flex items-start gap-2 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-fg" role="alert">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>{upgradeError || checkError}</span>
            </div>
          ) : null}
        </div>
      </SettingsFormSection>

      {/* Section 2: Update channel & automatic policy */}
      {!hasToken ? (
        <p className="text-sm text-fg-muted">{g.needToken}</p>
      ) : loading ? (
        <SettingsPageSkeleton sections={2} />
      ) : !form ? (
        <div className="space-y-3">
          <p className="text-sm text-fg-muted">{ui.error ?? fetchError ?? g.loadError}</p>
          <Button type="button" variant="secondary" onClick={() => void mutate()}>
            {g.retry}
          </Button>
        </div>
      ) : (
        <SettingsFormSection>
          <SettingsFormSectionHeader
            icon={SlidersHorizontal}
            title={g.updateAutoSection}
            subtitle={g.updateAutoSectionHint}
            trailing={
              <div className="flex items-center gap-2">
                {ui.saveOk && !dirty ? (
                  <span className="text-xs font-medium text-success-fg" role="status">
                    {g.saved}
                  </span>
                ) : null}
                {dirty ? (
                  <>
                    <Button type="button" variant="secondary" disabled={ui.saving} onClick={handleDiscard}>
                      {g.discard}
                    </Button>
                    <Button type="button" variant="primary" disabled={ui.saving} onClick={() => void handleSave()}>
                      {ui.saving ? g.saving : g.save}
                    </Button>
                  </>
                ) : null}
              </div>
            }
          />

          {ui.error ? (
            <p className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-fg" role="alert">
              {ui.error}
            </p>
          ) : null}

          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium text-fg" htmlFor="gateway-update-channel">
                {g.updateChannel}
              </label>
              <Select
                id="gateway-update-channel"
                value={form.channel}
                onChange={(event) =>
                  updateForm((cur) => ({ ...cur, channel: event.target.value as UpdatePackageChannel }))
                }
                className={inputClassName()}
              >
                <SelectOption value="stable">{g.channelStable}</SelectOption>
                {showAdvanced || form.channel === 'beta' ? (
                  <SelectOption value="beta">{g.channelBeta}</SelectOption>
                ) : null}
                {showAdvanced || form.channel === 'dev' ? (
                  <SelectOption value="dev">{g.channelDev}</SelectOption>
                ) : null}
              </Select>
              <p className="text-xs text-fg-subtle">{g.updateChannelHint}</p>
            </div>

            <div className="space-y-3 border-t border-edge-subtle pt-4">
              <label className="flex cursor-pointer items-start gap-2.5 text-sm text-fg">
                <input
                  type="checkbox"
                  className="ui-checkbox mt-0.5"
                  checked={form.checkOnStart}
                  onChange={(event) =>
                    updateForm((cur) => ({ ...cur, checkOnStart: event.target.checked }))
                  }
                />
                <span>
                  <span className="font-medium">{g.updateCheckOnStart}</span>
                  <span className="mt-0.5 block text-xs text-fg-subtle">{g.updateCheckOnStartHint}</span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 text-sm text-fg">
                <input
                  type="checkbox"
                  className="ui-checkbox mt-0.5"
                  checked={form.autoEnabled}
                  onChange={(event) =>
                    updateForm((cur) => ({ ...cur, autoEnabled: event.target.checked }))
                  }
                />
                <span>
                  <span className="font-medium">{g.updateAutoEnabled}</span>
                  <span className="mt-0.5 block text-xs text-fg-subtle">{g.updateAutoEnabledHint}</span>
                </span>
              </label>
            </div>

            <SettingsAdvancedGate>
              <div className="grid gap-4 border-t border-edge-subtle pt-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-medium text-fg" htmlFor="update-auto-stable-delay">
                    {g.updateAutoStableDelayHours}
                  </label>
                  <NumberInput
                    id="update-auto-stable-delay"
                    type="number"
                    min={0}
                    disabled={!form.autoEnabled}
                    className={inputClassName()}
                    value={form.stableDelayHours}
                    onChange={(event) =>
                      updateForm((cur) => ({
                        ...cur,
                        stableDelayHours: Math.max(0, Math.floor(Number(event.target.value) || 0)),
                      }))
                    }
                  />
                  <p className="mt-1 text-xs text-fg-subtle">{g.updateAutoStableDelayHoursHint}</p>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-fg" htmlFor="update-auto-stable-jitter">
                    {g.updateAutoStableJitterHours}
                  </label>
                  <NumberInput
                    id="update-auto-stable-jitter"
                    type="number"
                    min={0}
                    disabled={!form.autoEnabled}
                    className={inputClassName()}
                    value={form.stableJitterHours}
                    onChange={(event) =>
                      updateForm((cur) => ({
                        ...cur,
                        stableJitterHours: Math.max(0, Math.floor(Number(event.target.value) || 0)),
                      }))
                    }
                  />
                  <p className="mt-1 text-xs text-fg-subtle">{g.updateAutoStableJitterHoursHint}</p>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-fg" htmlFor="update-auto-beta-interval">
                    {g.updateAutoBetaCheckIntervalHours}
                  </label>
                  <NumberInput
                    id="update-auto-beta-interval"
                    type="number"
                    min={0.25}
                    step={0.25}
                    disabled={!form.autoEnabled}
                    className={inputClassName()}
                    value={form.betaCheckIntervalHours}
                    onChange={(event) =>
                      updateForm((cur) => ({
                        ...cur,
                        betaCheckIntervalHours: Math.max(0.25, Number(event.target.value) || 1),
                      }))
                    }
                  />
                  <p className="mt-1 text-xs text-fg-subtle">{g.updateAutoBetaCheckIntervalHoursHint}</p>
                </div>
              </div>
            </SettingsAdvancedGate>
          </div>
        </SettingsFormSection>
      )}
    </SettingsPageFrame>
  );
}
