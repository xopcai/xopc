import {
  BatteryCharging,
  Bell,
  Check,
  CheckCircle2,
  Command,
  ExternalLink,
  Folder,
  MapPin,
  Mic,
  Monitor,
  Power,
  RefreshCw,
  Sparkles,
  Sun,
  Volume2,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

import { PageTabs, type PageTabItem } from '@/components/ui/page-tabs';
import { Switch } from '@/components/ui/switch';
import { enableDesktopNotificationsWithTest } from '@/features/electron/desktop-notifications';
import { BrowserNotificationSettings } from '@/features/notifications/browser-notification-settings';
import { AppManagementSection } from '@/features/settings/app-management-section';
import { CloudSecurityBackupCard } from '@/features/settings/cloud-security-backup-card';
import { ComplianceSettingsCard } from '@/features/settings/compliance-settings-card';
import { SettingsGroup } from '@/features/settings/settings-group';
import { SettingsPanelSkeleton } from '@/features/settings/settings-loading-skeleton';
import { SettingsPageFrame, SettingsPageHeader } from '@/features/settings/settings-page-layout';
import { messages } from '@/i18n/messages';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { cn } from '@/lib/cn';
import { isElectron } from '@/lib/electron-env';
import { interaction } from '@/lib/interaction';
import type { StoredLanguage } from '@/lib/storage';
import { useLocaleStore } from '@/stores/locale-store';
import type {
  PermissionRequestResult,
  PrivacyPaneKind,
  ShellPermissionSnapshot,
  SystemSettingsBehavior,
  TccTriState,
} from '@/types/electron';

type SystemTab = 'permissions' | 'behavior' | 'data';

type PermRowDef = {
  key: keyof ShellPermissionSnapshot;
  pane: PrivacyPaneKind;
  group: 'core' | 'extra';
  icon: LucideIcon;
  platforms?: Array<'darwin' | 'win32'>;
};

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

const PERM_ROWS: readonly PermRowDef[] = [
  { key: 'fullDisk', pane: 'fullDisk', group: 'core', icon: Folder, platforms: ['darwin'] },
  { key: 'screen', pane: 'screen', group: 'core', icon: Monitor },
  { key: 'microphone', pane: 'microphone', group: 'core', icon: Mic },
  { key: 'accessibility', pane: 'accessibility', group: 'core', icon: Command },
  { key: 'notifications', pane: 'notifications', group: 'core', icon: Bell },
  { key: 'automation', pane: 'automation', group: 'extra', icon: Sparkles },
  { key: 'location', pane: 'location', group: 'extra', icon: MapPin },
];

function visiblePermRows(platform: SystemSettingsBehavior['platform']): readonly PermRowDef[] {
  if (platform === 'linux') {
    return PERM_ROWS;
  }
  return PERM_ROWS.filter((row) => !row.platforms || row.platforms.includes(platform));
}

function statusSortRank(status: TccTriState): number {
  if (status === 'denied') return 0;
  if (status === 'unknown') return 1;
  return 2;
}

function triStateFromMessages(
  lang: StoredLanguage,
  s: TccTriState,
): { label: string; pillClass: string } {
  const m = messages(lang).systemSettings.status;
  if (s === 'granted') {
    return { label: m.granted, pillClass: 'bg-success-soft text-success-fg' };
  }
  if (s === 'denied') {
    return { label: m.denied, pillClass: 'bg-warning-soft text-warning-fg' };
  }
  return { label: m.unknown, pillClass: 'bg-surface-hover text-fg-muted' };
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

function formatCheckTime(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function interpolate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(vars[k] ?? ''));
}

type RowFeedback = {
  tone: 'neutral' | 'success' | 'warning';
  text: string;
};

type SystemPanelUi = {
  behavior: SystemSettingsBehavior | null;
  perms: ShellPermissionSnapshot | null;
  loadError: string | null;
  rowFeedback: Partial<Record<keyof ShellPermissionSnapshot, RowFeedback>>;
  notifyFeedback: RowFeedback | null;
  permBusy: boolean;
  testingNotify: boolean;
  filterPending: boolean;
  lastCheckedTime: string | null;
  lidAwakeAction: 'toggling' | 'removing' | null;
  lidAwakeFeedback: RowFeedback | null;
  refreshing: boolean;
};

type SystemPanelAction =
  | { type: 'patch'; patch: Partial<SystemPanelUi> }
  | { type: 'set-row-feedback'; key: keyof ShellPermissionSnapshot; feedback: RowFeedback | null };

function systemPanelReducer(state: SystemPanelUi, action: SystemPanelAction): SystemPanelUi {
  if (action.type === 'set-row-feedback') {
    const next = { ...state.rowFeedback };
    if (action.feedback) {
      next[action.key] = action.feedback;
    } else {
      delete next[action.key];
    }
    return { ...state, rowFeedback: next };
  }
  return { ...state, ...action.patch };
}

const initialSystemPanelUi: SystemPanelUi = {
  behavior: null,
  perms: null,
  loadError: null,
  rowFeedback: {},
  notifyFeedback: null,
  permBusy: false,
  testingNotify: false,
  filterPending: false,
  lastCheckedTime: null,
  lidAwakeAction: null,
  lidAwakeFeedback: null,
  refreshing: false,
};

function parseSystemTab(raw: string | null): SystemTab {
  if (raw === 'behavior' || raw === 'data') return raw;
  return 'permissions';
}

export function SystemSettingsPanel() {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const t = m.systemSettings;
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = parseSystemTab(searchParams.get('tab'));

  const [ui, dispatch] = useReducer(systemPanelReducer, initialSystemPanelUi);
  const {
    behavior,
    perms,
    loadError,
    rowFeedback,
    notifyFeedback,
    permBusy,
    testingNotify,
    filterPending,
    lastCheckedTime,
    lidAwakeAction,
    lidAwakeFeedback,
    refreshing,
  } = ui;
  const lidAwakeBusy = lidAwakeAction !== null;
  const lidAwakeBusyRef = useRef(false);
  lidAwakeBusyRef.current = lidAwakeBusy;

  const api = typeof window !== 'undefined' ? window.electronAPI?.system : undefined;

  const selectTab = (nextTab: SystemTab) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (nextTab === 'permissions') next.delete('tab');
        else next.set('tab', nextTab);
        return next;
      },
      { replace: true },
    );
  };

  const setRowFeedback = useCallback(
    (key: keyof ShellPermissionSnapshot, feedback: RowFeedback | null) => {
      dispatch({ type: 'set-row-feedback', key, feedback });
    },
    [],
  );

  const load = useCallback(
    async (options?: { probe?: boolean }) => {
      if (!api) {
        return;
      }
      dispatch({ type: 'patch', patch: { loadError: null } });
      try {
        const [b, nextPerms] = await Promise.all([
          api.getBehavior(),
          api.getPermissions({ probe: options?.probe }),
        ]);
        dispatch({
          type: 'patch',
          patch: {
            behavior: b,
            perms: nextPerms,
            ...(options?.probe
              ? { lastCheckedTime: formatCheckTime(new Date()), rowFeedback: {} }
              : {}),
          },
        });
      } catch (e) {
        dispatch({
          type: 'patch',
          patch: {
            loadError: e instanceof Error ? e.message : String(e),
          },
        });
      }
    },
    [api],
  );

  const handleRefresh = useCallback(async () => {
    if (refreshing || permBusy) {
      return;
    }
    dispatch({ type: 'patch', patch: { refreshing: true } });
    try {
      await load({ probe: true });
    } finally {
      dispatch({ type: 'patch', patch: { refreshing: false } });
    }
  }, [load, permBusy, refreshing]);

  useEffect(() => {
    if (!notifyFeedback) return;
    const timer = window.setTimeout(() => {
      dispatch({ type: 'patch', patch: { notifyFeedback: null } });
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [notifyFeedback]);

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

  const visibleRows = useMemo(
    () => (behavior ? visiblePermRows(behavior.platform) : []),
    [behavior],
  );

  const { grantedCount, pendingCount } = useMemo(() => {
    if (!perms || visibleRows.length === 0) {
      return { grantedCount: 0, pendingCount: 0 };
    }
    const granted = visibleRows.filter((row) => perms[row.key] === 'granted').length;
    return { grantedCount: granted, pendingCount: visibleRows.length - granted };
  }, [perms, visibleRows]);

  const cloudMode = isCloudModeEnabled();
  if (cloudMode || !isElectron() || !api) {
    return (
      <BrowserNotificationSettings
        pageTitle={cloudMode ? (language === 'zh' ? '安全与通知' : 'Security & Notifications') : undefined}
      >
        <ComplianceSettingsCard />
        <CloudSecurityBackupCard />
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
          ...(res.ok
            ? { lidAwakeFeedback: { tone: 'success', text: t.toggles.keepAwakeWhenLidClosedStatus.helperRemoved } }
            : {}),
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
        dispatch({ type: 'patch', patch: { lidAwakeFeedback: { tone: 'warning', text: t.openSettingsFailed } } });
      }
    } catch {
      dispatch({ type: 'patch', patch: { lidAwakeFeedback: { tone: 'warning', text: t.openSettingsFailed } } });
    }
  };

  const handleNotifyDesktopToggle = async (checked: boolean) => {
    if (!checked) {
      dispatch({ type: 'patch', patch: { notifyFeedback: null } });
      await patchBehavior({ notifyEnabled: false });
      return;
    }
    dispatch({ type: 'patch', patch: { permBusy: true, notifyFeedback: null } });
    try {
      const result = await enableDesktopNotificationsWithTest(
        t.desktopNotify.testTitle,
        t.desktopNotify.testBody,
      );
      if (result === 'unsupported') {
        dispatch({
          type: 'patch',
          patch: { notifyFeedback: { tone: 'warning', text: t.notificationsFeedback.unsupported } },
        });
        return;
      }
      if (result === 'denied') {
        dispatch({
          type: 'patch',
          patch: { notifyFeedback: { tone: 'warning', text: t.desktopNotify.denied } },
        });
        return;
      }
      if (result === 'default') {
        dispatch({
          type: 'patch',
          patch: { notifyFeedback: { tone: 'neutral', text: t.notificationsFeedback.default } },
        });
        return;
      }
      const [nextBehavior, nextPerms] = await Promise.all([
        api.getBehavior(),
        api.getPermissions(),
      ]);
      dispatch({
        type: 'patch',
        patch: {
          behavior: nextBehavior,
          perms: nextPerms,
          notifyFeedback: { tone: 'success', text: t.desktopNotify.testShown },
        },
      });
    } catch (e) {
      dispatch({ type: 'patch', patch: { loadError: e instanceof Error ? e.message : String(e) } });
    } finally {
      dispatch({ type: 'patch', patch: { permBusy: false } });
    }
  };

  const handleSendTestNotification = async () => {
    if (testingNotify || !behavior?.notifyEnabled) return;
    dispatch({ type: 'patch', patch: { testingNotify: true, notifyFeedback: null } });
    try {
      const res = await api.showEndpointNotification({
        title: t.desktopNotify.testTitle,
        body: t.desktopNotify.testBody,
      });
      dispatch({
        type: 'patch',
        patch: {
          notifyFeedback: res.ok
            ? { tone: 'success', text: t.desktopNotify.testShown }
            : { tone: 'warning', text: t.desktopNotify.testFailed },
        },
      });
    } catch {
      dispatch({
        type: 'patch',
        patch: { notifyFeedback: { tone: 'warning', text: t.desktopNotify.testFailed } },
      });
    } finally {
      dispatch({ type: 'patch', patch: { testingNotify: false } });
    }
  };

  const openPrivacy = async (key: keyof ShellPermissionSnapshot, kind: PrivacyPaneKind) => {
    dispatch({ type: 'patch', patch: { loadError: null } });
    try {
      if (
        behavior?.platform === 'darwin' &&
        (kind === 'accessibility' || kind === 'screen' || kind === 'fullDisk') &&
        (await api.openPermissionGuide?.(kind))?.ok
      ) {
        return;
      }
      const r = await api.openPrivacy(kind);
      setRowFeedback(
        key,
        r.ok
          ? { tone: 'neutral', text: t.openSettingsDone }
          : { tone: 'warning', text: t.openSettingsFailed },
      );
    } catch (e) {
      dispatch({ type: 'patch', patch: { loadError: e instanceof Error ? e.message : String(e) } });
    }
  };

  const requestPermission = async (key: 'microphone' | 'accessibility' | 'notifications' | 'screen') => {
    dispatch({ type: 'patch', patch: { permBusy: true, loadError: null } });
    try {
      let feedback: RowFeedback | null = null;
      if (key === 'microphone') {
        const result = await api.requestMicrophone();
        const rendererOk =
          result.outcome === 'opened-settings' || result.status === 'denied'
            ? false
            : await probeRendererMicrophone();
        feedback = {
          tone: result.status === 'granted' && rendererOk ? 'success' : 'neutral',
          text: microphoneFeedback(result, rendererOk, t.permFeedback),
        };
      } else if (key === 'accessibility' && api.requestAccessibility) {
        const result = await api.requestAccessibility();
        feedback = {
          tone: result.status === 'granted' ? 'success' : 'neutral',
          text: accessibilityFeedback(result, t.accessibilityFeedback),
        };
      } else if (key === 'notifications' && api.requestNotifications) {
        const result = await api.requestNotifications();
        feedback = {
          tone: result.status === 'granted' ? 'success' : 'neutral',
          text: notificationFeedback(result, t.notificationsFeedback),
        };
      } else if (key === 'screen' && api.requestScreen) {
        const result = await api.requestScreen();
        feedback = {
          tone: result.status === 'granted' ? 'success' : 'neutral',
          text: screenFeedback(result, t.screenFeedback),
        };
      } else {
        return;
      }

      const nextPerms = await api.getPermissions();
      dispatch({ type: 'patch', patch: { perms: nextPerms } });
      if (feedback) {
        setRowFeedback(key, feedback);
      }
    } catch (e) {
      dispatch({ type: 'patch', patch: { loadError: e instanceof Error ? e.message : String(e) } });
    } finally {
      dispatch({ type: 'patch', patch: { permBusy: false } });
    }
  };

  const permissionsHint = (() => {
    if (!behavior) return t.permissionsHint;
    if (behavior.platform === 'win32') return t.permissionsHintWin;
    if (behavior.platform === 'linux') return t.permissionsHintLinux;
    if (behavior.platform === 'darwin') return t.permissionsHintDarwin;
    return t.permissionsHint;
  })();

  const tabs: readonly PageTabItem<SystemTab>[] = [
    {
      id: 'permissions',
      label: t.tabs.permissions,
      count: perms && pendingCount > 0 ? pendingCount : undefined,
    },
    { id: 'behavior', label: t.tabs.behavior },
    { id: 'data', label: t.tabs.data },
  ];

  const renderPermissionRow = (row: PermRowDef) => {
    if (!behavior || !perms) return null;
    const { key, pane, icon: Icon } = row;
    const status = perms[key];
    const st = triStateFromMessages(language, status);
    const permLabel = t.perm[key];
    const permTag = t.permTags[key];
    if (!permLabel) return null;

    const guided =
      behavior.platform === 'darwin' &&
      api.openPermissionGuide != null &&
      (key === 'accessibility' || key === 'screen' || key === 'fullDisk');
    const unknownHint = status === 'unknown' ? permUnknownHint(language, key, behavior.platform) : null;
    const inlineFeedback = rowFeedback[key];
    const isGranted = status === 'granted';
    const isDenied = status === 'denied';

    const requestableKey: 'microphone' | 'accessibility' | 'notifications' | 'screen' | null =
      key === 'notifications' && canRequestAccess(key, status, behavior.platform)
        ? 'notifications'
        : key === 'microphone' && canRequestAccess(key, status, behavior.platform)
          ? 'microphone'
          : !guided && key === 'accessibility' && canRequestAccess(key, status, behavior.platform)
            ? 'accessibility'
            : !guided && key === 'screen' && canRequestAccess(key, status, behavior.platform)
              ? 'screen'
              : null;
    const showOpenSettings = guided
      ? status !== 'granted'
      : canOpenSettings(key, status, behavior.platform);

    const subText = inlineFeedback?.text ?? unknownHint;
    const subTone = inlineFeedback?.tone ?? 'neutral';

    return (
      <div key={key} className="overflow-hidden">
        <div className="flex flex-col gap-2.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <span
              className={cn(
                'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg',
                isDenied ? 'bg-warning-soft text-warning-fg' : 'bg-surface-panel text-fg-muted',
              )}
              aria-hidden
            >
              <Icon className="size-4" strokeWidth={1.75} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-fg">{permLabel.title}</span>
                {permTag ? (
                  <span className="rounded-md bg-surface-panel px-1.5 py-0.5 text-[11px] font-medium text-fg-subtle">
                    {permTag}
                  </span>
                ) : null}
              </div>
              <p className="mt-0.5 text-xs leading-5 text-fg-muted">{permLabel.desc}</p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2 pl-11 sm:pl-0">
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium',
                st.pillClass,
              )}
            >
              {isGranted ? <Check className="size-3" strokeWidth={2.25} aria-hidden /> : null}
              {st.label}
            </span>

            {requestableKey ? (
              <button
                type="button"
                disabled={permBusy}
                className={cn(
                  'inline-flex items-center gap-1 rounded-lg border border-edge bg-surface-panel px-2.5 py-1 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50',
                  interaction.press,
                )}
                onClick={() => void requestPermission(requestableKey)}
              >
                {t.requestAccess}
              </button>
            ) : null}
            {showOpenSettings ? (
              <button
                type="button"
                className={cn(
                  'inline-flex items-center gap-1 rounded-lg border border-edge bg-surface-panel px-2.5 py-1 text-xs font-medium text-fg transition-colors hover:bg-surface-hover',
                  interaction.press,
                )}
                onClick={() => void openPrivacy(key, pane)}
              >
                {t.openSettings}
                <ExternalLink className="size-3" strokeWidth={1.75} aria-hidden />
              </button>
            ) : null}
          </div>
        </div>

        {subText ? (
          <div
            className={cn(
              'border-t border-edge-subtle bg-surface-grouped/75 px-4 py-2 text-xs sm:pl-[3.75rem] sm:pr-5',
              subTone === 'success'
                ? 'text-success-fg'
                : subTone === 'warning'
                  ? 'text-warning-fg'
                  : 'text-fg-muted',
            )}
            role={inlineFeedback ? 'status' : undefined}
            aria-live={inlineFeedback ? 'polite' : undefined}
          >
            {subText}
          </div>
        ) : null}
      </div>
    );
  };

  const renderPermissionsTab = () => {
    if (!behavior || !perms) {
      return <SettingsPanelSkeleton rows={5} />;
    }

    const coreAll = visibleRows.filter((r) => r.group === 'core');
    const extraAll = visibleRows.filter((r) => r.group === 'extra');
    const coreGranted = coreAll.filter((r) => perms[r.key] === 'granted').length;
    const extraGranted = extraAll.filter((r) => perms[r.key] === 'granted').length;

    const coreFiltered = coreAll
      .filter((r) => !filterPending || perms[r.key] !== 'granted')
      .sort((a, b) => statusSortRank(perms[a.key]) - statusSortRank(perms[b.key]));
    const extraFiltered = extraAll
      .filter((r) => !filterPending || perms[r.key] !== 'granted')
      .sort((a, b) => statusSortRank(perms[a.key]) - statusSortRank(perms[b.key]));

    const lastCheckedLabel = lastCheckedTime
      ? interpolate(t.health.lastCheckedAt, { time: lastCheckedTime })
      : t.health.lastCheckedJustNow;

    return (
      <div className="flex flex-col gap-6">
        {/* Health summary bar */}
        <SettingsGroup>
          <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <span
              className={cn(
                'mt-1.5 size-2.5 shrink-0 rounded-full ring-4',
                pendingCount === 0
                  ? 'bg-success-solid ring-success-soft'
                  : 'bg-warning-solid ring-warning-soft',
              )}
              aria-hidden
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-fg">
                  {interpolate(t.health.summary, { granted: grantedCount, total: visibleRows.length })}
                </span>
                <span className="text-xs text-fg-subtle">{lastCheckedLabel}</span>
              </div>
              <p className="mt-0.5 text-xs leading-5 text-fg-muted">
                {pendingCount === 0
                  ? t.health.allReady
                  : interpolate(t.health.pendingHint, { count: pendingCount })}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={filterPending}
              onClick={() => dispatch({ type: 'patch', patch: { filterPending: !filterPending } })}
              className={cn(
                'rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2',
                interaction.press,
                filterPending
                  ? 'border-transparent bg-accent-soft text-accent-fg'
                  : 'border-edge bg-surface-panel text-fg-muted hover:bg-surface-hover hover:text-fg',
              )}
            >
              {t.health.filterPending}
            </button>
            <button
              type="button"
              disabled={refreshing || permBusy}
              aria-busy={refreshing}
              className={cn(
                'inline-flex items-center justify-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2',
                interaction.press,
              )}
              onClick={() => void handleRefresh()}
            >
              <RefreshCw
                className={cn('size-3.5', refreshing && 'animate-spin motion-reduce:animate-none')}
                strokeWidth={1.75}
                aria-hidden
              />
              {refreshing ? t.refreshing : t.refresh}
            </button>
          </div>
          </div>
        </SettingsGroup>

        {behavior.platform === 'darwin' && !behavior.packaged ? (
          <div
            role="note"
            className="rounded-xl bg-warning-soft px-4 py-2.5 text-xs leading-5 text-warning-fg"
          >
            {t.permissionsHintDevDarwin}
          </div>
        ) : null}

        {coreFiltered.length > 0 ? (
          <SettingsGroup
            title={t.permGroups.core}
            headerTrailing={interpolate(t.permGroups.count, {
              granted: coreGranted,
              total: coreAll.length,
            })}
          >
            {coreFiltered.map(renderPermissionRow)}
          </SettingsGroup>
        ) : null}

        {extraFiltered.length > 0 ? (
          <SettingsGroup
            title={t.permGroups.extra}
            headerTrailing={interpolate(t.permGroups.count, {
              granted: extraGranted,
              total: extraAll.length,
            })}
          >
            {extraFiltered.map(renderPermissionRow)}
          </SettingsGroup>
        ) : null}

        {coreFiltered.length > 0 || extraFiltered.length > 0 ? (
          <p className="-mt-3 px-1 text-xs leading-5 text-fg-subtle">{permissionsHint}</p>
        ) : null}

        {coreFiltered.length === 0 && extraFiltered.length === 0 ? (
          <SettingsGroup>
            <div className="flex flex-col items-center px-6 py-10 text-center">
              <CheckCircle2 className="size-8 text-success-solid" strokeWidth={1.5} aria-hidden />
              <p className="mt-3 text-sm font-semibold text-fg">{t.health.emptyTitle}</p>
              <p className="mt-1 text-xs text-fg-muted">{t.health.emptyDesc}</p>
            </div>
          </SettingsGroup>
        ) : null}
      </div>
    );
  };

  const renderLidAwakeSubbar = () => {
    if (!behavior || !behavior.keepAwakeWhenLidClosedSupported) return null;
    const lidState = behavior.keepAwakeWhenLidClosedState;
    const statusCopy = t.toggles.keepAwakeWhenLidClosedStatus;

    let text: string | null = null;
    let tone: 'neutral' | 'success' | 'warning' = 'neutral';
    let isAlert = false;

    if (lidAwakeFeedback) {
      text = lidAwakeFeedback.text;
      tone = lidAwakeFeedback.tone;
      isAlert = lidAwakeFeedback.tone === 'warning';
    } else if (lidState.reason === 'helper-not-installed') {
      text = statusCopy.helperNotInstalled;
      tone = 'warning';
    } else if (lidState.reason === 'auth-cancelled') {
      text = statusCopy.authCancelled;
    } else if (lidState.reason === 'access-denied') {
      text = statusCopy.accessDenied;
      tone = 'warning';
    } else if (lidState.reason === 'helper-missing') {
      text = statusCopy.helperMissing;
      tone = 'warning';
      isAlert = true;
    } else if (lidState.reason === 'error') {
      text = lidState.errorMessage || statusCopy.error;
      tone = 'warning';
      isAlert = true;
    } else if (lidState.reason === 'paused-on-battery') {
      text = statusCopy.pausedOnBatteryDetail;
    } else if (lidState.reason === 'active') {
      text = statusCopy.helperRunning;
    } else if (behavior.platform === 'darwin') {
      text = lidState.helperInstalled
        ? statusCopy.helperReady
        : t.toggles.keepAwakeWhenLidClosedMacAuthHint;
    }

    const showReauthorize = lidState.reason === 'helper-not-installed';
    const showOpenPower = lidState.reason === 'access-denied' && Boolean(api.openPowerSettings);
    const showRemoveHelper =
      behavior.platform === 'darwin' &&
      lidState.helperInstalled &&
      Boolean(api.uninstallLidAwakeHelper);

    if (!text && !showReauthorize && !showOpenPower && !showRemoveHelper) {
      return null;
    }

    return (
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-edge-subtle bg-surface-grouped/75 px-4 py-2.5 sm:pl-[3.75rem] sm:pr-5">
        {text ? (
          <span
            className={cn(
              'text-xs leading-5',
              tone === 'success'
                ? 'text-success-fg'
                : tone === 'warning'
                  ? 'text-warning-fg'
                  : 'text-fg-muted',
            )}
            role={isAlert ? 'alert' : 'status'}
          >
            {text}
          </span>
        ) : (
          <span />
        )}
        <div className="flex shrink-0 items-center gap-2">
          {showReauthorize ? (
            <button
              type="button"
              disabled={lidAwakeBusy}
              className={cn(
                'rounded-lg border border-edge bg-surface-panel px-2.5 py-1 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50',
                interaction.press,
              )}
              onClick={() => void handleLidAwakeToggle(true)}
            >
              {statusCopy.reauthorize}
            </button>
          ) : null}
          {showOpenPower ? (
            <button
              type="button"
              className={cn(
                'rounded-lg border border-edge bg-surface-panel px-2.5 py-1 text-xs font-medium text-fg transition-colors hover:bg-surface-hover',
                interaction.press,
              )}
              onClick={() => void handleOpenPowerSettings()}
            >
              {statusCopy.openPowerSettings}
            </button>
          ) : null}
          {showRemoveHelper ? (
            <button
              type="button"
              disabled={lidAwakeBusy}
              className={cn(
                'rounded-lg px-2 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50',
                interaction.press,
              )}
              onClick={() => void handleUninstallLidAwakeHelper()}
            >
              {statusCopy.removeHelper}
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  const renderBehaviorTab = () => {
    if (!behavior) {
      return <SettingsPanelSkeleton rows={5} />;
    }

    const notifyEnabled = Boolean(behavior.notifyEnabled);
    const soundDisabled = !notifyEnabled;

    return (
      <div className="flex flex-col gap-6">
        <SettingsGroup title={t.behaviorGroups.startup}>
          <label
            className={cn(
              'flex min-h-14 items-center justify-between gap-4 px-4 py-3.5 transition-colors sm:px-5',
              behavior.backgroundSupported
                ? 'cursor-pointer hover:bg-surface-hover/55'
                : 'cursor-not-allowed opacity-60',
            )}
          >
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-panel text-fg-muted" aria-hidden>
                <Monitor className="size-4" strokeWidth={1.75} />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-medium text-fg">{m.endpointToolsSettings.deviceAccess.background}</div>
                <p className="mt-0.5 text-xs leading-5 text-fg-muted">{m.endpointToolsSettings.deviceAccess.sleep}</p>
              </div>
            </div>
            <Switch
              disabled={!behavior.backgroundSupported}
              checked={Boolean(behavior.runInBackground)}
              onChange={(e) => void patchBehavior({ runInBackground: e.target.checked })}
            />
          </label>

          <label className="flex min-h-14 cursor-pointer items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-surface-hover/55 sm:px-5">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-panel text-fg-muted" aria-hidden>
                <Power className="size-4" strokeWidth={1.75} />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-medium text-fg">{t.toggles.openAtLogin}</div>
                <p className="mt-0.5 text-xs leading-5 text-fg-muted">{t.toggles.openAtLoginDesc}</p>
              </div>
            </div>
            <Switch
              checked={Boolean(behavior.openAtLogin)}
              onChange={(e) => void patchBehavior({ openAtLogin: e.target.checked })}
            />
          </label>
        </SettingsGroup>

        <SettingsGroup title={t.behaviorGroups.power}>
          <label className="flex min-h-14 cursor-pointer items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-surface-hover/55 sm:px-5">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-panel text-fg-muted" aria-hidden>
                <Sun className="size-4" strokeWidth={1.75} />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-medium text-fg">{t.toggles.keepAwake}</div>
                <p className="mt-0.5 text-xs leading-5 text-fg-muted">{t.toggles.keepAwakeDesc}</p>
              </div>
            </div>
            <Switch
              checked={Boolean(behavior.keepAwakePreferred)}
              onChange={(e) => void patchBehavior({ keepAwakePreferred: e.target.checked })}
            />
          </label>

          {behavior.keepAwakeWhenLidClosedSupported ? (
            <div className="overflow-hidden">
              <label
                className={cn(
                  'flex min-h-14 items-center justify-between gap-4 px-4 py-3.5 transition-colors sm:px-5',
                  lidAwakeBusy ? 'cursor-wait' : 'cursor-pointer hover:bg-surface-hover/55',
                )}
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-panel text-fg-muted" aria-hidden>
                    <BatteryCharging className="size-4" strokeWidth={1.75} />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-fg">{t.toggles.keepAwakeWhenLidClosed}</span>
                      {behavior.keepAwakeWhenLidClosedState.reason === 'active' ? (
                        <span className="rounded-full bg-success-soft px-2 py-0.5 text-[11px] font-medium text-success-fg">
                          {t.toggles.keepAwakeWhenLidClosedStatus.active}
                        </span>
                      ) : null}
                      {behavior.keepAwakeWhenLidClosedState.reason === 'paused-on-battery' ? (
                        <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning-fg">
                          {t.toggles.keepAwakeWhenLidClosedStatus.pausedOnBattery}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-xs leading-5 text-fg-muted">{t.toggles.keepAwakeWhenLidClosedDesc}</p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {lidAwakeBusy ? (
                    <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
                      <RefreshCw className="size-3 animate-spin motion-reduce:animate-none" aria-hidden />
                      {lidAwakeAction === 'removing'
                        ? t.toggles.keepAwakeWhenLidClosedStatus.removingHelper
                        : behavior.platform === 'darwin' && !behavior.keepAwakeWhenLidClosedState.helperInstalled
                          ? t.toggles.keepAwakeWhenLidClosedStatus.authorizing
                          : null}
                    </span>
                  ) : null}
                  <Switch
                    disabled={lidAwakeBusy}
                    checked={Boolean(behavior.keepAwakeWhenLidClosedPreferred)}
                    onChange={(e) => void handleLidAwakeToggle(e.target.checked)}
                  />
                </div>
              </label>
              {renderLidAwakeSubbar()}
            </div>
          ) : null}
        </SettingsGroup>

        <SettingsGroup title={t.behaviorGroups.notifications}>
          <div className="overflow-hidden">
            <div className="flex min-h-14 items-center justify-between gap-4 px-4 py-3.5 sm:px-5">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-panel text-fg-muted" aria-hidden>
                  <Bell className="size-4" strokeWidth={1.75} />
                </span>
                <label htmlFor="system-notify-desktop" className="min-w-0 flex-1 cursor-pointer">
                  <div className="text-sm font-medium text-fg">{t.toggles.notifyDesktop}</div>
                  <p className="mt-0.5 text-xs leading-5 text-fg-muted">{t.toggles.notifyDesktopDesc}</p>
                </label>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={!notifyEnabled || testingNotify || permBusy}
                  onClick={() => void handleSendTestNotification()}
                  className={cn(
                    'rounded-lg px-2.5 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-45',
                    interaction.press,
                  )}
                >
                  {t.desktopNotify.sendTest}
                </button>
                <Switch
                  id="system-notify-desktop"
                  disabled={permBusy}
                  checked={notifyEnabled}
                  onChange={(e) => void handleNotifyDesktopToggle(e.target.checked)}
                />
              </div>
            </div>
            {notifyFeedback ? (
              <div
                className={cn(
                  'border-t border-edge-subtle bg-surface-grouped/75 px-4 py-2 text-xs sm:pl-[3.75rem] sm:pr-5',
                  notifyFeedback.tone === 'success'
                    ? 'text-success-fg'
                    : notifyFeedback.tone === 'warning'
                      ? 'text-warning-fg'
                      : 'text-fg-muted',
                )}
                role="status"
                aria-live="polite"
              >
                {notifyFeedback.text}
              </div>
            ) : null}
          </div>

          <label
            className={cn(
              'flex min-h-14 items-center justify-between gap-4 px-4 py-3.5 transition-colors sm:px-5',
              soundDisabled
                ? 'cursor-not-allowed opacity-55'
                : 'cursor-pointer hover:bg-surface-hover/55',
            )}
          >
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-panel text-fg-muted" aria-hidden>
                <Volume2 className="size-4" strokeWidth={1.75} />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-medium text-fg">{t.toggles.notifySound}</div>
                <p className="mt-0.5 text-xs leading-5 text-fg-muted">
                  {soundDisabled ? t.toggles.notifySoundDisabledHint : t.toggles.notifySoundDesc}
                </p>
              </div>
            </div>
            <Switch
              disabled={soundDisabled}
              checked={Boolean(behavior.notifySoundEnabled)}
              onChange={(e) => void patchBehavior({ notifySoundEnabled: e.target.checked })}
            />
          </label>
        </SettingsGroup>
      </div>
    );
  };

  return (
    <SettingsPageFrame gap="gap-6">
      <SettingsPageHeader title={t.title} subtitle={t.subtitle} />

      <PageTabs
        items={tabs}
        activeTab={activeTab}
        onChange={selectTab}
        ariaLabel={t.title}
        tabIdPrefix="system-tab"
        panelIdPrefix="system-panel"
        countClassName="bg-warning-soft text-warning-fg font-semibold"
      />

      {loadError ? (
        <p className="rounded-xl bg-warning-soft px-4 py-2.5 text-xs text-warning-fg" role="alert">
          {loadError}
        </p>
      ) : null}

      {activeTab === 'permissions' ? (
        <div id="system-panel-permissions" role="tabpanel" aria-labelledby="system-tab-permissions">
          {renderPermissionsTab()}
        </div>
      ) : null}

      {activeTab === 'behavior' ? (
        <div id="system-panel-behavior" role="tabpanel" aria-labelledby="system-tab-behavior">
          {renderBehaviorTab()}
        </div>
      ) : null}

      {activeTab === 'data' ? (
        <div id="system-panel-data" role="tabpanel" aria-labelledby="system-tab-data">
          <AppManagementSection api={api} messages={t.desktopApp} embedded>
            <CloudSecurityBackupCard />
            <ComplianceSettingsCard />
          </AppManagementSection>
        </div>
      ) : null}
    </SettingsPageFrame>
  );
}
