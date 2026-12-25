import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';

import { resolveGatewayEffectiveHost } from '../../../../config/gateway-bind.js';
import { FileServiceError } from '../../../../files/file-service.js';
import { SessionShareService } from '../../../../share/session-share-service.js';
import type { getShareStore } from '../../../../share/share-store.js';
import { SHARE_CONFIG_DEFAULTS, type ShareConfig, type ShareRecord } from '../../../../share/share-types.js';
import { resolveShareUrl } from '../../../../share/share-url.js';
import { resolveSpaceMediaShare } from '../../../../space/repository.js';
import { loadCompactionSourceSnapshot } from '../../../../storage/sqlite/index.js';
import { resolveReverseProxyPublicUrl } from '../../../public-url.js';
import type { GatewayService } from '../../../service.js';

export type ShareStoreInstance = ReturnType<typeof getShareStore>;

export const legacyPlaybackSecret = randomBytes(32).toString('base64url');
export const SHARE_PLAYBACK_TTL_MS = 2 * 60 * 60_000;
const spaceVersionSource = z.object({ itemId: z.uuid(), versionId: z.uuid() });

const MAX_CONCURRENT_DOWNLOADS_PER_TOKEN = 5;
const activeDownloads = new Map<string, number>();
const activeZipStreams = new Map<string, number>();

export function getShareUrlContext(service: GatewayService) {
  const gateway = service.currentConfig.gateway;
  return {
    gatewayHost: resolveGatewayEffectiveHost(service.currentConfig),
    gatewayPort: gateway.port ?? 18790,
    reverseProxyPublicUrl: resolveReverseProxyPublicUrl(service.currentConfig),
  };
}

export function resolveShareConfig(service: GatewayService): Partial<ShareConfig> {
  const raw = (service.currentConfig.gateway as Record<string, unknown>)?.share;
  if (!raw || typeof raw !== 'object') return {};
  return raw as Partial<ShareConfig>;
}

export function thumbnailRenderContext(service: GatewayService) {
  const cfg = { ...SHARE_CONFIG_DEFAULTS, ...resolveShareConfig(service) };
  const port = service.currentConfig.gateway.port ?? 18790;
  // Always use loopback for the internal renderer — never the public tunnel URL.
  const internalBaseUrl = cfg.thumbnail.internalGatewayUrl ?? `http://127.0.0.1:${port}`;
  return { config: cfg.thumbnail, internalBaseUrl };
}

export function hashPrincipal(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 12);
}

export function acquireDownloadSlot(token: string): boolean {
  const current = activeDownloads.get(token) ?? 0;
  if (current >= MAX_CONCURRENT_DOWNLOADS_PER_TOKEN) return false;
  activeDownloads.set(token, current + 1);
  return true;
}

export function releaseDownloadSlot(token: string): void {
  const current = activeDownloads.get(token) ?? 0;
  if (current <= 1) activeDownloads.delete(token);
  else activeDownloads.set(token, current - 1);
}

export function acquireZipSlot(token: string, limit: number): boolean {
  const current = activeZipStreams.get(token) ?? 0;
  if (current >= limit) return false;
  activeZipStreams.set(token, current + 1);
  return true;
}

export function releaseZipSlot(token: string): void {
  const current = activeZipStreams.get(token) ?? 0;
  if (current <= 1) activeZipStreams.delete(token);
  else activeZipStreams.set(token, current - 1);
}

export function isPreviewableInline(mime: string, whitelist: string[]): boolean {
  return whitelist.includes(mime);
}

export function isRichSpaPreviewable(mime: string): boolean {
  return (
    mime === 'text/markdown' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  );
}

export function rfc5987ContentDisposition(disposition: 'inline' | 'attachment', fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  const utf8 = encodeURIComponent(fileName);
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

export async function getSpaceShareTarget(source: unknown) {
  const parsed = spaceVersionSource.safeParse(source);
  if (!parsed.success) throw new FileServiceError(400, 'Invalid library version');
  const result = await resolveSpaceMediaShare(parsed.data.itemId, parsed.data.versionId);
  if (!result) throw new FileServiceError(404, 'Library media version not found');
  return result;
}

export function createSessionShareSource(service: GatewayService) {
  return {
    getMetadata: (conversationId: string) => service.sessionIndexInstance.getSessionMetadata(conversationId),
    getSnapshot: async (conversationId: string) => loadCompactionSourceSnapshot(conversationId),
  };
}

export function createSessionShareService(
  service: GatewayService,
  store: ShareStoreInstance,
): SessionShareService {
  return new SessionShareService(store, createSessionShareSource(service));
}

export function buildLandingOg(service: GatewayService, record: ShareRecord) {
  const resolved = resolveShareUrl(record.token, getShareUrlContext(service));
  if (resolved.reachability !== 'public') return undefined;
  return {
    absoluteShareUrl: resolved.shareUrl,
    absoluteThumbnailUrl: `${resolved.shareUrl}/thumbnail`,
    title: record.fileName,
    description: record.description
      ?? (record.kind === 'session' ? `${record.messageCount} messages shared via xopc` : undefined),
  };
}

export function isSafeInlineSessionMime(mimeType: string): boolean {
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase();
  return normalized === 'image/png'
    || normalized === 'image/jpeg'
    || normalized === 'image/gif'
    || normalized === 'image/webp'
    || normalized?.startsWith('audio/') === true
    || normalized?.startsWith('video/') === true;
}

export function relPathFromAbs(workspaceRoot: string, abs: string): string {
  const root = workspaceRoot.replace(/[\\/]+$/, '');
  if (abs === root) return '.';
  if (abs.startsWith(`${root}/`)) return abs.slice(root.length + 1);
  if (abs.startsWith(`${root}\\`)) return abs.slice(root.length + 1).replace(/\\/g, '/');
  return abs.split(/[\\/]/).pop() ?? abs;
}

export async function resolveWorkspaceRootForShare(
  service: GatewayService,
  conversationId: string | undefined,
  agentId: string | undefined,
): Promise<string | null> {
  const cfg = service.currentConfig;

  if (conversationId) {
    try {
      return await service.sessions.getEffectiveWorkspacePath(conversationId);
    } catch {
      /* fall through to agentId */
    }
  }

  const { getWorkspacePath } = await import('../../../../config/workspace-path-helpers.js');
  const { resolveAgentWorkspaceDir, normalizeAgentId, resolveDefaultAgentId } = await import(
    '../../../../agent/agent-scope.js'
  );

  if (agentId) {
    const normalized = normalizeAgentId(agentId);
    return resolveAgentWorkspaceDir(normalized);
  }

  const root = getWorkspacePath(cfg);
  if (root) return root;

  const defaultId = resolveDefaultAgentId();
  return resolveAgentWorkspaceDir(defaultId);
}
