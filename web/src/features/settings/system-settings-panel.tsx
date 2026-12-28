import { ExternalLink, RefreshCw, Shield } from 'lucide-react';
import { useCallback, useEffect, useReducer, useRef } from 'react';

import { uiPatchReducer } from '@/lib/settings-form-draft';

import { AppManagementSection } from '@/features/settings/app-management-section';
import { CloudSecurityBackupCard } from '@/features/settings/cloud-security-backup-card';
import { ComplianceSettingsCard } from '@/features/settings/compliance-settings-card';
import { MigrationStatusCard } from '@/features/settings/migration-status-card';
import { SettingsAdvancedSection } from '@/features/settings/settings-advanced-section';
import { SettingsFormSection } from '@/features/settings/settings-form-section';
import { SettingsPageFrame, SettingsPageHeader } from '@/features/settings/settings-page-layout';
import { settingsFormSectionClassName } from '@/features/settings/settings-form-section.utils';
import { enableDesktopNotificationsWithTest } from '@/features/electron/desktop-notifications';
import { BrowserNotificationSettings } from '@/features/notifications/browser-notification-settings';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { isElectron } from '@/lib/electron-env';
import type { StoredLanguage } from '@/lib/storage';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import type { PrivacyPaneKind, PermissionRequestResult, ShellPermissionSnapshot, SystemSettingsBehavior, TccTriState } from '@/types/electron';

async function probeRendererMicrophone(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return false;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) {
      track.stop();
    }
    return true;
  } catch {
    return false;
  }
}

function microphoneFeedback(
  result: PermissionRequestResult,
  rendererOk: boolean,
  fb: {
    granted: string;
    alreadyGranted: string;
    openedSettings: string;
    denied: string;
    rendererDenied: string;
    prompted: string;
  },
): string {
  if (result.outcome === 'opened-settings') {
    return fb.openedSettings;
  }
  if (result.status === 'granted' && rendererOk) {
    return result.outcome === 'already-granted' ? fb.alreadyGranted : fb.granted;
  }
  if (!rendererOk) {
    return fb.rendererDenied;
  }
  if (result.status === 'denied') {
    return fb.denied;
  }
  return fb.prompted;
}

function accessibilityFeedback(
  result: PermissionRequestResult,
  fb: {
    granted: string;
    alreadyGranted: string;
    openedSettings: string;
    denied: string;
  },
): string {
  if (result.outcome === 'opened-settings') {
    return fb.openedSettings;
  }
  if (result.status === 'granted') {
    return result.outcome === 'already-granted' ? fb.alreadyGranted : fb.granted;
  }
  return fb.denied;
}

function notificationFeedback(
  result: PermissionRequestResult,
  fb: {
    granted: string;
    alreadyGranted: string;
    openedSettings: string;
    denied: string;
    prompted: string;
  },
): string {
  if (result.outcome === 'opened-settings') {
    return fb.openedSettings;
  }
  if (result.status === 'granted') {
    return result.outcome === 'already-granted' ? fb.alreadyGranted : fb.granted;
  }
  if (result.status === 'denied') {
    return fb.denied;
  }
  return fb.prompted;
}

function screenFeedback(
  result: PermissionRequestResult,
  fb: {
    granted: string;
    alreadyGranted: string;
    openedSettings: string;
    denied: string;
    prompted: string;
  },
): string {
  if (result.outcome === 'opened-settings') {
    return fb.openedSettings;
  }
  if (result.status === 'granted') {
    return result.outcome === 'already-granted' ? fb.alreadyGranted : fb.granted;
  }
  if (result.status === 'denied') {
    return fb.denied;
  }
  return fb.prompted;
}

const REQUESTABLE_PERM_KEYS = new Set<keyof ShellPermissionSnapshot>([
  'microphone',
  'accessibility',
  'notifications',
  'screen',
]);

function canRequestAccess(
  key: keyof ShellPermissionSnapshot,
  status: TccTriState,
  platform: SystemSettingsBehavior['platform'],
): boolean {
  if (status === 'granted') {
    return false;
  }
  if (key === 'accessibility' && (platform === 'darwin' || platform === 'win32' || platform === 'linux')) {
    return status === 'unknown';
  }
  if (key === 'screen' && (platform === 'darwin' || platform === 'win32')) {
    return status === 'unknown';
  }
  if (REQUESTABLE_PERM_KEYS.has(key)) {
    return status === 'unknown';
  }
  return false;
}

function canOpenSettings(
  key: keyof ShellPermissionSnapshot,
  status: TccTriState,
  platform: SystemSettingsBehavior['platform'],
): boolean {
  if (key === 'accessibility') {
    return false;
  }
  if (key === 'screen' && platform === 'linux') {
    return true;
  }
  if (REQUESTABLE_PERM_KEYS.has(key)) {
    return status === 'denied';
  }
  return true;
}

const PERM_ROWS: { key: keyof ShellPermissionSnapshot; pane: PrivacyPaneKind; platforms?: Array<'darwin' | 'win32'> }[] = [
  { key: 'fullDisk', pane: 'fullDisk', platforms: ['darwin'] },
  { key: 'screen', pane: 'screen' },
  { key: 'microphone', pane: 'microphone' },
  { key: 'accessibility', pane: 'accessibility' },
  { key: 'automation', pane: 'automation' },
  { key: 'notifications', pane: 'notifications' },
  { key: 'location', pane: 'location' },
];

function visiblePermRows(platform: SystemSettingsBehavior['platform']) {
  if (platform === 'linux') {
    return PERM_ROWS;
  }
  return PERM_ROWS.filter((row) => !row.platforms || row.platforms.includes(platform));
}

function triStateFromMessages(
  lang: StoredLanguage,
  s: TccTriState,
): { label: string; className: string } {
  const m = messages(lang).systemSettings.status;
  if (s === 'granted') {
    return { label: m.granted, className: 'text-emerald-600 dark:text-emerald-400' };
  }
  if (s === 'denied') {
    return { label: m.denied, className: 'text-amber-600 dark:text-amber-400' };
  }
  return { label: m.unknown, className: 'text-fg-muted' };
}

function permUnknownHint(
  lang: StoredLanguage,
  key: keyof ShellPermissionSnapshot,
  platform: SystemSettingsBehavior['platform'],
): string | null {
  const hints = messages(lang).systemSettings.permUnknown?.[key];
  if (!hints) {
    return null;
  }
  if (platform === 'darwin' && hints.darwin) {
    return hints.darwin;
  }
  if (platform === 'win32' && hints.win32) {
    return hints.win32;
  }
  if (platform === 'linux' && hints.linux) {
    return hints.linux;
  }
  return null;
}

type SystemPanelUi = {
  behavior: SystemSettingsBehavior | null;
  perms: ShellPermissionSnapshot | null;
  loadError: string | null;
  permFeedback: string | null;
  permBusy: boolean;
  lidAwakeAction: 'toggling' | 'removing' | null;
  lidAwakeFeedback: string | null;
  refreshing: boolean;
};

const initialSystemPanelUi: SystemPanelUi = {
  behavior: null,
  perms: null,
  loadError: null,
  permFeedback: null,
  permBusy: false,
  lidAwakeAction: null,
  lidAwakeFeedback: null,
  refreshing: false,
};

export function SystemSettingsPanel() {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const t = m.systemSettings;

  const [ui, dispatch] = useReducer(uiPatchReducer<SystemPanelUi>, initialSystemPanelUi);
  const { behavior, perms, loadError, permFeedback, permBusy, lidAwakeAction, lidAwakeFeedback, refreshing } = ui;
  const lidAwakeBusy = lidAwakeAction !== null;
  const lidAwakeBusyRef = useRef(false);
  lidAwakeBusyRef.current = lidAwakeBusy;

  const api = typeof window !== 'undefined' ? window.electronAPI?.system : undefined;

  const load = useCallback(
    async (options?: { showRefreshFeedback?: boolean }) => {
      if (!api) {
        return;
      }
      dispatch({ type: 'patch', patch: { loadError: null } });
      try {
        const b = await api.getBehavior();
        const nextPerms = await api.getPermissions({ probe: options?.showRefreshFeedback });
        dispatch({
          type: 'patch',
          patch: {
            behavior: b,
            perms: nextPerms,
            ...(options?.showRefreshFeedback ? { permFeedback: t.refreshDone } : {}),
          },
        });
      } catch (e) {
        dispatch({
          type: 'patch',
          patch: {
            loadError: e instanceof Error ? e.message : String(e),
            ...(options?.showRefreshFeedback ? { permFeedback: null } : {}),
          },
        });
      }
    },
    [api, t.refreshDone],
  );

  const handleRefresh = useCallback(async () => {
    if (refreshing || permBusy) {
      return;
    }
    dispatch({ type: 'patch', patch: { refreshing: true } });
    try {
      await load({ showRefreshFeedback: true });
    } finally {
      dispatch({ type: 'patch', patch: { refreshing: false } });
    }
  }, [load, permBusy, refreshing]);

  useEffect(() => {
    const autoClearMessages = new Set([
      t.refreshDone,
      t.openSettingsDone,
      t.openSettingsFailed,
      t.desktopNotify.testShown,
    ]);
    if (!permFeedback || !autoClearMessages.has(permFeedback)) {
      return;
    }
    const timer = window.setTimeout(() => {
      dispatch({ type: 'patch', patch: { permFeedback: null } });
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [permFeedback, t.openSettingsDone, t.openSettingsFailed, t.refreshDone, t.desktopNotify.testShown]);

  useEffect(() => {
    if (!isElectron() || !api) return;
    const refresh = () => {
      if (lidAwakeBusyRef.current) return;
      void load();
    };
    void load();
    window.addEventListener('focus', refresh);
    const unsubscribe = api.onBehaviorChanged?.((next) => {
      dispatch({ type: 'patch', patch: { behavior: next } });
    });
    return () => {
      window.removeEventListener('focus', refresh);
      unsubscribe?.();
    };
  }, [api, load]);

  const cloudMode = isCloudModeEnabled();
  if (cloudMode || !isElectron() || !api) {
    return (
      <BrowserNotificationSettings
        pageTitle={cloudMode ? (language === 'zh' ? '安全与通知' : 'Security & Notifications') : undefined}
      >
        <ComplianceSettingsCard />
        <CloudSecurityBackupCard />
        {!cloudMode ? (
          <SettingsAdvancedSection
            title={t.desktopApp.title}
            summary={language === 'zh'
              ? '查看数据库升级状态与服务数据维护信息。'
              : 'Inspect database migration history and service data maintenance status.'}
          >
            <MigrationStatusCard messages={t.desktopApp.migrations} />
          </SettingsAdvancedSection>
        ) : null}
      </BrowserNotificationSettings>
    );
  }

  const patchBehavior = async (patch: {
    openAtLogin?: boolean;
    runInBackground?: boolean;
    keepAwakePreferred?: boolean;
    keepAwakeWhenLidClosedPreferred?: boolean;
    notifyEnabled?: boolean;
    notifySoundEnabled?: boolean;
  }) => {
    try {
      const { behavior: next } = await api.setBehavior(patch);
      dispatch({ type: 'patch', patch: { behavior: next } });
    } catch (e) {
      dispatch({ type: 'patch', patch: { loadError: e instanceof Error ? e.message : String(e) } });
    }
  };

  const handleLidAwakeToggle = async (checked: boolean) => {
    if (lidAwakeBusy) return;
    dispatch({ type: 'patch', patch: { lidAwakeAction: 'toggling', lidAwakeFeedback: null, loadError: null } });
    try {
      const { behavior: next } = await api.setBehavior({ keepAwakeWhenLidClosedPreferred: checked });
      dispatch({ type: 'patch', patch: { behavior: next } });
    } catch (e) {
      dispatch({ type: 'patch', patch: { loadError: e instanceof Error ? e.message : String(e) } });
    } finally {
      dispatch({ type: 'patch', patch: { lidAwakeAction: null } });
    }
  };

  const handleUninstallLidAwakeHelper = async () => {
    if (lidAwakeBusy || !api.uninstallLidAwakeHelper) return;
    dispatch({ type: 'patch', patch: { lidAwakeAction: 'removing', lidAwakeFeedback: null, loadError: null } });
    try {
      const res = await api.uninstallLidAwakeHelper();
      dispatch({
        type: 'patch',
        patch: {
          behavior: res.behavior,
          ...(res.ok ? { lidAwakeFeedback: t.toggles.keepAwakeWhenLidClosedStatus.helperRemoved } : {}),
        },
      });
    } catch (e) {
      dispatch({ type: 'patch', patch: { loadError: e instanceof Error ? e.message : String(e) } });
    } finally {
      dispatch({ type: 'patch', patch: { lidAwakeAction: null } });
    }
  };

  const handleOpenPowerSettings = async () => {
    if (!api.openPowerSettings) return;
    try {
      const res = await api.openPowerSettings();
      if (!res.ok) {
        dispatch({ type: 'patch', patch: { permFeedback: t.openSettingsFailed } });
      }
    } catch {
      dispatch({ type: 'patch', patch: { permFeedback: t.openSettingsFailed } });
    }
  };

  const handleNotifyDesktopToggle = async (checked: boolean) => {
    if (!checked) {
      await patchBehavior({ notifyEnabled: false });
      return;
    }
    dispatch({ type: 'patch', patch: { permBusy: true, permFeedback: null } });
    try {
      const result = await enableDesktopNotificationsWithTest(
        t.desktopNotify.testTitle,
        t.desktopNotify.testBody,
      );
      if (result === 'unsupported') {
        dispatch({ type: 'patch', patch: { permFeedback: t.notificationsFeedback.unsupported } });
        return;
      }
      if (result === 'denied') {
        dispatch({ type: 'patch', patch: { permFeedback: t.desktopNotify.denied } });
        return;
      }
      if (result === 'default') {
        dispatch({ type: 'patch', patch: { permFeedback: t.notificationsFeedback.default } });
        return;
      }
      await patchBehavior({ notifyEnabled: true });
      dispatch({ type: 'patch', patch: { perms: await api.getPermissions() } });
      dispatch({ type: 'patch', patch: { permFeedback: t.desktopNotify.testShown } });
    } catch (e) {
      dispatch({ type: 'patch', patch: { loadError: e instanceof Error ? e.message : String(e) } });
    } finally {
      dispatch({ type: 'patch', patch: { permBusy: false } });
    }
  };

  const openPrivacy = async (kind: PrivacyPaneKind) => {
    dispatch({ type: 'patch', patch: { permFeedback: null } });
    dispatch({ type: 'patch', patch: { loadError: null } });
    try {
      if (behavior?.platform === 'darwin' && (kind === 'accessibility' || kind === 'screen' || kind === 'fullDisk')
        && (await api.openPermissionGuide?.(kind))?.ok) return;
      const r = await api.openPrivacy(kind);
      if (!r.ok) {
        dispatch({ type: 'patch', patch: { permFeedback: t.openSettingsFailed } });
      } else {
        dispatch({ type: 'patch', patch: { permFeedback: t.openSettingsDone } });
      }
    } catch (e) {
      dispatch({ type: 'patch', patch: { loadError: e instanceof Error ? e.message : String(e) } });
    }
  };

  const requestMicrophone = async () => {
    dispatch({ type: 'patch', patch: { permBusy: true, permFeedback: null } });
    dispatch({ type: 'patch', patch: { loadError: null } });
    try {
      const result = await api.requestMicrophone();
      const rendererOk = result.outcome === 'opened-settings' || result.status === 'denied'
        ? false
        : await probeRendererMicrophone();
      dispatch({ type: 'patch', patch: { perms: await api.getPermissions() } });
      dispatch({ type: 'patch', patch: { permFeedback: microphoneFeedback(result, rendererOk, t.permFeedback) } });
    } catch (e) {
      dispatch({ type: 'patch', patch: { loadError: e instanceof Error ? e.message : String(e) } });
    } finally {
      dispatch({ type: 'patch', patch: { permBusy: false } });
    }
  };

  const requestAccessibility = async () => {
    if (!api.requestAccessibility) {
      return;
    }
    dispatch({ type: 'patch', patch: { permBusy: true, permFeedback: null } });
    dispatch({ type: 'patch', patch: { loadError: null } });
    try {
      const result = await api.requestAccessibility();
      dispatch({ type: 'patch', patch: { perms: await api.getPermissions() } });
      dispatch({ type: 'patch', patch: { permFeedback: accessibilityFeedback(result, t.accessibilityFeedback) } });
    } catch (e) {
      dispatch({ type: 'patch', patch: { loadError: e instanceof Error ? e.message : String(e) } });
    } finally {
      dispatch({ type: 'patch', patch: { permBusy: false } });
    }
  };

  const requestNotifications = async () => {
    if (!api.requestNotifications) {
      return;
    }
    dispatch({ type: 'patch', patch: { permBusy: true, permFeedback: null } });
    dispatch({ type: 'patch', patch: { loadError: null } });
    try {
      const result = await api.requestNotifications();
      dispatch({ type: 'patch', patch: { perms: await api.getPermissions() } });
      dispatch({ type: 'patch', patch: { permFeedback: notificationFeedback(result, t.notificationsFeedback) } });
    } catch (e) {
      dispatch({ type: 'patch', patch: { loadError: e instanceof Error ? e.message : String(e) } });
    } finally {
      dispatch({ type: 'patch', patch: { permBusy: false } });
    }
  };

  const requestScreen = async () => {
    if (!api.requestScreen) {
      return;
    }
    dispatch({ type: 'patch', patch: { permBusy: true, permFeedback: null } });
    dispatch({ type: 'patch', patch: { loadError: null } });
    try {
      const result = await api.requestScreen();
      dispatch({ type: 'patch', patch: { perms: await api.getPermissions() } });
      dispatch({ type: 'patch', patch: { permFeedback: screenFeedback(result, t.screenFeedback) } });
    } catch (e) {
      dispatch({ type: 'patch', patch: { loadError: e instanceof Error ? e.message : String(e) } });
    } finally {
      dispatch({ type: 'patch', patch: { permBusy: false } });
    }
  };

  const permissionsHint = (() => {
    if (!behavior) {
      return t.permissionsHint;
    }
    if (behavior.platform === 'win32') {
      return t.permissionsHintWin;
    }
    if (behavior.platform === 'linux') {
      return t.permissionsHintLinux;
    }
    if (behavior.platform === 'darwin') {
      return t.permissionsHintDarwin;
    }
    return t.permissionsHint;
  })();

  return (
    <SettingsPageFrame gap="gap-6">
      <SettingsPageHeader title={t.title} />

      {loadError ? (
        <p className="text-sm text-amber-600 dark:text-amber-400" role="alert">
          {loadError}
        </p>
      ) : null}

      {permFeedback ? (
        <p
          className={cn(
            'text-sm',
            permFeedback === t.refreshDone
              ? 'text-emerald-600 dark:text-emerald-400'
              : permFeedback === t.openSettingsDone ||
                  permFeedback === t.permFeedback.granted ||
                  permFeedback === t.permFeedback.alreadyGranted ||
                  permFeedback === t.accessibilityFeedback.granted ||
                  permFeedback === t.accessibilityFeedback.alreadyGranted ||
                  permFeedback === t.notificationsFeedback.granted ||
                  permFeedback === t.notificationsFeedback.alreadyGranted ||
                  permFeedback === t.screenFeedback.granted ||
                  permFeedback === t.screenFeedback.alreadyGranted ||
                  permFeedback === t.desktopNotify.testShown
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-fg-muted',
          )}
          role="status"
          aria-live="polite"
        >
          {permFeedback}
        </p>
      ) : null}

      <SettingsFormSection>
        <div className="mb-4 flex items-center gap-2 text-sm font-semibold text-fg">
          <Shield className="size-4 text-accent" strokeWidth={1.75} />
          {t.behaviorGroup}
        </div>
        <div className="space-y-2">
          <label className="flex items-center justify-between gap-3 rounded-xl bg-surface-hover/50 px-3 py-2.5">
            <div>
              <div className="text-sm font-medium text-fg">{m.endpointToolsSettings.deviceAccess.background}</div>
              <p className="text-xs text-fg-muted">{m.endpointToolsSettings.deviceAccess.sleep}</p>
            </div>
            <input type="checkbox" className="ui-checkbox" disabled={!behavior?.backgroundSupported}
              checked={Boolean(behavior?.runInBackground)} onChange={e => void patchBehavior({ runInBackground: e.target.checked })} />
          </label>
          <div className="flex items-center justify-between gap-3 rounded-xl bg-surface-hover/50 px-3 py-2.5 dark:bg-surface-hover/35">
            <div>
              <div className="text-sm font-medium text-fg">{t.toggles.openAtLogin}</div>
              <p className="text-xs text-fg-muted">{t.toggles.openAtLoginDesc}</p>
            </div>
            <input
              type="checkbox"
              className="ui-checkbox"
              disabled={!behavior}
              checked={Boolean(behavior?.openAtLogin)}
              onChange={(e) => {
                void patchBehavior({ openAtLogin: e.target.checked });
              }}
            />
          </div>
          <div className="flex items-center justify-between gap-3 rounded-xl bg-surface-hover/50 px-3 py-2.5 dark:bg-surface-hover/35">
            <div>
              <div className="text-sm font-medium text-fg">{t.toggles.keepAwake}</div>
              <p className="text-xs text-fg-muted">{t.toggles.keepAwakeDesc}</p>
            </div>
            <input
              type="checkbox"
              className="ui-checkbox"
              disabled={!behavior}
              checked={Boolean(behavior?.keepAwakePreferred)}
              onChange={(e) => {
                void patchBehavior({ keepAwakePreferred: e.target.checked });
              }}
            />
          </div>
          {behavior?.keepAwakeWhenLidClosedSupported ? (
            <div className="rounded-xl bg-surface-hover/50 px-3 py-2.5 dark:bg-surface-hover/35">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-fg">{t.toggles.keepAwakeWhenLidClosed}</span>
                    {behavior.keepAwakeWhenLidClosedState.reason === 'active' ? (
                      <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                        {t.toggles.keepAwakeWhenLidClosedStatus.active}
                      </span>
                    ) : null}
                    {behavior.keepAwakeWhenLidClosedState.reason === 'paused-on-battery' ? (
                      <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                        {t.toggles.keepAwakeWhenLidClosedStatus.pausedOnBattery}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-xs text-fg-muted">{t.toggles.keepAwakeWhenLidClosedDesc}</p>
                  {behavior.platform === 'darwin' &&
                  !behavior.keepAwakeWhenLidClosedState.helperInstalled &&
                  !behavior.keepAwakeWhenLidClosedPreferred ? (
                    <p className="mt-1 text-xs text-fg-muted">{t.toggles.keepAwakeWhenLidClosedMacAuthHint}</p>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {lidAwakeBusy ? (
                    <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
                      <RefreshCw className="size-3 animate-spin" />
                      {lidAwakeAction === 'removing'
                        ? t.toggles.keepAwakeWhenLidClosedStatus.removingHelper
                        : behavior.platform === 'darwin' && !behavior.keepAwakeWhenLidClosedState.helperInstalled
                          ? t.toggles.keepAwakeWhenLidClosedStatus.authorizing
                          : null}
                    </span>
                  ) : null}
                  <input
                    type="checkbox"
                    className="ui-checkbox"
                    disabled={!behavior || lidAwakeBusy}
                    checked={Boolean(behavior.keepAwakeWhenLidClosedPreferred)}
                    onChange={(e) => {
                      void handleLidAwakeToggle(e.target.checked);
                    }}
                  />
                </div>
              </div>
              {behavior.keepAwakeWhenLidClosedState.reason === 'helper-not-installed' ? (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-edge/60 pt-2">
                  <span className="text-xs text-amber-600 dark:text-amber-400">
                    {t.toggles.keepAwakeWhenLidClosedStatus.helperNotInstalled}
                  </span>
                  <button
                    type="button"
                    disabled={lidAwakeBusy}
                    className={cn(
                      'rounded-lg border border-edge bg-surface-panel px-2.5 py-1 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50',
                      interaction.press,
                    )}
                    onClick={() => void handleLidAwakeToggle(true)}
                  >
                    {t.toggles.keepAwakeWhenLidClosedStatus.reauthorize}
                  </button>
                </div>
              ) : null}
              {behavior.keepAwakeWhenLidClosedState.reason === 'auth-cancelled' ? (
                <p className="mt-1.5 text-xs text-fg-muted" role="status">
                  {t.toggles.keepAwakeWhenLidClosedStatus.authCancelled}
                </p>
              ) : null}
              {behavior.keepAwakeWhenLidClosedState.reason === 'access-denied' ? (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-edge/60 pt-2">
                  <span className="text-xs text-amber-600 dark:text-amber-400">
                    {t.toggles.keepAwakeWhenLidClosedStatus.accessDenied}
                  </span>
                  {api.openPowerSettings ? (
                    <button
                      type="button"
                      className={cn(
                        'rounded-lg border border-edge bg-surface-panel px-2.5 py-1 text-xs font-medium text-fg transition-colors hover:bg-surface-hover',
                        interaction.press,
                      )}
                      onClick={() => void handleOpenPowerSettings()}
                    >
                      {t.toggles.keepAwakeWhenLidClosedStatus.openPowerSettings}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {behavior.keepAwakeWhenLidClosedState.reason === 'helper-missing' ? (
                <p className="mt-1.5 text-xs text-amber-600 dark:text-amber-400" role="alert">
                  {t.toggles.keepAwakeWhenLidClosedStatus.helperMissing}
                </p>
              ) : null}
              {behavior.keepAwakeWhenLidClosedState.reason === 'error' ? (
                <p className="mt-1.5 text-xs text-amber-600 dark:text-amber-400" role="alert">
                  {behavior.keepAwakeWhenLidClosedState.errorMessage || t.toggles.keepAwakeWhenLidClosedStatus.error}
                </p>
              ) : null}
              {lidAwakeFeedback ? (
                <p className="mt-1.5 text-xs text-emerald-600 dark:text-emerald-400" role="status">
                  {lidAwakeFeedback}
                </p>
              ) : null}
              {behavior.platform === 'darwin' &&
              behavior.keepAwakeWhenLidClosedState.helperInstalled &&
              api.uninstallLidAwakeHelper ? (
                <div className="mt-2 flex justify-end border-t border-edge/60 pt-2">
                  <button
                    type="button"
                    disabled={lidAwakeBusy}
                    className={cn(
                      'rounded-lg border border-edge bg-surface-panel px-2.5 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50',
                      interaction.press,
                    )}
                    onClick={() => void handleUninstallLidAwakeHelper()}
                  >
                    {t.toggles.keepAwakeWhenLidClosedStatus.removeHelper}
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-3 rounded-xl bg-surface-hover/50 px-3 py-2.5 dark:bg-surface-hover/35">
            <div>
              <div className="text-sm font-medium text-fg">{t.toggles.notifyDesktop}</div>
              <p className="text-xs text-fg-muted">{t.toggles.notifyDesktopDesc}</p>
            </div>
            <input
              type="checkbox"
              className="ui-checkbox"
              disabled={!behavior || permBusy}
              checked={Boolean(behavior?.notifyEnabled)}
              onChange={(e) => {
                void handleNotifyDesktopToggle(e.target.checked);
              }}
            />
          </div>
          <div className="flex items-center justify-between gap-3 rounded-xl bg-surface-hover/50 px-3 py-2.5 dark:bg-surface-hover/35">
            <div>
              <div className="text-sm font-medium text-fg">{t.toggles.notifySound}</div>
              <p className="text-xs text-fg-muted">{t.toggles.notifySoundDesc}</p>
            </div>
            <input
              type="checkbox"
              className="ui-checkbox"
              disabled={!behavior}
              checked={Boolean(behavior?.notifySoundEnabled)}
              onChange={(e) => {
                void patchBehavior({ notifySoundEnabled: e.target.checked });
              }}
            />
          </div>
        </div>
      </SettingsFormSection>

      {behavior && perms ? (
        <section className={settingsFormSectionClassName()}>
          <div className="mb-4 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-fg">{t.permissionsTitle}</h2>
              <p className="mt-0.5 text-xs text-fg-muted">{permissionsHint}</p>
              {behavior.platform === 'darwin' && !behavior.packaged ? (
                <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">{t.permissionsHintDevDarwin}</p>
              ) : null}
            </div>
            <button
              type="button"
              disabled={refreshing || permBusy}
              aria-busy={refreshing}
              className={cn(
                'mt-2 inline-flex max-w-full items-center justify-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-3 py-1.5 text-sm font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50 sm:mt-0',
                interaction.press,
              )}
              onClick={() => void handleRefresh()}
            >
              <RefreshCw
                className={cn('size-3.5', refreshing && 'animate-spin')}
                strokeWidth={1.75}
                aria-hidden
              />
              {refreshing ? t.refreshing : t.refresh}
            </button>
          </div>
          <ul className="space-y-3">
            {visiblePermRows(behavior.platform).map(({ key, pane }) => {
              const st = triStateFromMessages(language, perms[key]);
              const permLabel = t.perm[key];
              const guided = behavior.platform === 'darwin' && api.openPermissionGuide != null
                && (key === 'accessibility' || key === 'screen' || key === 'fullDisk');
              const unknownHint =
                perms[key] === 'unknown' ? permUnknownHint(language, key, behavior.platform) : null;
              if (!permLabel) {
                return null;
              }
              return (
                <li
                  key={key}
                  className="flex flex-col gap-2 rounded-xl bg-surface-panel/70 p-3 shadow-surface sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-fg">{permLabel.title}</div>
                    <p className="mt-0.5 text-xs text-fg-muted">{permLabel.desc}</p>
                    <p className={`mt-1 text-xs font-medium ${st.className}`}>{st.label}</p>
                    {unknownHint ? (
                      <p className="mt-1 text-xs text-fg-muted">{unknownHint}</p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {key === 'notifications' && canRequestAccess(key, perms[key], behavior.platform) ? (
                      <button
                        type="button"
                        disabled={permBusy}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-lg border border-edge bg-surface-base px-2.5 py-1.5 text-xs font-medium text-fg hover:bg-surface-hover disabled:opacity-50',
                          interaction.press,
                        )}
                        onClick={() => void requestNotifications()}
                      >
                        {t.requestAccess}
                      </button>
                    ) : null}
                    {key === 'microphone' && canRequestAccess(key, perms[key], behavior.platform) ? (
                      <button
                        type="button"
                        disabled={permBusy}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-lg border border-edge bg-surface-base px-2.5 py-1.5 text-xs font-medium text-fg hover:bg-surface-hover disabled:opacity-50',
                          interaction.press,
                        )}
                        onClick={() => void requestMicrophone()}
                      >
                        {t.requestAccess}
                      </button>
                    ) : null}
                    {!guided && key === 'accessibility' &&
                    canRequestAccess(key, perms[key], behavior.platform) ? (
                      <button
                        type="button"
                        disabled={permBusy}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-lg border border-edge bg-surface-base px-2.5 py-1.5 text-xs font-medium text-fg hover:bg-surface-hover disabled:opacity-50',
                          interaction.press,
                        )}
                        onClick={() => void requestAccessibility()}
                      >
                        {t.requestAccess}
                      </button>
                    ) : null}
                    {!guided && key === 'screen' && canRequestAccess(key, perms[key], behavior.platform) ? (
                      <button
                        type="button"
                        disabled={permBusy}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-lg border border-edge bg-surface-base px-2.5 py-1.5 text-xs font-medium text-fg hover:bg-surface-hover disabled:opacity-50',
                          interaction.press,
                        )}
                        onClick={() => void requestScreen()}
                      >
                        {t.requestAccess}
                      </button>
                    ) : null}
                    {(guided ? perms[key] !== 'granted' : canOpenSettings(key, perms[key], behavior.platform)) ? (
                      <button
                        type="button"
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-lg border border-edge bg-surface-base px-2.5 py-1.5 text-xs font-medium text-fg hover:bg-surface-hover',
                          interaction.press,
                        )}
                        onClick={() => void openPrivacy(pane)}
                      >
                        {t.openSettings}
                        <ExternalLink className="size-3.5" strokeWidth={1.75} aria-hidden />
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <ComplianceSettingsCard />

      <CloudSecurityBackupCard />

      <SettingsAdvancedSection
        title={t.desktopApp.title}
        summary={language === 'zh'
          ? '查看数据库升级记录、应用数据路径、清理本地数据或卸载应用。'
          : 'Inspect database migrations, application data locations, clear local data, or uninstall.'}
      >
        <MigrationStatusCard messages={t.desktopApp.migrations} />
        <AppManagementSection api={api} messages={t.desktopApp} embedded />
      </SettingsAdvancedSection>
    </SettingsPageFrame>
  );
}
