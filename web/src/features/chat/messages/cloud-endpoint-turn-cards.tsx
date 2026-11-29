import { Cloud, Download, FileCheck2, Loader2, RefreshCw, WifiOff } from 'lucide-react';
import { memo, useState } from 'react';
import { useSWRConfig } from 'swr';

import type { ToolUseContent } from '@/features/chat/messages/messages.types';
import { parseToolResult } from '@/features/chat/tool-results/parse-tool-result';
import { executionTargetPath } from '@/features/endpoint-tools/execution-device-picker';
import { managedDevicesKey } from '@/features/endpoint-tools/management-api';
import { cn } from '@/lib/cn';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';

export interface ExportedCloudArtifact {
  artifactUri: string;
  sha256: string;
  size: number;
  mimeType: string;
  fileName: string;
}

export interface OfflinePersonalEndpointNotice {
  endpointId: string;
  kind: string;
  displayName: string;
}

export interface CloudEndpointTurnState {
  cloudWorkspaceStatus: 'running' | 'ready' | null;
  artifacts: ExportedCloudArtifact[];
  offlinePersonalEndpoint: OfflinePersonalEndpointNotice | null;
}

const SANDBOX_WORKSPACE_TOOLS = new Set([
  'sandbox_list_dir',
  'sandbox_read_file',
  'sandbox_write_file',
  'sandbox_exec_command',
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
  const artifactsBySha = new Map<string, ExportedCloudArtifact>();
  let offlinePersonalEndpoint: OfflinePersonalEndpointNotice | null = null;

  for (const block of blocks) {
    const parsed = parseToolResult(block.result);
    const liveDetails = asRecord(block.details);
    const mergedDetails = { ...(asRecord(parsed.details) ?? {}), ...(liveDetails ?? {}) };
    const inferredKind = inferEndpointKindFromBlock(block, mergedDetails);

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
      (block.status === 'error' || block.activity?.status === 'failed')
      && errorCorpus.includes('ENDPOINT_OFFLINE')
      && inferredKind
      && inferredKind !== 'sandbox'
    ) {
      const endpointId = typeof mergedDetails.endpointId === 'string' ? mergedDetails.endpointId : inferredKind;
      offlinePersonalEndpoint = {
        endpointId,
        kind: inferredKind,
        displayName: endpointId,
      };
    }
  }

  return {
    cloudWorkspaceStatus: sawSandboxRunning ? 'running' : sawSandboxDone ? 'ready' : null,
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
  const { mutate } = useSWRConfig();
  const [downloadingSha, setDownloadingSha] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [switchingCloud, setSwitchingCloud] = useState(false);
  const [switchedToCloud, setSwitchedToCloud] = useState(false);
  const [rechecking, setRechecking] = useState(false);

  const hasContent = Boolean(
    state.cloudWorkspaceStatus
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
        ...(targetPath ? [mutate(targetPath)] : []),
      ]);
    } finally {
      setRechecking(false);
    }
  };

  return (
    <div className="flex flex-col gap-2" data-cloud-endpoint-turn-cards>
      {state.cloudWorkspaceStatus ? (
        <div
          data-cloud-workspace-strip={state.cloudWorkspaceStatus}
          className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-lg border border-edge-subtle bg-surface-inset px-2.5 py-1 text-xs text-fg-muted"
        >
          {state.cloudWorkspaceStatus === 'running' ? (
            <Loader2 className="size-3.5 shrink-0 animate-spin text-accent-fg" aria-hidden />
          ) : (
            <Cloud className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
          )}
          <span className="truncate">
            {state.cloudWorkspaceStatus === 'running'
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
