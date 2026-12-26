import { useCallback, useEffect, useRef, useState } from 'react';

import {
  saveExtensionLocalePreference,
  t,
  type ExtensionLocale,
} from '../i18n';
import {
  cancelPendingBrowserPairing,
  discoverLocalGateway,
  pairGateway,
  readPendingBrowserPairing,
  readProfile,
  revokeAndForgetProfile,
  setAutoConnectEnabled,
  type BrowserGatewayProfile,
} from './auth';
import { ChatPanel } from './chat-panel';
import { SpaceQuickActionsBar } from './space-actions';
import {
  CheckIcon,
  ExternalLinkIcon,
  GlobeIcon,
  RefreshIcon,
  SettingsIcon,
  SparkleIcon,
  SunIcon,
} from './icons';
import {
  saveSidePanelThemePreference,
  type SidePanelTheme,
} from './theme';

async function reconnectBrowserBridge(): Promise<void> {
  await chrome.runtime.sendMessage({ type: 'browser/reconnect' }).catch(() => undefined);
}

function openExternalUrl(url: string): void {
  if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
    void chrome.tabs.create({ url }).catch(() => undefined);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

function pairingErrorMessage(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (message === 'PAIRING_EXPIRED' || message === 'Pairing expired' || message === 'Pairing invitation has expired') {
    return t('errorInvitationExpiredHelp');
  }
  if (message === 'PAIRING_DEVICE_MISMATCH') {
    return t('errorPairingDeviceMismatch');
  }
  if (message === 'No Gateway route could be reached') {
    return t('errorNoReachableGatewayRouteHelp');
  }
  if (message.startsWith('PAIRING_ROUTE_PERMISSION_REQUIRED:')) {
    return t('errorNextRoutePermission');
  }
  if (/Failed to start native messaging host|Access to the specified native messaging host is forbidden/i.test(message)) {
    return t('errorLocalHostBlockedHelp');
  }
  return message;
}

interface SidePanelAppProps {
  initialLocale: ExtensionLocale;
  initialTheme: SidePanelTheme;
}

export function SidePanelApp({ initialLocale, initialTheme }: SidePanelAppProps) {
  const [controlPaused, setControlPaused] = useState(false);
  const [activeTab, setActiveTab] = useState<{ id: number; paused: boolean }>();
  useEffect(() => {
    const refresh = () => {
      void chrome.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
        const status = await chrome.runtime.sendMessage({ type: 'browser/get-status', tabId: tab?.id });
        setControlPaused(status?.controlPaused === true);
        setActiveTab(tab?.id == null ? undefined : { id: tab.id, paused: status?.tabControlPaused === true });
      }).catch(() => {});
    };
    refresh();
    const timer = setInterval(refresh, 1500);
    return () => clearInterval(timer);
  }, []);
  const [profile, setProfile] = useState<BrowserGatewayProfile>();
  const [invitation, setInvitation] = useState('');
  const [confirmationCode, setConfirmationCode] = useState('');
  const [state, setState] = useState<'loading' | 'unpaired' | 'pairing' | 'online' | 'offline'>('loading');
  const [cloudStatus, setCloudStatus] = useState<{
    standbyConnected: boolean;
    cellAttached: boolean;
    cellLifecycle: string;
    cloudOrigin: string;
    displayName: string;
  } | null>(null);
  const [error, setError] = useState('');
  const [localInvitation, setLocalInvitation] = useState('');
  const [nextOrigin, setNextOrigin] = useState<string>();
  const [locale, setLocale] = useState(initialLocale);
  const [theme, setTheme] = useState(initialTheme);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const initializationStarted = useRef(false);
  const pairingStarted = useRef(false);
  const settingsMenu = useRef<HTMLDivElement>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);

  const connect = useCallback(async (value: string, origin?: string) => {
    if (pairingStarted.current) return;
    const trimmed = value.trim();
    if (trimmed.startsWith('xopc_chp_')) {
      pairingStarted.current = true;
      setState('pairing');
      setError('');
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'browser/cloud-companion-enroll',
          cloudOrigin: origin || 'https://app.xopc.ai',
          pairingCode: trimmed,
        }) as { ok?: boolean; error?: string; displayName?: string };
        if (!res?.ok) {
          throw new Error(res?.error || 'Cloud pairing failed');
        }
        const statusRes = await chrome.runtime.sendMessage({ type: 'browser/cloud-companion-status' }) as {
          ok?: boolean;
          cloud?: typeof cloudStatus;
        };
        setCloudStatus(statusRes?.cloud ?? null);
        setInvitation('');
        setState('unpaired');
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
        setState('unpaired');
      } finally {
        pairingStarted.current = false;
      }
      return;
    }
    pairingStarted.current = true;
    setState('pairing');
    setError('');
    setConfirmationCode('');
    setInvitation(value);
    try {
      const paired = await pairGateway(value, setConfirmationCode, origin);
      await setAutoConnectEnabled(true);
      await reconnectBrowserBridge();
      setProfile(paired);
      setState('online');
    } catch (cause) {
      setError(pairingErrorMessage(cause));
      setNextOrigin((await readPendingBrowserPairing())?.nextOrigin);
      setState('unpaired');
    } finally {
      pairingStarted.current = false;
    }
  }, []);

  useEffect(() => {
    if (initializationStarted.current) return;
    initializationStarted.current = true;
    void (async () => {
      const stored = await readProfile();
      if (stored) {
        await chrome.runtime.sendMessage({ type: 'browser/ensure-connected' }).catch(() => undefined);
        setProfile(stored);
        setState('online');
        return;
      }

      const pending = await readPendingBrowserPairing();
      if (pending) {
        setInvitation(pending.invitation);
        setNextOrigin(pending.nextOrigin);
        if (!pending.nextOrigin) await connect(pending.invitation);
        else setState('unpaired');
        return;
      }

      const local = await discoverLocalGateway();
      if (!local) {
        setState('unpaired');
        return;
      }

      setLocalInvitation(local.invitation);
      await connect(local.invitation);
    })();
  }, [connect]);

  useEffect(() => {
    const onProfileChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !changes['xopc.browser.profile']) return;
      const next = changes['xopc.browser.profile'].newValue as BrowserGatewayProfile | undefined;
      if (next?.gatewayId && next.gatewayUrl && next.refreshToken) {
        setProfile(next);
        setError('');
        setState('online');
      } else {
        setProfile(undefined);
        setState('unpaired');
      }
    };
    chrome.storage.onChanged.addListener(onProfileChanged);
    return () => chrome.storage.onChanged.removeListener(onProfileChanged);
  }, []);

  useEffect(() => {
    function closeSettings(event: MouseEvent) {
      const target = event.target as Node;
      if (!settingsMenu.current?.contains(target) && !settingsTrigger.current?.contains(target)) {
        setSettingsOpen(false);
      }
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setSettingsOpen(false);
    }
    document.addEventListener('mousedown', closeSettings);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeSettings);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, []);

  async function changeTheme(nextTheme: SidePanelTheme) {
    setTheme(nextTheme);
    await saveSidePanelThemePreference(nextTheme);
  }

  async function changeLocale(nextLocale: ExtensionLocale) {
    await saveExtensionLocalePreference(nextLocale);
    setLocale(nextLocale);
  }

  useEffect(() => {
    void chrome.runtime.sendMessage({ type: 'browser/cloud-companion-status' })
      .then((res: { ok?: boolean; cloud?: typeof cloudStatus } | undefined) => {
        if (res?.ok && res.cloud) setCloudStatus(res.cloud);
      })
      .catch(() => undefined);
  }, []);

  async function disconnectCloudCompanion() {
    await chrome.runtime.sendMessage({ type: 'browser/cloud-companion-disconnect' }).catch(() => undefined);
    setCloudStatus(null);
  }

  async function disconnect() {
    setSettingsOpen(false);
    await revokeAndForgetProfile();
    setProfile(undefined);
    setLocalInvitation('');
    setState('unpaired');
  }

  async function connectLocalGateway() {
    setState('pairing');
    setError('');
    try {
      const local = await discoverLocalGateway({ force: true });
      if (!local) throw new Error(t('errorNoLocalGateway'));
      setLocalInvitation(local.invitation);
      await connect(local.invitation);
    } catch (cause) {
      setError(pairingErrorMessage(cause));
      setState('unpaired');
    }
  }

  async function cancelPairing() {
    setState('pairing');
    setError('');
    try {
      await cancelPendingBrowserPairing();
      setInvitation('');
      setNextOrigin(undefined);
      setConfirmationCode('');
      setState('unpaired');
    } catch (cause) {
      setError(pairingErrorMessage(cause));
      setState('unpaired');
    }
  }

  return (
    <main className="shell">
      <header className="header">
        <div className="brand">
          <span className="brand-mark"><SparkleIcon /></span>
          <span className="brand-name">xopc</span>
        </div>
        {state !== 'online' ? (
          <div className="status">
            <span className={`status-dot ${error ? 'error' : ''}`} />
            {state === 'pairing' ? t('statusPairing') : state === 'loading' ? t('statusStarting') : t('statusSetupRequired')}
          </div>
        ) : null}
        <div className="header-actions">
          <button
            ref={settingsTrigger}
            className="header-icon-button"
            onClick={() => setSettingsOpen((open) => !open)}
            title={t('settings')}
            aria-label={t('settings')}
            aria-expanded={settingsOpen}
          >
            <SettingsIcon />
          </button>
          {settingsOpen ? (
            <div ref={settingsMenu} className="settings-menu">
              <div className="settings-menu-title">{t('settings')}</div>
              {state === 'online' && profile ? (
                <div className="settings-gateway-card">
                  <div className="settings-gateway-info">
                    <strong>{profile.gatewayName || 'xopc Gateway'}</strong>
                    <small>{profile.gatewayUrl}</small>
                  </div>
                  <div className="settings-gateway-actions">
                    <button
                      type="button"
                      onClick={() => {
                        setSettingsOpen(false);
                        openExternalUrl(profile.gatewayUrl);
                      }}
                    >
                      <ExternalLinkIcon />
                      <span>{t('openWebConsole')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSettingsOpen(false);
                        void reconnectBrowserBridge();
                      }}
                    >
                      <RefreshIcon />
                      <span>{t('reconnect')}</span>
                    </button>
                    {!controlPaused ? (
                      activeTab && !activeTab.paused ? <button type="button" onClick={() => {
                        setSettingsOpen(false);
                        void chrome.runtime.sendMessage({ type: 'browser/pause-tab', tabId: activeTab.id }).then(result => {
                          if (result?.ok) setActiveTab(current => current?.id === activeTab.id ? { ...current, paused: true } : current);
                        }).catch(() => {});
                      }}>{t('browserControlPauseTab')}</button> : null
                    ) : null}
                    {!controlPaused ? (
                      <button type="button" onClick={() => {
                        setSettingsOpen(false);
                        void chrome.runtime.sendMessage({ type: 'browser/pause-control' }).then(result => {
                          if (result?.ok) setControlPaused(true);
                        }).catch(() => {});
                      }}>{t('browserControlPause')}</button>
                    ) : null}
                  </div>
                </div>
              ) : null}
              <div className="settings-group">
                <div className="settings-label"><SunIcon />{t('appearance')}</div>
                <div className="settings-options">
                  <button className={theme === 'light' ? 'active' : ''} onClick={() => void changeTheme('light')}>
                    {t('themeLight')}{theme === 'light' ? <CheckIcon /> : null}
                  </button>
                  <button className={theme === 'dark' ? 'active' : ''} onClick={() => void changeTheme('dark')}>
                    {t('themeDark')}{theme === 'dark' ? <CheckIcon /> : null}
                  </button>
                </div>
              </div>
              <div className="settings-group">
                <div className="settings-label"><GlobeIcon />{t('language')}</div>
                <div className="settings-options">
                  <button className={locale === 'zh-CN' ? 'active' : ''} onClick={() => void changeLocale('zh-CN')}>
                    {t('languageChinese')}{locale === 'zh-CN' ? <CheckIcon /> : null}
                  </button>
                  <button className={locale === 'en' ? 'active' : ''} onClick={() => void changeLocale('en')}>
                    {t('languageEnglish')}{locale === 'en' ? <CheckIcon /> : null}
                  </button>
                </div>
              </div>
              {state === 'online' && profile ? (
                <button className="settings-disconnect" onClick={() => void disconnect()} title={t('disconnectGateway', profile.gatewayName)}>
                  {t('disconnect')}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </header>
      {controlPaused ? (
        <section className="notice-banner warning" role="alert">
          <div className="notice-banner-body">
            <p>{t('browserControlStopped')}</p>
          </div>
          <div className="notice-banner-actions">
            <button
              className="primary"
              onClick={() => {
                void chrome.runtime.sendMessage({ type: 'browser/resume-control' }).then(result => {
                  if (result?.ok) setControlPaused(false);
                });
              }}
            >
              {t('browserControlResume')}
            </button>
          </div>
        </section>
      ) : null}
      {!controlPaused && activeTab?.paused ? (
        <section className="notice-banner warning" role="status">
          <div className="notice-banner-body"><p>{t('browserControlTabStopped')}</p></div>
          <div className="notice-banner-actions">
            <button className="primary" type="button" onClick={() => {
              void chrome.runtime.sendMessage({ type: 'browser/resume-tab', tabId: activeTab.id }).then(result => {
                if (result?.ok) setActiveTab(current => current?.id === activeTab.id ? { ...current, paused: false } : current);
              }).catch(() => {});
            }}>{t('browserControlResumeTab')}</button>
          </div>
        </section>
      ) : null}
      {state !== 'online' ? (
        <section className="center">
          {state === 'loading' ? <div className="muted">{t('loading')}</div> : null}
          {(state === 'unpaired' || state === 'pairing') ? (
            <div className="card">
              <h1>{t('connectToXopc')}</h1>
              {localInvitation ? (
                <>
                  <p className="muted">{t('localGatewayFound')}</p>
                  <button className="primary local-connect" onClick={() => void connect(localInvitation)} disabled={state === 'pairing'}>
                    {state === 'pairing' ? t('connecting') : t('retryLocalConnection')}
                  </button>
                  <div className="pairing-divider">{t('pairingLinkDivider')}</div>
                </>
              ) : (
                <>
                  <p className="muted">{t('connectGatewayHelp')}</p>
                  <button className="primary local-connect" onClick={() => void connectLocalGateway()} disabled={state === 'pairing'}>
                    {state === 'pairing' ? t('connecting') : t('connectLocalGateway')}
                  </button>
                  <div className="pairing-divider">{t('pairingLinkDivider')}</div>
                </>
              )}
              {cloudStatus ? (
                <div className="pairing-divider">
                  <span>
                    XOPC Cloud ({cloudStatus.displayName}) · {cloudStatus.cellAttached ? 'Cell Attached' : cloudStatus.standbyConnected ? 'Standby' : 'Reconnecting'}
                  </span>
                  <button
                    type="button"
                    className="secondary"
                    style={{ marginLeft: 8 }}
                    onClick={() => void disconnectCloudCompanion()}
                  >
                    {t('disconnect')}
                  </button>
                </div>
              ) : null}
              <label className="field">
                {t('pairingLink')}
                <textarea rows={4} value={invitation} onChange={(event) => setInvitation(event.target.value)} disabled={state === 'pairing'} placeholder="xopc-browser:... or xopc_chp_..." />
              </label>
              {confirmationCode ? (
                <>
                  <p className="muted">{t('confirmGatewayCode')}</p>
                  <div className="approval-code">{confirmationCode}</div>
                </>
              ) : null}
              {error ? <div className="error-text">{error}</div> : null}
              <div className="actions">
                <button className="primary" onClick={() => void connect(invitation, nextOrigin)} disabled={!invitation.trim() || state === 'pairing'}>
                  {state === 'pairing'
                    ? t('waitingForApproval')
                    : nextOrigin ? t('allowGatewayAndContinue', new URL(nextOrigin).host) : t('connect')}
                </button>
                {invitation ? <button className="secondary" onClick={() => void cancelPairing()} disabled={state === 'pairing'}>{t('cancelPairing')}</button> : null}
              </div>
            </div>
          ) : null}
        </section>
      ) : (
        <>
          <SpaceQuickActionsBar
            locale={locale}
            profile={profile!}
            onOpenUrl={openExternalUrl}
          />
          <ChatPanel
            key={JSON.stringify([profile!.gatewayId, profile!.gatewayUrl, profile!.deviceId])}
            gatewayId={profile!.gatewayId}
            deviceId={profile!.deviceId}
          />
        </>
      )}
    </main>
  );
}
