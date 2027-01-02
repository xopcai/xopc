import { Cloud, Download, FileCheck2, FolderPlus, GitBranch, Laptop, Loader2, Lock, PauseCircle, PlayCircle, RefreshCw, Settings, ShieldAlert, WifiOff } from 'lucide-react';
import { memo, useContext, useState } from 'react';
import { UNSAFE_NavigationContext } from 'react-router-dom';
import { useSWRConfig } from 'swr';

import type { ToolUseContent } from '@/features/chat/messages/messages.types';
import { parseToolResult } from '@/features/chat/tool-results/parse-tool-result';
import { executionTargetPath } from '@/features/endpoint-tools/execution-device-picker';
import { managedDevicesKey } from '@/features/endpoint-tools/management-api';
import { CLOUD_COMPANION_DEVICES_KEY } from '@/features/gateway/use-cloud-companion-devices';
import { openDesktopSystemSettingsPane } from '@/lib/app-link';
import { isCloudModeEnabled, setCloudCompanionPaused } from '@/lib/cloud-mode';
import { cn } from '@/lib/cn';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { ExecutionJobCard } from './execution-job-card';

export interface ExportedCloudArtifact {
  artifactUri: string;
  sha256: string;
  size: number;
  mimeType: string;
  fileName: string;
}

export interface OfflinePrivateEndpointNotice {
  endpointId: string;
  kind: string;
  displayName: string;
}

export interface LocalCompanionExecutionNotice {
  status: 'running' | 'ready';
  deviceName?: string;
  projectLabel?: string;
  worktreeBranch?: string;
  driver?: string;
  needsFolderAuth?: boolean;
  permissionDenied?: boolean;
}

export interface OfflineLocalCompanionNotice {
  reason: 'offline' | 'paused' | 'screen_locked';
  deviceId?: string;
  deviceName?: string;
}

export interface CloudEndpointTurnState {
  cloudWorkspaceStatus: 'running' | 'ready' | null;
  localCompanion: LocalCompanionExecutionNotice | null;
  offlineLocalCompanion: OfflineLocalCompanionNotice | null;
  executionJobIds: string[];
  artifacts: ExportedCloudArtifact[];
  offlinePersonalEndpoint: OfflinePrivateEndpointNotice | null;
}

const SANDBOX_WORKSPACE_TOOLS = new Set([
  'sandbox_list_dir',
  'sandbox_read_file',
  'sandbox_write_file',
  'sandbox_exec_command',
]);

const LOCAL_COMPANION_TOOLS = new Set([
  'companion_project_list',
  'companion_project_read',
  'companion_project_grep',
  'companion_project_git',
  'companion_project_edit',
  'companion_project_exec',
  'companion_coding_run',
  'companion_coding_status',
  'companion_coding_diff',
  'companion_coding_cancel',
]);

const COMPANION_AUTH_ERRORS = new Set([
  'PROJECT_NOT_FOUND',
  'PROJECT_WRITE_FORBIDDEN',
  'PROJECT_EXEC_FORBIDDEN',
  'PROJECT_PATH_DENIED',
  'PROJECT_CODING_FORBIDDEN',
  'PROJECT_CODING_DISABLED',
  'COMPANION_PERMISSION_DENIED',
]);

const ARTIFACT_TOOLS = new Set([
  'endpoint_export_artifact',
  'endpoint_import_artifact',
]);

const PERSONAL_ENDPOINT_KINDS = new Set(['desktop', 'mobile', 'bridge', 'browser']);

const OFFLINE_TAG_RE = /\[ENDPOINT_OFFLINE\s+endpointId=([^\s\]]+)\s+kind=([^\s\]]+)\s+displayName=([^\s\]]+)\]/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function inferEndpointKindFromBlock(block: ToolUseContent, details: Record<string, unknown> | null): string | undefined {
  if (typeof details?.endpointKind === 'string' && details.endpointKind.trim()) {
    return details.endpointKind.trim();
  }
  const inputRec = asRecord(block.input);
  const rawEndpointId = typeof details?.endpointId === 'string'
    ? details.endpointId
    : typeof inputRec?.endpointId === 'string'
      ? inputRec.endpointId
      : '';
  if (rawEndpointId.includes(':')) {
    const [prefix, suffix] = rawEndpointId.split(':', 2);
    if (PERSONAL_ENDPOINT_KINDS.has(suffix) || suffix === 'sandbox') return suffix;
    if (PERSONAL_ENDPOINT_KINDS.has(prefix) || prefix === 'sandbox') return prefix;
  }
  return undefined;
}

function parseArtifactRecord(raw: unknown, fallbackPath?: string): ExportedCloudArtifact | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const sha256 = typeof rec.sha256 === 'string' ? rec.sha256.toLowerCase() : '';
  const artifactUri = typeof rec.artifactUri === 'string' ? rec.artifactUri : '';
  if (!/^[a-f0-9]{64}$/.test(sha256) || !artifactUri.startsWith('artifact://sha256/')) {
    return null;
  }
  const size = typeof rec.size === 'number' && Number.isFinite(rec.size) ? rec.size : 0;
  const mimeType = typeof rec.mimeType === 'string' && rec.mimeType.trim()
    ? rec.mimeType.trim()
    : 'application/octet-stream';
  const rawName = typeof rec.fileName === 'string' && rec.fileName.trim()
    ? rec.fileName.trim()
    : fallbackPath
      ? fallbackPath.replace(/\\/g, '/').split('/').pop() || `${sha256.slice(0, 12)}.bin`
      : `${sha256.slice(0, 12)}.bin`;
  return {
    artifactUri,
    sha256,
    size,
    mimeType,
    fileName: rawName,
  };
}

export function formatArtifactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function extractCloudEndpointTurnState(
  blocks: ReadonlyArray<ToolUseContent>,
): CloudEndpointTurnState {
  let sawSandboxRunning = false;
  let sawSandboxDone = false;
  let localCompanion = null as LocalCompanionExecutionNotice | null;
  let offlineLocalCompanion = null as OfflineLocalCompanionNotice | null;
  const executionJobIds = new Set<string>();
  const artifactsBySha = new Map<string, ExportedCloudArtifact>();
  let offlinePersonalEndpoint: OfflinePrivateEndpointNotice | null = null;

  for (const block of blocks) {
    const parsed = parseToolResult(block.result);
    const liveDetails = asRecord(block.details);
    const mergedDetails = { ...(asRecord(parsed.details) ?? {}), ...(liveDetails ?? {}) };
    const inferredKind = inferEndpointKindFromBlock(block, mergedDetails);

    if (block.name === 'sandbox_exec_command' && typeof mergedDetails.jobId === 'string') {
      executionJobIds.add(mergedDetails.jobId);
    }
    const isCompanionStep = LOCAL_COMPANION_TOOLS.has(block.name) || mergedDetails.executionTarget === 'local_companion';
    if (isCompanionStep) {
      const deviceName = typeof mergedDetails.deviceName === 'string' ? mergedDetails.deviceName : undefined;
      const deviceId = typeof mergedDetails.deviceId === 'string' ? mergedDetails.deviceId : undefined;
      const projectLabel = typeof mergedDetails.projectLabel === 'string' ? mergedDetails.projectLabel : undefined;
      const worktreeBranch = typeof mergedDetails.worktreeBranch === 'string' ? mergedDetails.worktreeBranch : undefined;
      const driver = typeof mergedDetails.driver === 'string' ? mergedDetails.driver : undefined;
      if (typeof mergedDetails.jobId === 'string' && mergedDetails.jobId.trim()) {
        executionJobIds.add(mergedDetails.jobId.trim());
      }
      const rawReason = mergedDetails.offlineReason;
      let parsedBodyOk: boolean | undefined;
      let parsedBodyError = '';
      let parsedEmptyProjects = false;
      if (parsed.text) {
        try {
          const json = JSON.parse(parsed.text) as { ok?: boolean; error?: unknown; projects?: unknown };
          if (typeof json.ok === 'boolean') parsedBodyOk = json.ok;
          if (json.ok === false && typeof json.error === 'string') parsedBodyError = json.error;
          if (block.name === 'companion_project_list' && json.ok === true && Array.isArray(json.projects) && json.projects.length === 0) {
            parsedEmptyProjects = true;
          }
        } catch {
          /* ignore non-JSON partial output */
        }
      }
      const permissionDenied = mergedDetails.permissionDenied === true || parsedBodyError === 'COMPANION_PERMISSION_DENIED';
      const needsFolderAuth = Boolean(
        mergedDetails.needsFolderAuth === true
          || permissionDenied
          || COMPANION_AUTH_ERRORS.has(parsedBodyError)
          || parsedEmptyProjects,
      );
      const offlineReason: 'offline' | 'paused' | 'screen_locked' | null =
        rawReason === 'paused' || parsedBodyError === 'COMPANION_PAUSED'
          ? 'paused'
          : rawReason === 'screen_locked' || parsedBodyError === 'COMPANION_SCREEN_LOCKED'
            ? 'screen_locked'
            : rawReason === 'offline' || parsedBodyError === 'COMPANION_OFFLINE'
              ? 'offline'
              : null;

      if (offlineReason) {
        offlineLocalCompanion = { reason: offlineReason, deviceId, deviceName };
      } else if (permissionDenied || (block.status !== 'error' && block.activity?.status !== 'failed')) {
        const running = block.status === 'running' || block.activity?.status === 'running';
        const prev: LocalCompanionExecutionNotice | null = localCompanion;
        const succeededTargetedOp = !running
          && !needsFolderAuth
          && !permissionDenied
          && parsedBodyOk !== false
          && (Boolean(projectLabel) || block.name !== 'companion_project_list');
        const nextNeedsFolderAuth = succeededTargetedOp ? false : Boolean(needsFolderAuth || prev?.needsFolderAuth);
        const nextPermissionDenied = succeededTargetedOp ? false : Boolean(permissionDenied || prev?.permissionDenied);
        localCompanion = {
          status: running ? 'running' : 'ready',
          deviceName: deviceName ?? prev?.deviceName,
          projectLabel: projectLabel ?? prev?.projectLabel,
          worktreeBranch: worktreeBranch ?? prev?.worktreeBranch,
          driver: driver ?? prev?.driver,
          ...(nextNeedsFolderAuth ? { needsFolderAuth: true } : {}),
          ...(nextPermissionDenied ? { permissionDenied: true } : {}),
        };
      }
    }

    const isSandboxStep = SANDBOX_WORKSPACE_TOOLS.has(block.name)
      ? !inferredKind || inferredKind === 'sandbox'
      : ARTIFACT_TOOLS.has(block.name) && inferredKind === 'sandbox';

    if (isSandboxStep && block.status !== 'error' && block.activity?.status !== 'failed') {
      if (block.status === 'running' || block.activity?.status === 'running') {
        sawSandboxRunning = true;
      } else {
        sawSandboxDone = true;
      }
    }

    if (block.name === 'endpoint_export_artifact') {
      const inputRec = asRecord(block.input);
      const fallbackPath = typeof inputRec?.relativePath === 'string' ? inputRec.relativePath : undefined;
      let candidate = parseArtifactRecord(mergedDetails.artifact, fallbackPath);
      if (!candidate && parsed.text) {
        try {
          const body = JSON.parse(parsed.text) as { ok?: boolean; result?: unknown };
          if (body?.ok && body.result) {
            candidate = parseArtifactRecord(body.result, fallbackPath);
          }
        } catch {
          // Ignore non-JSON partial output
        }
      }
      if (candidate) {
        artifactsBySha.set(candidate.sha256, candidate);
      }
    }

    const isFailed = block.status === 'error' || block.activity?.status === 'failed';
    const isEndpointTool = SANDBOX_WORKSPACE_TOOLS.has(block.name)
      || ARTIFACT_TOOLS.has(block.name)
      || Boolean(inferredKind);

    if (isEndpointTool && isFailed && inferredKind !== 'sandbox') {
      const errorCorpus = `${parsed.text || ''} ${typeof block.result === 'string' ? block.result : ''}`;
      const tagMatch = errorCorpus.match(OFFLINE_TAG_RE);
      if (tagMatch) {
        const [, endpointId, kind, encodedName] = tagMatch;
        if (kind !== 'sandbox') {
          let displayName = encodedName;
          try {
            displayName = decodeURIComponent(encodedName);
          } catch {
            // Keep raw string if malformed URI component
          }
          offlinePersonalEndpoint = { endpointId, kind, displayName };
        }
      } else if (
        errorCorpus.includes('ENDPOINT_OFFLINE')
        && inferredKind
      ) {
        const endpointId = typeof mergedDetails.endpointId === 'string' ? mergedDetails.endpointId : inferredKind;
        offlinePersonalEndpoint = {
          endpointId,
          kind: inferredKind,
          displayName: endpointId,
        };
      }
    }
  }

  return {
    cloudWorkspaceStatus: sawSandboxRunning ? 'running' : sawSandboxDone ? 'ready' : null,
    localCompanion,
    offlineLocalCompanion,
    executionJobIds: [...executionJobIds],
    artifacts: [...artifactsBySha.values()],
    offlinePersonalEndpoint,
  };
}

export const CloudEndpointTurnCards = memo(function CloudEndpointTurnCards({
  state,
  conversationId,
  readonly = false,
}: {
  state: CloudEndpointTurnState;
  conversationId?: string | null;
  readonly?: boolean;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const cloudMode = useGatewayStore((s) => s.cloudMode) || isCloudModeEnabled();
  const navContext = useContext(UNSAFE_NavigationContext);
  const { mutate } = useSWRConfig();
  const [downloadingSha, setDownloadingSha] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [switchingCloud, setSwitchingCloud] = useState(false);
  const [switchedToCloud, setSwitchedToCloud] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [resumingCompanion, setResumingCompanion] = useState(false);
  const [resumedCompanion, setResumedCompanion] = useState(false);
  const [authorizingFolder, setAuthorizingFolder] = useState(false);
  const [authorizedFolder, setAuthorizedFolder] = useState(false);
  const [openingFullDisk, setOpeningFullDisk] = useState(false);

  const navigateToRoute = (route: string) => {
    if (navContext?.navigator) {
      navContext.navigator.push(route);
      return;
    }
    window.location.hash = route.startsWith('#') ? route : `#${route}`;
  };

  const canAuthorizeDesktopFolder = Boolean(window.electronAPI?.projectMounts?.add);
  const canOpenDesktopSystemSettings = Boolean(window.electronAPI?.system?.openPrivacy);

  const localCompanion = cloudMode ? state.localCompanion : null;
  const offlineLocalCompanion = cloudMode ? state.offlineLocalCompanion : null;
  const cloudWorkspaceStatus = cloudMode ? state.cloudWorkspaceStatus : null;

  const executionJobIds = state.executionJobIds;
  const showLegacyCompanionStrip = Boolean(
    localCompanion && (executionJobIds.length === 0 || localCompanion.needsFolderAuth),
  );
  const hasContent = Boolean(
    cloudWorkspaceStatus
      || localCompanion
      || offlineLocalCompanion
      || executionJobIds.length > 0
      || state.artifacts.length > 0
      || state.offlinePersonalEndpoint,
  );
  if (!hasContent) return null;

  const handleDownload = async (artifact: ExportedCloudArtifact) => {
    if (downloadingSha) return;
    setDownloadingSha(artifact.sha256);
    setDownloadError(null);
    try {
      const res = await fetchJson<{
        ok: boolean;
        payload?: { downloadUrl: string };
      }>(apiUrl(`/api/endpoint-tools/artifacts/${encodeURIComponent(artifact.sha256)}/download-grant`), {
        method: 'POST',
        body: JSON.stringify({ fileName: artifact.fileName }),
      });
      const downloadUrl = res.payload?.downloadUrl;
      if (!downloadUrl) throw new Error('Missing download URL');
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = artifact.fileName;
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch {
      setDownloadError(zh ? '获取下载链接失败，请稍后重试' : 'Failed to prepare download link. Please retry.');
    } finally {
      setDownloadingSha(null);
    }
  };

  const handleSwitchToCloudWorkspace = async () => {
    const targetPath = executionTargetPath(conversationId);
    if (!targetPath || switchingCloud) return;
    setSwitchingCloud(true);
    try {
      await fetchJson(targetPath, { method: 'DELETE' });
      await mutate(targetPath, null, { revalidate: false });
      setSwitchedToCloud(true);
    } finally {
      setSwitchingCloud(false);
    }
  };

  const handleRecheckDevice = async () => {
    if (rechecking) return;
    setRechecking(true);
    try {
      const targetPath = executionTargetPath(conversationId);
      await Promise.all([
        mutate(managedDevicesKey()),
        mutate(CLOUD_COMPANION_DEVICES_KEY),
        ...(targetPath ? [mutate(targetPath)] : []),
      ]);
    } finally {
      setRechecking(false);
    }
  };

  const handleResumeLocalCompanion = async (deviceId: string) => {
    if (resumingCompanion) return;
    setResumingCompanion(true);
    try {
      const ok = await setCloudCompanionPaused(deviceId, false);
      if (ok) {
        setResumedCompanion(true);
        await mutate(CLOUD_COMPANION_DEVICES_KEY);
      }
    } finally {
      setResumingCompanion(false);
    }
  };

  const handleAuthorizeLocalFolder = async () => {
    const addProject = window.electronAPI?.projectMounts?.add;
    if (!addProject || authorizingFolder) return;
    setAuthorizingFolder(true);
    try {
      const added = await addProject({ tier: 'read_only' });
      if (added) {
        setAuthorizedFolder(true);
        await mutate(CLOUD_COMPANION_DEVICES_KEY);
      }
    } catch {
      navigateToRoute('/capabilities/devices');
    } finally {
      setAuthorizingFolder(false);
    }
  };

  const handleOpenFullDiskSettings = async () => {
    if (openingFullDisk) return;
    setOpeningFullDisk(true);
    try {
      const opened = await openDesktopSystemSettingsPane('fullDisk');
      if (!opened) navigateToRoute('/settings/system');
    } finally {
      setOpeningFullDisk(false);
    }
  };

  return (
    <div className="flex flex-col gap-2" data-cloud-endpoint-turn-cards>
      {executionJobIds.map((jobId) => (
        <ExecutionJobCard key={jobId} jobId={jobId} readonly={readonly} />
      ))}
      {showLegacyCompanionStrip && localCompanion ? (
        <div className="flex flex-wrap items-center gap-2">
          <div
            data-local-companion-strip={localCompanion.status}
            className="inline-flex w-fit max-w-full flex-wrap items-center gap-1.5 rounded-lg border border-edge-subtle bg-surface-inset px-2.5 py-1 text-xs text-fg-muted"
          >
            {localCompanion.status === 'running' ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin text-accent-fg" aria-hidden />
            ) : (
              <Laptop className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
            )}
            <span className="truncate font-medium text-fg">
              {localCompanion.deviceName ?? (zh ? '本机伴侣' : 'Local Companion')}
            </span>
            {localCompanion.projectLabel ? (
              <span className="truncate text-fg-muted">· {localCompanion.projectLabel}</span>
            ) : null}
            {localCompanion.driver ? (
              <span className="rounded bg-surface-panel px-1.5 py-0.5 font-mono text-[10px] text-fg">
                {localCompanion.driver}
              </span>
            ) : null}
            {localCompanion.worktreeBranch ? (
              <span className="inline-flex items-center gap-1 font-mono text-[11px] text-fg-subtle">
                <GitBranch className="size-3 shrink-0" aria-hidden />
                {localCompanion.worktreeBranch}
              </span>
            ) : null}
          </div>
          {!readonly && localCompanion.needsFolderAuth ? (
            <div className="flex flex-wrap items-center gap-1.5" data-local-companion-auth-actions>
              {canAuthorizeDesktopFolder ? (
                <button
                  type="button"
                  disabled={authorizingFolder || authorizedFolder}
                  onClick={() => void handleAuthorizeLocalFolder()}
                  className={cn(
                    'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60',
                    authorizedFolder
                      ? 'border border-edge bg-surface-inset text-fg-muted'
                      : 'bg-accent text-white hover:opacity-95',
                  )}
                >
                  {authorizingFolder ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  ) : (
                    <FolderPlus className="size-3.5" aria-hidden />
                  )}
                  <span>
                    {authorizedFolder
                      ? (zh ? '已授权目录，请重试' : 'Folder authorized — retry')
                      : (zh ? '授权本地目录' : 'Authorize folder')}
                  </span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => navigateToRoute('/capabilities/devices')}
                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <Settings className="size-3.5" aria-hidden />
                <span>{zh ? '前往伴侣设置' : 'Companion settings'}</span>
              </button>
              {localCompanion.permissionDenied && canOpenDesktopSystemSettings ? (
                <button
                  type="button"
                  disabled={openingFullDisk}
                  onClick={() => void handleOpenFullDiskSettings()}
                  className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60"
                >
                  <ShieldAlert className="size-3.5" aria-hidden />
                  <span>{zh ? '打开完全磁盘访问' : 'Open Full Disk Access'}</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {offlineLocalCompanion ? (
        <div
          data-offline-local-companion={offlineLocalCompanion.reason}
          className="rounded-xl border border-warning/30 bg-warning-soft/30 p-3.5 text-xs"
        >
          <div className="flex items-start gap-2.5">
            {offlineLocalCompanion.reason === 'paused' ? (
              <PauseCircle className="mt-0.5 size-4 shrink-0 text-warning-fg" aria-hidden />
            ) : offlineLocalCompanion.reason === 'screen_locked' ? (
              <Lock className="mt-0.5 size-4 shrink-0 text-warning-fg" aria-hidden />
            ) : (
              <WifiOff className="mt-0.5 size-4 shrink-0 text-warning-fg" aria-hidden />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-medium text-fg">
                {offlineLocalCompanion.reason === 'paused'
                  ? (zh
                      ? `本机伴侣「${offlineLocalCompanion.deviceName ?? 'Mac'}」已暂停（Kill Switch）`
                      : `Local Companion “${offlineLocalCompanion.deviceName ?? 'Desktop'}” is paused (Kill Switch)`)
                  : offlineLocalCompanion.reason === 'screen_locked'
                    ? (zh
                        ? `本机伴侣「${offlineLocalCompanion.deviceName ?? 'Mac'}」已锁屏拦截`
                        : `Local Companion “${offlineLocalCompanion.deviceName ?? 'Desktop'}” is screen-locked`)
                    : (zh
                        ? '本机伴侣当前离线，未在云端盲猜本地仓库'
                        : 'Local Companion is offline — skipped reading local repo')}
              </p>
              <p className="leading-relaxed text-fg-muted">
                {offlineLocalCompanion.reason === 'paused'
                  ? (zh
                      ? '可以一键远程恢复本机桥接并重试，或切换至云端沙箱处理便携任务。'
                      : 'Resume the remote bridge below and retry, or continue portable work in Cloud Sandbox.')
                  : offlineLocalCompanion.reason === 'screen_locked'
                    ? (zh
                        ? '请在桌面端开启「出门无值守模式（锁屏允许项目读写）」以支持锁屏远程访问，或改在云端沙箱处理。'
                        : 'Enable “Unattended mode while locked” in Desktop Settings for lock-screen project access, or continue in Cloud Sandbox.')
                    : (zh
                        ? '打开桌面端登录 XOPC Cloud 后将自动秒连；便携脚本或公开仓库可直接回退到云端沙箱执行。'
                        : 'Open XOPC Desktop to reconnect automatically, or run portable tasks / GitHub clones in Cloud Sandbox.')}
              </p>
              {!readonly ? (
                <div className="flex flex-wrap items-center gap-2 pt-1.5">
                  {offlineLocalCompanion.reason === 'paused' && offlineLocalCompanion.deviceId ? (
                    <button
                      type="button"
                      disabled={resumingCompanion || resumedCompanion}
                      onClick={() => void handleResumeLocalCompanion(offlineLocalCompanion.deviceId!)}
                      className={cn(
                        'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60',
                        resumedCompanion
                          ? 'border border-edge bg-surface-inset text-fg-muted'
                          : 'bg-accent text-white hover:opacity-95',
                      )}
                    >
                      <PlayCircle className="size-3.5" aria-hidden />
                      <span>
                        {resumedCompanion
                          ? (zh ? '已远程恢复，请重试' : 'Resumed — retry now')
                          : (zh ? '一键远程恢复桥接' : 'Resume bridge remotely')}
                      </span>
                    </button>
                  ) : null}
                  {conversationId ? (
                    <button
                      type="button"
                      disabled={switchingCloud || switchedToCloud}
                      onClick={() => void handleSwitchToCloudWorkspace()}
                      className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-60"
                    >
                      <Cloud className="size-3.5" aria-hidden />
                      <span>
                        {switchedToCloud
                          ? (zh ? '已切换至云端沙箱' : 'Switched to Cloud Sandbox')
                          : (zh ? '改用云端沙箱' : 'Use Cloud Sandbox')}
                      </span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => navigateToRoute('/capabilities/devices')}
                    className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Settings className="size-3.5" aria-hidden />
                    <span>{zh ? '前往伴侣设置' : 'Companion settings'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={rechecking}
                    onClick={() => void handleRecheckDevice()}
                    className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50"
                  >
                    <RefreshCw className={cn('size-3.5', rechecking && 'animate-spin')} aria-hidden />
                    <span>{zh ? '刷新状态' : 'Recheck'}</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
      {cloudWorkspaceStatus ? (
        <div
          data-cloud-workspace-strip={cloudWorkspaceStatus}
          className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-lg border border-edge-subtle bg-surface-inset px-2.5 py-1 text-xs text-fg-muted"
        >
          {cloudWorkspaceStatus === 'running' ? (
            <Loader2 className="size-3.5 shrink-0 animate-spin text-accent-fg" aria-hidden />
          ) : (
            <Cloud className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
          )}
          <span className="truncate">
            {cloudWorkspaceStatus === 'running'
              ? (zh ? '正在唤醒并使用云工作区处理…' : 'Running in Cloud Workspace…')
              : (zh ? '云工作区已就绪 · 空闲自动休眠不计费' : 'Cloud Workspace ready · auto-hibernates at $0 idle')}
          </span>
        </div>
      ) : null}

      {state.artifacts.map((artifact) => {
        const isDownloading = downloadingSha === artifact.sha256;
        return (
          <div
            key={artifact.sha256}
            data-endpoint-artifact-card={artifact.sha256}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-edge bg-surface-panel px-3.5 py-2.5"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-fg">
                <FileCheck2 className="size-4" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-fg" title={artifact.fileName}>
                  {artifact.fileName}
                </p>
                <p className="truncate text-xs text-fg-muted">
                  {formatArtifactBytes(artifact.size)} · {artifact.mimeType}
                </p>
              </div>
            </div>
            {!readonly ? (
              <button
                type="button"
                disabled={isDownloading}
                onClick={() => void handleDownload(artifact)}
                className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-edge bg-surface-inset px-3 text-xs font-medium text-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
              >
                {isDownloading ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                ) : (
                  <Download className="size-3.5" aria-hidden />
                )}
                <span>{zh ? '下载文件' : 'Download'}</span>
              </button>
            ) : null}
          </div>
        );
      })}

      {downloadError ? (
        <p role="alert" className="text-xs text-danger">
          {downloadError}
        </p>
      ) : null}

      {state.offlinePersonalEndpoint ? (
        <div
          data-offline-endpoint-recovery={state.offlinePersonalEndpoint.endpointId}
          className="rounded-xl border border-danger/30 bg-danger-soft/40 p-3.5 text-xs"
        >
          <div className="flex items-start gap-2.5">
            <WifiOff className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-medium text-fg">
                {zh
                  ? `设备「${state.offlinePersonalEndpoint.displayName}」当前离线，已停止执行`
                  : `Device “${state.offlinePersonalEndpoint.displayName}” is offline — execution stopped`}
              </p>
              <p className="leading-relaxed text-fg-muted">
                {zh
                  ? '为保护隐私与结果准确性，个人设备离线时不会在云端静默替身运行。你可以唤醒该设备后重试，或切换回云工作区继续处理。'
                  : 'To protect privacy and accuracy, personal device tasks never silently run on a cloud stand-in while offline. Wake the device or switch back to Cloud Workspace.'}
              </p>
              {!readonly ? (
                <div className="flex flex-wrap items-center gap-2 pt-1.5">
                  {conversationId ? (
                    <button
                      type="button"
                      disabled={switchingCloud || switchedToCloud}
                      onClick={() => void handleSwitchToCloudWorkspace()}
                      className={cn(
                        'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60',
                        switchedToCloud
                          ? 'border border-edge bg-surface-inset text-fg-muted'
                          : 'bg-accent text-white hover:opacity-95',
                      )}
                    >
                      <Cloud className="size-3.5" aria-hidden />
                      <span>
                        {switchedToCloud
                          ? (zh ? '已切换至云工作区' : 'Switched to Cloud Workspace')
                          : (zh ? '切换回云工作区' : 'Switch to Cloud Workspace')}
                      </span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={rechecking}
                    onClick={() => void handleRecheckDevice()}
                    className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
                  >
                    <RefreshCw className={cn('size-3.5', rechecking && 'animate-spin')} aria-hidden />
                    <span>{zh ? '刷新设备状态' : 'Recheck device'}</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
});
