import { Check, Copy, FolderGit2, Globe, KeyRound, Laptop, Loader2, Lock, PauseCircle, PlayCircle, Terminal, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { useDesktopGatewayConnection } from '@/features/gateway/use-desktop-gateway-connection';
import {
  fetchCloudCompanionDevices,
  isCloudModeEnabled,
  issueCloudChromePairingToken,
  revokePairedCloudChromeDevice,
  setCloudCompanionPaused,
  type CloudCompanionDevice,
  type PairedCloudChromeDevice,
} from '@/lib/cloud-mode';
import { useLocaleStore } from '@/stores/locale-store';

/**
 * Compact header pill showing online Cloud Companion devices (Mac/PC projects & Chrome bridge)
 * even while the user's Fly.io Cloud Cell is hibernated ($0 idle compute).
 * Also allows pure-Web users (without Electron) to issue a Phase 4 Chrome pairing code directly.
 */
export function CloudCompanionPill() {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const { data: desktopConn } = useDesktopGatewayConnection();
  const [devices, setDevices] = useState<CloudCompanionDevice[]>([]);
  const [pairedChrome, setPairedChrome] = useState<PairedCloudChromeDevice[]>([]);
  const [open, setOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState('');
  const [togglingPauseId, setTogglingPauseId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const cloudEnabled = isCloudModeEnabled() || desktopConn?.mode === 'cloud';

  const poll = useCallback(async () => {
    if (!cloudEnabled) return;
    const res = await fetchCloudCompanionDevices();
    if (res?.ok) {
      setDevices(res.online ?? []);
      setPairedChrome(res.pairedChromeDevices ?? []);
    }
  }, [cloudEnabled]);

  useEffect(() => {
    if (!cloudEnabled) return;
    void poll();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void poll();
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [cloudEnabled, poll]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (!containerRef.current?.contains(ev.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  if (!cloudEnabled) return null;

  const primary = devices[0];
  const totalProjects = devices.reduce((sum, d) => sum + d.projects.length, 0);
  const anyChrome = devices.some((d) => d.chromeConnected);
  const allPaused = devices.length > 0 && devices.every((d) => d.paused);

  const copyText = async (text: string, key: string) => {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1_800);
  };

  const generatePairingCode = async () => {
    setPairingBusy(true);
    setPairingError('');
    try {
      const res = await issueCloudChromePairingToken();
      if (!res.ok || !res.pairingCode) {
        throw new Error(res.message || (zh ? '生成配对码失败' : 'Failed to generate pairing code'));
      }
      setPairingCode(res.pairingCode);
    } catch (err) {
      setPairingError(err instanceof Error ? err.message : String(err));
    } finally {
      setPairingBusy(false);
    }
  };

  const handleRevoke = async (deviceId: string) => {
    await revokePairedCloudChromeDevice(deviceId);
    void poll();
  };

  const handleToggleRemotePause = async (dev: CloudCompanionDevice) => {
    setTogglingPauseId(dev.deviceId);
    try {
      await setCloudCompanionPaused(dev.deviceId, !dev.paused);
      await poll();
    } finally {
      setTogglingPauseId(null);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-edge bg-surface-panel/90 px-2.5 text-xs text-fg transition-colors hover:bg-surface-hover"
        title={zh ? '本机伴侣与 Chrome 桥接' : 'Local Companion & Chrome bridge'}
      >
        <span
          className={`size-1.5 rounded-full ${
            devices.length === 0 ? 'bg-fg-subtle' : allPaused ? 'bg-warning-fg' : 'bg-success-fg'
          }`}
          aria-hidden
        />
        <Laptop className="size-3 text-fg-muted" aria-hidden />
        {primary ? (
          <>
            <span className="max-w-[110px] truncate font-medium">{primary.displayName}</span>
            {totalProjects > 0 ? (
              <span className="text-[11px] text-fg-muted">
                · {totalProjects} {zh ? '项目' : totalProjects === 1 ? 'repo' : 'repos'}
              </span>
            ) : null}
            {anyChrome ? <Globe className="size-3 text-accent-fg" aria-hidden /> : null}
          </>
        ) : (
          <span className="text-[11px] text-fg-muted">{zh ? '本机桥接' : 'Bridge'}</span>
        )}
      </button>

      {open ? (
        <div className="absolute right-0 top-9 z-50 w-80 rounded-xl border border-edge bg-surface-panel p-3 shadow-lg">
          <div className="mb-2 flex items-center justify-between text-xs font-medium text-fg">
            <span>{zh ? '本机伴侣（Hybrid Bridge）' : 'Local Companions'}</span>
            <span className="text-[11px] text-fg-subtle">
              {devices.length > 0 ? (zh ? `${devices.length} 在线` : `${devices.length} online`) : (zh ? '未连接' : 'Offline')}
            </span>
          </div>

          {devices.length === 0 ? (
            <p className="rounded-lg border border-dashed border-edge p-2.5 text-[11px] leading-relaxed text-fg-muted">
              {zh
                ? '安装桌面端登录 XOPC Cloud 可自动桥接本地项目与 Chrome；也可直接生成下方一次性配对码，在 Chrome 扩展侧边栏直连。'
                : 'Sign in with XOPC Desktop to bridge local projects & Chrome, or pair your Chrome extension directly below.'}
            </p>
          ) : (
            <div className="space-y-2.5">
              {devices.map((dev) => (
                <div key={dev.deviceId} className="rounded-lg border border-edge/80 bg-surface-inset/50 p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {dev.kind === 'browser_extension' ? (
                        <Globe className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
                      ) : (
                        <Laptop className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                      )}
                      <span className="truncate text-xs font-medium text-fg">{dev.displayName}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {dev.paused ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-warning-fg">
                          <PauseCircle className="size-3" aria-hidden />
                          {zh ? '已暂停' : 'Paused'}
                        </span>
                      ) : dev.screenLocked && dev.unattendedMode === 'locked_block' ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-fg-muted">
                          <Lock className="size-3" aria-hidden />
                          {zh ? '锁屏拦截' : 'Locked'}
                        </span>
                      ) : (
                        <span className="text-[11px] text-success-fg">{zh ? '在线' : 'Online'}</span>
                      )}
                      {dev.kind === 'desktop' ? (
                        <button
                          type="button"
                          disabled={togglingPauseId === dev.deviceId}
                          onClick={() => void handleToggleRemotePause(dev)}
                          className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-edge bg-surface-panel px-1.5 py-0.5 text-[10px] text-fg-muted hover:text-fg disabled:opacity-50"
                          title={dev.paused ? (zh ? '远程恢复本机桥接' : 'Resume remote bridge') : (zh ? '远程一键暂停（Kill Switch）' : 'Remote pause (Kill Switch)')}
                        >
                          {dev.paused ? <PlayCircle className="size-2.5" aria-hidden /> : <PauseCircle className="size-2.5" aria-hidden />}
                          <span>{dev.paused ? (zh ? '恢复' : 'Resume') : (zh ? '暂停' : 'Pause')}</span>
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {dev.activeToolLabel ? (
                    <div className="mt-1.5 flex items-center gap-1 text-[11px] text-accent-fg">
                      <Loader2 className="size-3 animate-spin shrink-0" aria-hidden />
                      <span className="truncate">{zh ? `正在执行：${dev.activeToolLabel}` : `Running: ${dev.activeToolLabel}`}</span>
                    </div>
                  ) : null}

                  {dev.codingAgents && dev.codingAgents.length > 0 ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px] text-fg-muted">
                      <Terminal className="size-3 shrink-0 text-fg-subtle" aria-hidden />
                      <span>{zh ? '本机编码代理：' : 'Local agents:'}</span>
                      {dev.codingAgents.map((agent) => (
                        <span key={agent} className="rounded bg-surface-panel px-1.5 py-0.5 font-mono text-[10px] text-fg">
                          {agent}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  {dev.chromeConnected ? (
                    <div className="mt-1.5 flex items-center justify-between text-[11px] text-fg-muted">
                      <span className="inline-flex items-center gap-1">
                        <Globe className="size-3 text-accent-fg" aria-hidden />
                        {zh ? '本机已登录 Chrome 已就绪' : 'Local Chrome ready'}
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyText(`@${dev.displayName}/chrome`, `${dev.deviceId}:chrome`)}
                        className="inline-flex cursor-pointer items-center gap-1 text-accent-fg hover:underline"
                      >
                        {copiedKey === `${dev.deviceId}:chrome` ? <Check className="size-3" /> : <Copy className="size-3" />}
                        <span>@Chrome</span>
                      </button>
                    </div>
                  ) : null}

                  {dev.projects.length > 0 ? (
                    <ul className="mt-2 space-y-1 border-t border-edge/60 pt-1.5">
                      {dev.projects.map((p) => {
                        const mention = `@${dev.displayName}/${p.label}`;
                        const key = `${dev.deviceId}:${p.id}`;
                        return (
                          <li key={p.id} className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="inline-flex min-w-0 items-center gap-1 text-fg">
                              <FolderGit2 className="size-3 shrink-0 text-fg-subtle" aria-hidden />
                              <span className="truncate">{p.label}</span>
                              {p.gitBranch ? <span className="text-fg-subtle">({p.gitBranch})</span> : null}
                            </span>
                            <button
                              type="button"
                              onClick={() => void copyText(mention, key)}
                              className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-fg-muted hover:text-accent-fg"
                              title={zh ? '复制项目引用到聊天框' : 'Copy @project mention'}
                            >
                              {copiedKey === key ? <Check className="size-3 text-success-fg" /> : <Copy className="size-3" />}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </div>
              ))}
            </div>
          )}

          {/* Phase 4: Direct Chrome Extension Cloud Pairing (works on pure Web without Electron) */}
          <div className="mt-3 space-y-2 border-t border-edge/70 pt-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-fg-muted">
                {zh ? 'Chrome 扩展直连配对' : 'Direct Chrome Extension Pairing'}
              </span>
              <Button
                type="button"
                variant="tonal"
                className="h-7 px-2 text-[11px]"
                disabled={pairingBusy}
                onClick={() => void generatePairingCode()}
              >
                {pairingBusy ? (
                  <Loader2 className="mr-1 size-3 animate-spin" aria-hidden />
                ) : (
                  <KeyRound className="mr-1 size-3" aria-hidden />
                )}
                {zh ? '生成配对码' : 'Pair code'}
              </Button>
            </div>
            {pairingCode ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-accent/30 bg-surface-inset px-2.5 py-1.5">
                <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-fg">{pairingCode}</code>
                <button
                  type="button"
                  onClick={() => void copyText(pairingCode, 'pairing-code')}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px] text-accent-fg hover:underline"
                >
                  {copiedKey === 'pairing-code' ? <Check className="size-3" /> : <Copy className="size-3" />}
                  {copiedKey === 'pairing-code' ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}
                </button>
              </div>
            ) : null}
            {pairingError ? <p className="text-[11px] text-danger-fg">{pairingError}</p> : null}
            {pairedChrome.length > 0 ? (
              <ul className="space-y-1">
                {pairedChrome.map((dev) => (
                  <li key={dev.deviceId} className="flex items-center justify-between gap-2 text-[11px] text-fg-muted">
                    <span className="truncate">{dev.displayName}</span>
                    <button
                      type="button"
                      onClick={() => void handleRevoke(dev.deviceId)}
                      className="inline-flex cursor-pointer items-center gap-0.5 text-fg-subtle hover:text-danger-fg"
                    >
                      <Trash2 className="size-3" aria-hidden />
                      {zh ? '吊销' : 'Revoke'}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
