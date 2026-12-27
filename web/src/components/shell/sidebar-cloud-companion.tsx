import * as Popover from '@radix-ui/react-popover';
import {
  ArrowUpRight,
  Check,
  Copy,
  FolderGit2,
  Globe,
  Laptop,
  Loader2,
  Lock,
  PauseCircle,
  PlayCircle,
  Terminal,
} from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';

import { useCloudCompanionDevices } from '@/features/gateway/use-cloud-companion-devices';
import { setCloudCompanionPaused, type CloudCompanionDevice } from '@/lib/cloud-mode';
import { cn } from '@/lib/cn';
import { capabilityPath } from '@/navigation/product-navigation';
import { useLocaleStore } from '@/stores/locale-store';

/**
 * Lightweight bottom-left sidebar entry for active Cloud Companion bridges.
 * Appears only when at least one companion device is connected, providing
 * ambient status, quick Kill Switch, @mention copy, and a direct link to
 * full management in `/capabilities/devices`.
 */
export function SidebarCloudCompanion({
  collapsed = false,
  onNavigate,
}: {
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const { cloudEnabled, devices, mutate } = useCloudCompanionDevices();
  const [open, setOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [togglingPauseId, setTogglingPauseId] = useState<string | null>(null);

  if (!cloudEnabled || devices.length === 0) return null;

  const primary = devices[0];
  const activeDevice = devices.find((d) => Boolean(d.activeToolLabel));
  const totalProjects = devices.reduce((sum, d) => sum + d.projects.length, 0);
  const anyChrome = devices.some((d) => d.chromeConnected);
  const allPaused = devices.every((d) => d.paused);
  const devicesRoute = capabilityPath('devices');

  const copyText = async (text: string, key: string) => {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1_800);
  };

  const handleToggleRemotePause = async (dev: CloudCompanionDevice) => {
    setTogglingPauseId(dev.deviceId);
    try {
      await setCloudCompanionPaused(dev.deviceId, !dev.paused);
      await mutate();
    } finally {
      setTogglingPauseId(null);
    }
  };

  const statusDotClass = activeDevice
    ? 'bg-accent'
    : allPaused
      ? 'bg-warning-fg'
      : 'bg-success-fg';

  const triggerTitle = activeDevice?.activeToolLabel
    ? (zh ? `正在执行：${activeDevice.activeToolLabel}` : `Running: ${activeDevice.activeToolLabel}`)
    : allPaused
      ? (zh ? '本机桥接已暂停' : 'Local bridge paused')
      : (zh ? `本机桥接在线：${primary.displayName}` : `Local bridge online: ${primary.displayName}`);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {collapsed ? (
        <div className="mb-1.5 flex justify-center">
          <Popover.Trigger asChild>
            <button
              type="button"
              data-cloud-companion-trigger=""
              className={cn(
                'relative flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-xl text-fg-muted outline-none ring-offset-surface-base transition-colors',
                'hover:bg-surface-hover hover:text-fg',
                'focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2',
                open && 'bg-accent-soft text-accent-fg',
              )}
              title={triggerTitle}
              aria-label={triggerTitle}
            >
              {activeDevice ? (
                <Loader2 className="size-[17px] animate-spin text-accent-fg" strokeWidth={1.75} aria-hidden />
              ) : (
                <Laptop className="size-[17px]" strokeWidth={1.5} aria-hidden />
              )}
              <span
                className={cn(
                  'absolute right-2 top-2 size-2 rounded-full ring-2 ring-surface-base',
                  statusDotClass,
                )}
                aria-hidden
              />
            </button>
          </Popover.Trigger>
        </div>
      ) : (
        <div className="mx-1 mb-1.5">
          <Popover.Trigger asChild>
            <button
              type="button"
              data-cloud-companion-trigger=""
              className={cn(
                'flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-edge-subtle bg-surface-panel/70 px-2.5 py-1.5 text-left text-xs transition-colors',
                'hover:border-edge hover:bg-surface-hover',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
                open && 'border-edge bg-surface-hover',
              )}
              title={triggerTitle}
            >
              {activeDevice ? (
                <Loader2 className="size-3.5 shrink-0 animate-spin text-accent-fg" aria-hidden />
              ) : (
                <span className={cn('size-2 shrink-0 rounded-full', statusDotClass)} aria-hidden />
              )}
              <Laptop className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
              <span className="min-w-0 flex-1 truncate">
                {activeDevice?.activeToolLabel ? (
                  <span className="font-medium text-accent-fg">
                    {zh ? `执行中：${activeDevice.activeToolLabel}` : `Running: ${activeDevice.activeToolLabel}`}
                  </span>
                ) : (
                  <>
                    <span className="font-medium text-fg">{primary.displayName}</span>
                    {totalProjects > 0 ? (
                      <span className="ml-1 text-fg-muted">
                        · {totalProjects} {zh ? '项目' : totalProjects === 1 ? 'repo' : 'repos'}
                      </span>
                    ) : null}
                  </>
                )}
              </span>
              {allPaused ? (
                <span className="shrink-0 whitespace-nowrap text-[11px] font-medium text-warning-fg">
                  {zh ? '已暂停' : 'Paused'}
                </span>
              ) : anyChrome ? (
                <Globe className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
              ) : null}
            </button>
          </Popover.Trigger>
        </div>
      )}

      <Popover.Portal>
        <Popover.Content
          className="z-50 w-80 max-w-[calc(100vw-1.5rem)] rounded-xl border border-edge bg-surface-overlay p-3 shadow-popover outline-none"
          side="top"
          align={collapsed ? 'center' : 'start'}
          sideOffset={8}
          collisionPadding={12}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <div className="mb-2 flex items-center justify-between gap-2 text-xs">
            <div className="flex min-w-0 items-center gap-1.5 font-medium text-fg">
              <span className="truncate">{zh ? '本机桥接' : 'Local Bridge'}</span>
              <span className="shrink-0 text-[11px] font-normal text-fg-subtle">
                {zh ? `${devices.length} 在线` : `${devices.length} online`}
              </span>
            </div>
            <Link
              to={devicesRoute}
              onClick={() => {
                setOpen(false);
                onNavigate?.();
              }}
              className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-accent-fg hover:underline"
            >
              <span>{zh ? '管理' : 'Manage'}</span>
              <ArrowUpRight className="size-3" aria-hidden />
            </Link>
          </div>

          <div className="space-y-2">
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
                  <div className="flex shrink-0 items-center gap-1.5">
                    {dev.paused ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-warning-fg">
                        <PauseCircle className="size-3 shrink-0" aria-hidden />
                        {zh ? '已暂停' : 'Paused'}
                      </span>
                    ) : dev.screenLocked && dev.unattendedMode === 'locked_block' ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-fg-muted">
                        <Lock className="size-3 shrink-0" aria-hidden />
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
                        className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded border border-edge bg-surface-panel px-1.5 py-0.5 text-[10px] text-fg-muted hover:text-fg disabled:opacity-50"
                        title={
                          dev.paused
                            ? (zh ? '远程恢复本机桥接' : 'Resume remote bridge')
                            : (zh ? '远程一键暂停（Kill Switch）' : 'Remote pause (Kill Switch)')
                        }
                      >
                        {dev.paused ? <PlayCircle className="size-2.5 shrink-0" aria-hidden /> : <PauseCircle className="size-2.5 shrink-0" aria-hidden />}
                        <span>{dev.paused ? (zh ? '恢复' : 'Resume') : (zh ? '暂停' : 'Pause')}</span>
                      </button>
                    ) : null}
                  </div>
                </div>

                {dev.activeToolLabel ? (
                  <div className="mt-1.5 flex items-center gap-1 text-[11px] text-accent-fg">
                    <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
                    <span className="truncate">
                      {zh ? `正在执行：${dev.activeToolLabel}` : `Running: ${dev.activeToolLabel}`}
                    </span>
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
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-fg-muted">
                    <span className="inline-flex min-w-0 items-center gap-1">
                      <Globe className="size-3 shrink-0 text-accent-fg" aria-hidden />
                      <span className="truncate">{zh ? '本机已登录 Chrome 已就绪' : 'Local Chrome ready'}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText(`@${dev.displayName}/chrome`, `${dev.deviceId}:chrome`)}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-accent-fg hover:underline"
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
                            {p.gitBranch ? <span className="shrink-0 text-fg-subtle">({p.gitBranch})</span> : null}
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

          <div className="mt-2.5 border-t border-edge-subtle pt-2">
            <Link
              to={devicesRoute}
              onClick={() => {
                setOpen(false);
                onNavigate?.();
              }}
              className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            >
              <span>{zh ? '项目授权与 Chrome 配对管理' : 'Manage projects & Chrome pairing'}</span>
              <ArrowUpRight className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
            </Link>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
