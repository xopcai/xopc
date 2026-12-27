import {
  Check,
  Copy,
  FolderGit2,
  FolderPlus,
  Globe,
  History,
  KeyRound,
  Laptop,
  Loader2,
  Lock,
  Pause,
  PauseCircle,
  Play,
  PlayCircle,
  ShieldAlert,
  Terminal,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { useCloudCompanionDevices } from '@/features/gateway/use-cloud-companion-devices';
import {
  issueCloudChromePairingToken,
  revokePairedCloudChromeDevice,
  setCloudCompanionPaused,
  type CloudCompanionDevice,
} from '@/lib/cloud-mode';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import type {
  ElectronCompanionAuditEntry,
  ElectronDesktopEndpointStatus,
  ElectronMountedProject,
} from '@/types/electron';

type ProjectTier = 'read_only' | 'code_edit' | 'dev_exec';

export function CloudCompanionBridgePanel({
  isCloudMode,
  className,
}: {
  isCloudMode: boolean;
  className?: string;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const endpointApi = window.electronAPI?.desktopEndpoint;
  const projectApi = window.electronAPI?.projectMounts;
  const systemApi = window.electronAPI?.system;
  const {
    devices: onlineDevices,
    pairedChrome,
    mutate: mutateCloudDevices,
  } = useCloudCompanionDevices(isCloudMode);

  const [status, setStatus] = useState<ElectronDesktopEndpointStatus | undefined>();
  const [projects, setProjects] = useState<ElectronMountedProject[]>([]);
  const [auditEntries, setAuditEntries] = useState<ElectronCompanionAuditEntry[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addingProject, setAddingProject] = useState(false);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [togglingRemoteId, setTogglingRemoteId] = useState<string | null>(null);
  const [backgroundBehavior, setBackgroundBehavior] = useState<{ openAtLogin?: boolean; runInBackground?: boolean } | null>(null);
  const [updatingBehavior, setUpdatingBehavior] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      if (endpointApi) {
        const s = await endpointApi.status();
        setStatus(s);
        if (endpointApi.listAuditLog) {
          const logs = await endpointApi.listAuditLog(10);
          setAuditEntries(logs ?? []);
        }
      }
      if (systemApi?.getBehavior) {
        const behavior = await systemApi.getBehavior();
        setBackgroundBehavior({
          openAtLogin: Boolean(behavior?.openAtLogin),
          runInBackground: Boolean(behavior?.runInBackground),
        });
      }
      if (projectApi) {
        const list = await projectApi.list();
        setProjects(list ?? []);
      }
      if (isCloudMode) {
        await mutateCloudDevices();
      }
    } catch {
      /* ignore non-fatal refresh errors */
    }
  }, [endpointApi, projectApi, isCloudMode, mutateCloudDevices]);

  useEffect(() => {
    void refresh();
    const unsub = endpointApi?.onCompanionStateChanged?.((patch) => {
      setStatus((prev) => (prev ? { ...prev, ...patch } : (patch as ElectronDesktopEndpointStatus)));
    });
    return () => {
      unsub?.();
    };
  }, [endpointApi, refresh]);

  if (!isCloudMode) return null;

  const togglePaused = async () => {
    if (!endpointApi?.setPaused) return;
    setError('');
    try {
      const next = await endpointApi.setPaused(!status?.paused);
      if (next) setStatus(next);
      await mutateCloudDevices();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleRemotePause = async (dev: CloudCompanionDevice) => {
    setTogglingRemoteId(dev.deviceId);
    setError('');
    try {
      await setCloudCompanionPaused(dev.deviceId, !dev.paused);
      await mutateCloudDevices();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingRemoteId(null);
    }
  };

  const copyMention = async (text: string, key: string) => {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1_800);
  };

  const toggleUnattendedMode = async () => {
    if (!endpointApi?.setUnattendedMode) return;
    setError('');
    try {
      const nextMode = status?.unattendedMode === 'locked_projects_only' ? 'locked_block' : 'locked_projects_only';
      const next = await endpointApi.setUnattendedMode(nextMode);
      if (next) setStatus(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const toggleBackgroundSetting = async (field: 'openAtLogin' | 'runInBackground') => {
    if (!systemApi?.setBehavior || !backgroundBehavior) return;
    setUpdatingBehavior(true);
    setError('');
    try {
      const nextVal = !backgroundBehavior[field];
      const updated = await systemApi.setBehavior({ [field]: nextVal });
      const nextBehavior = updated && 'behavior' in updated ? updated.behavior : updated;
      setBackgroundBehavior({
        openAtLogin: Boolean(nextBehavior?.openAtLogin),
        runInBackground: Boolean(nextBehavior?.runInBackground),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUpdatingBehavior(false);
    }
  };

  const handleCodingPolicyChange = async (
    projectId: string,
    patch: { allowCodingAgent?: boolean; isolateWorktree?: boolean },
  ) => {
    if (!projectApi?.updateCodingPolicy) return;
    setBusyId(projectId);
    setError('');
    try {
      await projectApi.updateCodingPolicy({ projectId, ...patch });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleAddProject = async () => {
    if (!projectApi) return;
    setAddingProject(true);
    setError('');
    try {
      const added = await projectApi.add({ tier: 'read_only' });
      if (added) await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAddingProject(false);
    }
  };

  const handleTierChange = async (projectId: string, tier: ProjectTier) => {
    if (!projectApi) return;
    setBusyId(projectId);
    setError('');
    try {
      await projectApi.updateTier({ projectId, tier });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveProject = async (projectId: string) => {
    if (!projectApi) return;
    setBusyId(projectId);
    setError('');
    try {
      await projectApi.remove(projectId);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleGenerateChromeCode = async () => {
    setPairingBusy(true);
    setError('');
    setCopiedCode(false);
    try {
      const res = await issueCloudChromePairingToken();
      if (!res.ok || !res.pairingCode) {
        throw new Error(res.message || (zh ? '生成配对码失败' : 'Failed to generate pairing code'));
      }
      setPairingCode(res.pairingCode);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPairingBusy(false);
    }
  };

  const handleCopyCode = async () => {
    if (!pairingCode) return;
    await navigator.clipboard.writeText(pairingCode).catch(() => {});
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2_000);
  };

  const handleRevokeChrome = async (deviceId: string) => {
    setBusyId(deviceId);
    try {
      await revokePairedCloudChromeDevice(deviceId);
      await refresh();
    } finally {
      setBusyId(null);
    }
  };

  const allRemotePaused = onlineDevices.length > 0 && onlineDevices.every((d) => d.paused);

  const bridgeDotClass = endpointApi
    ? status?.paused
      ? 'bg-warning-fg'
      : status?.connected || status?.standbyConnected
        ? 'bg-success-fg'
        : 'bg-fg-subtle'
    : onlineDevices.length === 0
      ? 'bg-fg-subtle'
      : allRemotePaused
        ? 'bg-warning-fg'
        : 'bg-success-fg';

  const bridgeLabel = endpointApi
    ? status?.paused
      ? zh ? '已暂停（Kill Switch）' : 'Paused (Kill Switch)'
      : status?.connected
        ? zh ? '已挂载至云端 Cell' : 'Attached to Cloud Cell'
        : status?.standbyConnected
          ? zh ? '云端待命（休眠 0 算力）' : 'Standby ($0 idle compute)'
          : zh ? '正在连接伴侣通道…' : 'Connecting companion…'
    : onlineDevices.length === 0
      ? zh ? '未连接桌面伴侣' : 'No companion online'
      : allRemotePaused
        ? zh ? '已暂停' : 'Paused'
        : zh ? `${onlineDevices.length} 台伴侣在线` : `${onlineDevices.length} online`;

  return (
    <div className={cn('mt-5 space-y-4 rounded-xl border border-edge bg-surface-inset/50 p-4', className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn('size-2 shrink-0 rounded-full', bridgeDotClass)} />
            <h3 className="text-sm font-medium text-fg">
              {zh ? 'Cloud Companion 本机桥接' : 'Cloud Companion Local Bridge'}
            </h3>
            <span className="rounded-full border border-edge bg-surface-panel px-2 py-0.5 text-[11px] text-fg-muted">
              {bridgeLabel}
            </span>
          </div>
          <p className="mt-1 text-xs text-fg-muted">
            {zh
              ? '连着 XOPC Cloud 的同时，安全授权本机项目文件夹和已登录 Chrome 给云端 Agent 调用；所有权限与敏感文件屏蔽均在本机强制裁决。'
              : 'Expose selected local project folders and your logged-in Chrome to Cloud Agent while keeping full edge permission enforcement on this computer.'}
          </p>
        </div>
        {endpointApi?.setPaused ? (
          <Button
            type="button"
            variant={status?.paused ? 'primary' : 'tonal'}
            className="h-8 px-2.5 text-xs"
            onClick={() => void togglePaused()}
          >
            {status?.paused ? (
              <>
                <Play className="mr-1.5 size-3.5" aria-hidden />
                {zh ? '恢复桥接' : 'Resume bridge'}
              </>
            ) : (
              <>
                <Pause className="mr-1.5 size-3.5" aria-hidden />
                {zh ? '暂停本机桥接' : 'Pause bridge'}
              </>
            )}
          </Button>
        ) : null}
      </div>

      {status?.activeToolLabel ? (
        <div className="flex items-center gap-2 rounded-lg border border-accent/30 bg-accent-soft/20 px-3 py-2 text-xs text-fg">
          <Loader2 className="size-3.5 animate-spin text-accent-fg" aria-hidden />
          <span>
            {zh ? `云端正在执行本机能力：${status.activeToolLabel}` : `Cloud Agent invoking: ${status.activeToolLabel}`}
          </span>
        </div>
      ) : null}

      {/* Online Companion Devices (visible on pure Web and multi-device Cloud workspaces) */}
      {!endpointApi || onlineDevices.length > 0 ? (
        <div className="space-y-2.5 border-t border-edge/70 pt-3.5">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-fg">
            <div className="flex items-center gap-1.5">
              <Laptop className="size-3.5 text-fg-muted" aria-hidden />
              <span>{zh ? '在线本机伴侣与快捷引用' : 'Online local companions'}</span>
            </div>
            <span className="text-[11px] font-normal text-fg-subtle">
              {onlineDevices.length > 0
                ? (zh ? `${onlineDevices.length} 在线` : `${onlineDevices.length} online`)
                : (zh ? '未连接' : 'Offline')}
            </span>
          </div>

          {onlineDevices.length === 0 ? (
            <p className="rounded-lg border border-dashed border-edge px-3 py-2.5 text-xs leading-relaxed text-fg-muted">
              {zh
                ? '安装桌面端登录 XOPC Cloud 可自动桥接本地项目与 Chrome；也可直接生成下方一次性配对码，在 Chrome 扩展侧边栏直连。'
                : 'Sign in with XOPC Desktop to bridge local projects & Chrome, or pair your Chrome extension directly below.'}
            </p>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2">
              {onlineDevices.map((dev) => (
                <div key={dev.deviceId} className="rounded-lg border border-edge/80 bg-surface-panel p-3">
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
                          disabled={togglingRemoteId === dev.deviceId}
                          onClick={() => void handleToggleRemotePause(dev)}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded border border-edge bg-surface-inset px-1.5 py-0.5 text-[10px] text-fg-muted hover:text-fg disabled:opacity-50"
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
                      <span className="truncate">{zh ? `正在执行：${dev.activeToolLabel}` : `Running: ${dev.activeToolLabel}`}</span>
                    </div>
                  ) : null}

                  {dev.codingAgents && dev.codingAgents.length > 0 ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px] text-fg-muted">
                      <Terminal className="size-3 shrink-0 text-fg-subtle" aria-hidden />
                      <span>{zh ? '本机编码代理：' : 'Local agents:'}</span>
                      {dev.codingAgents.map((agent) => (
                        <span key={agent} className="rounded bg-surface-inset px-1.5 py-0.5 font-mono text-[10px] text-fg">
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
                        onClick={() => void copyMention(`@${dev.displayName}/chrome`, `${dev.deviceId}:chrome`)}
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
                              onClick={() => void copyMention(mention, key)}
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
        </div>
      ) : null}

      {/* Unattended Lock-Screen Policy */}
      {endpointApi?.setUnattendedMode ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge/80 bg-surface-panel/70 px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
                <Lock className="size-3.5 text-fg-muted" aria-hidden />
                <span>{zh ? '出门无值守模式（锁屏允许项目读写）' : 'Unattended mode (allow mounted projects while locked)'}</span>
              </div>
              <p className="mt-0.5 text-[11px] text-fg-muted">
                {zh
                  ? '开启后，Mac 锁屏时手机端仍可访问已授权项目与本机 Claude Code；截屏、剪贴板与 Chrome 仍保持强制拦截，高危命令自动转手机审批。'
                  : 'Allow remote access to authorized projects & local coding agents while screen-locked; screen capture, clipboard & Chrome remain blocked and sensitive commands route to mobile approval.'}
              </p>
            </div>
            <Button
              type="button"
              variant={status?.unattendedMode === 'locked_projects_only' ? 'primary' : 'tonal'}
              className="h-7 px-2.5 text-xs shrink-0"
              onClick={() => void toggleUnattendedMode()}
            >
              {status?.unattendedMode === 'locked_projects_only'
                ? (zh ? '已开启' : 'Enabled')
                : (zh ? '已关闭' : 'Disabled')}
            </Button>
          </div>
          {backgroundBehavior && systemApi?.setBehavior ? (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-edge/70 bg-surface-panel/50 px-3 py-2 text-[11px] text-fg-muted">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  className="accent-accent"
                  disabled={updatingBehavior}
                  checked={Boolean(backgroundBehavior.runInBackground)}
                  onChange={() => void toggleBackgroundSetting('runInBackground')}
                />
                <span>{zh ? '关闭窗口时留驻菜单栏后台待命' : 'Keep companion running in menu bar when closed'}</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  className="accent-accent"
                  disabled={updatingBehavior}
                  checked={Boolean(backgroundBehavior.openAtLogin)}
                  onChange={() => void toggleBackgroundSetting('openAtLogin')}
                />
                <span>{zh ? '开机自动启动伴侣桥接' : 'Launch companion at login'}</span>
              </label>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Phase 2: Authorized Local Projects */}
      {projectApi ? (
        <div className="space-y-2.5 border-t border-edge/70 pt-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
              <FolderGit2 className="size-3.5 text-fg-muted" aria-hidden />
              <span>{zh ? '已授权本地项目文件夹' : 'Authorized local project folders'}</span>
            </div>
            <Button
              type="button"
              variant="tonal"
              className="h-8 px-2.5 text-xs"
              disabled={addingProject}
              onClick={() => void handleAddProject()}
            >
              {addingProject ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden />
              ) : (
                <FolderPlus className="mr-1.5 size-3.5" aria-hidden />
              )}
              {zh ? '授权项目目录' : 'Authorize project'}
            </Button>
          </div>

          {projects.length === 0 ? (
            <div className="space-y-1.5 rounded-lg border border-dashed border-edge px-3 py-2.5 text-xs text-fg-muted">
              <p className="font-medium text-fg">
                {zh ? '3 步开启出门手机远程开发：' : '3 steps to enable mobile remote coding:'}
              </p>
              <ol className="list-inside list-decimal space-y-0.5 text-[11px] leading-relaxed">
                <li>{zh ? '点击右上角「授权项目目录」选择常用本地代码仓库（自动硬屏蔽 .env 与私钥）' : 'Click “Authorize project” to add a local repository (.env & keys are always blocked)'}</li>
                <li>{zh ? '将权限调为「读写 + 跑命令」，按需勾选本机 Claude Code / Codex 与 Worktree 隔离' : 'Set tier to “Edit + Exec” and optionally enable local Claude Code / Codex with Git Worktree'}</li>
                <li>{zh ? '开启上方「出门无值守模式」，出门后在手机/Web 直接用云端 Ada 指挥本机干活' : 'Enable “Unattended mode” above to drive your computer remotely from mobile or web'}</li>
              </ol>
            </div>
          ) : (
            <ul className="space-y-2">
              {projects.map((proj) => (
                <li
                  key={proj.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge bg-surface-panel px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-fg">{proj.label}</div>
                    <div className="truncate text-[11px] text-fg-subtle">{proj.path}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Select
                      value={proj.tier}
                      disabled={busyId === proj.id}
                      onChange={(event) => void handleTierChange(proj.id, event.target.value as ProjectTier)}
                      aria-label={zh ? '项目权限级别' : 'Project permission tier'}
                      className="h-8 min-w-[132px] text-xs"
                    >
                      <SelectOption value="read_only">{zh ? '只读检索' : 'Read only'}</SelectOption>
                      <SelectOption value="code_edit">{zh ? '代码读写' : 'Code edit'}</SelectOption>
                      <SelectOption value="dev_exec">{zh ? '读写 + 跑命令' : 'Edit + Exec'}</SelectOption>
                    </Select>
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-8 px-2 text-xs"
                      disabled={busyId === proj.id}
                      onClick={() => void handleRemoveProject(proj.id)}
                      aria-label={zh ? '移除项目授权' : 'Remove project authorization'}
                    >
                      <Trash2 className="size-3.5 text-fg-muted hover:text-danger-fg" aria-hidden />
                    </Button>
                  </div>
                  {proj.tier === 'dev_exec' && projectApi?.updateCodingPolicy ? (
                    <div className="mt-1 flex w-full flex-wrap items-center gap-3 border-t border-edge/50 pt-1.5 text-[11px] text-fg-muted">
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          className="accent-accent"
                          disabled={busyId === proj.id}
                          checked={Boolean(proj.allowCodingAgent)}
                          onChange={(e) => void handleCodingPolicyChange(proj.id, { allowCodingAgent: e.target.checked })}
                        />
                        <Terminal className="size-3 text-fg-subtle" aria-hidden />
                        <span>{zh ? '允许云端调度本机 Claude Code / Codex' : 'Allow local Claude Code / Codex'}</span>
                      </label>
                      {proj.allowCodingAgent ? (
                        <label className="inline-flex cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            className="accent-accent"
                            disabled={busyId === proj.id}
                            checked={proj.isolateWorktree !== false}
                            onChange={(e) => void handleCodingPolicyChange(proj.id, { isolateWorktree: e.target.checked })}
                          />
                          <span>{zh ? 'Git Worktree 隔离改动' : 'Isolate in Git Worktree'}</span>
                        </label>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {/* Phase 3 & 4: Local Chrome Extension Bridge */}
      <div className="space-y-2.5 border-t border-edge/70 pt-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
            <Globe className="size-3.5 text-fg-muted" aria-hidden />
            <span>{zh ? '本机已登录 Chrome 扩展桥接' : 'Local logged-in Chrome extension bridge'}</span>
            {endpointApi ? (
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] ${
                  status?.chromeConnected
                    ? 'bg-success-soft text-success-fg'
                    : 'bg-surface-panel text-fg-subtle'
                }`}
              >
                {status?.chromeConnected
                  ? zh ? '桌面伴侣已自动连上 Chrome' : 'Auto-bridged via Desktop'
                  : zh ? '等待本机 Chrome 扩展' : 'Waiting for Chrome ext'}
              </span>
            ) : null}
          </div>
          <Button
            type="button"
            variant="tonal"
            className="h-8 px-2.5 text-xs"
            disabled={pairingBusy}
            onClick={() => void handleGenerateChromeCode()}
          >
            {pairingBusy ? (
              <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden />
            ) : (
              <KeyRound className="mr-1.5 size-3.5" aria-hidden />
            )}
            {zh ? '生成独立 Chrome 配对码' : 'Pair Chrome directly'}
          </Button>
        </div>

        <p className="text-xs text-fg-muted">
          {zh
            ? '当云端浏览器遇到强风控或需要已登录态时，可自动或一键切换至你本机的 Chrome（独立 XOPC 标签页组隔离，不碰其他隐私标签页）。'
            : 'Automatically or on-demand route anti-bot or authenticated sites to your real Chrome inside an isolated XOPC tab group.'}
        </p>

        {pairingCode ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/30 bg-surface-panel px-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="text-[11px] text-fg-muted">
                {zh ? '5 分钟一次性云端 Chrome 配对码（粘贴到扩展侧边栏即可直连，无需桌面端）：' : 'One-time 5-minute Chrome pairing code (paste in extension side panel):'}
              </div>
              <code className="mt-0.5 block truncate font-mono text-xs text-fg">{pairingCode}</code>
            </div>
            <Button type="button" variant="tonal" className="h-8 px-2.5 text-xs" onClick={() => void handleCopyCode()}>
              {copiedCode ? <Check className="mr-1 size-3.5" aria-hidden /> : <Copy className="mr-1 size-3.5" aria-hidden />}
              {copiedCode ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}
            </Button>
          </div>
        ) : null}

        {pairedChrome.length > 0 ? (
          <ul className="space-y-1.5">
            {pairedChrome.map((dev) => (
              <li
                key={dev.deviceId}
                className="flex items-center justify-between gap-2 rounded-lg border border-edge bg-surface-panel px-3 py-1.5 text-xs"
              >
                <span className="truncate text-fg">{dev.displayName}</span>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  disabled={busyId === dev.deviceId}
                  onClick={() => void handleRevokeChrome(dev.deviceId)}
                >
                  <Trash2 className="mr-1 size-3 text-fg-muted" aria-hidden />
                  {zh ? '吊销' : 'Revoke'}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {auditEntries.length > 0 ? (
        <div className="space-y-2 border-t border-edge/70 pt-3.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
            <History className="size-3.5 text-fg-muted" aria-hidden />
            <span>{zh ? '最近云端本机调用审计' : 'Recent local execution audit'}</span>
          </div>
          <ul className="max-h-36 space-y-1 overflow-y-auto">
            {auditEntries.map((entry, idx) => (
              <li
                key={`${entry.ts}-${idx}`}
                className="flex items-center justify-between gap-2 rounded border border-edge/60 bg-surface-panel/60 px-2.5 py-1 text-[11px]"
              >
                <span className="truncate font-mono text-fg">
                  {entry.toolName.replace(/^desktop\./, '')}: {entry.summary}
                </span>
                <span className={`shrink-0 ${entry.ok ? 'text-success-fg' : 'text-warning-fg'}`}>
                  {entry.ok ? (zh ? '完成' : 'OK') : entry.error ?? (zh ? '拦截' : 'Blocked')}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="flex items-center gap-1.5 text-xs text-danger-fg">
          <ShieldAlert className="size-3.5 shrink-0" aria-hidden />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}
