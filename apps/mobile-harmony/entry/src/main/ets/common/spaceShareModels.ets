export type XopcSpaceShareMode = 'snapshot' | 'collaborative';
export type XopcSpaceShareAccessPolicy = 'public_ro' | 'link_edit' | 'invite_only';
export type XopcSpaceShareCollaboratorRole = 'editor' | 'viewer';

export interface XopcSpaceShareMeta {
  subdomainSlug?: string;
  spaceMode: XopcSpaceShareMode;
  accessPolicy: XopcSpaceShareAccessPolicy;
  allowGuestSandboxPlay: boolean;
  allowRemix: boolean;
  allowedCollections: string[];
  lastCollabCursorMs?: number;
  lastSyncedAtMs?: number;
}

export interface XopcSpaceShareBinding {
  id: string;
  shareUrl: string;
  expiresAt: string;
  maxViews?: number;
  viewCount: number;
  snapshotRevision: number;
  title: string;
  description?: string;
  revoked: boolean;
  spaceMeta?: XopcSpaceShareMeta;
}

export interface XopcSpaceShareCollectionInfo {
  name: string;
  title?: string;
}

export interface XopcSpaceShareCollaborator {
  email: string;
  role: XopcSpaceShareCollaboratorRole;
  createdAt: string;
}

export interface XopcSpaceShareStatus {
  active: boolean;
  hostedShareConnected?: boolean;
  binding?: XopcSpaceShareBinding;
  collections: XopcSpaceShareCollectionInfo[];
  collaborators: XopcSpaceShareCollaborator[];
}

export interface XopcSpaceSharePublishRequest {
  spaceMode: XopcSpaceShareMode;
  accessPolicy: XopcSpaceShareAccessPolicy;
  allowGuestSandboxPlay: boolean;
  allowRemix: boolean;
  includeRealRecords: boolean;
  publicCollections: string[];
  appSlug?: string;
}

export interface XopcSpaceSharePolicyPatch {
  spaceMode: XopcSpaceShareMode;
  accessPolicy: XopcSpaceShareAccessPolicy;
  allowedCollections: string[];
}

export interface XopcSpaceShareInviteResponse {
  collaborator: XopcSpaceShareCollaborator;
  inviteCode: string;
  inviteUrl?: string;
}

export interface XopcSpaceShareSyncResponse {
  pulled: number;
  imported: number;
  skipped: number;
  pendingInboxCount: number;
  cursorMs: number;
}

export interface XopcSpaceRemoteBlueprintPreview {
  name: string;
  description: string;
  slug: string;
  icon?: string;
  uiFileCount: number;
  collectionCount: number;
  rawBlueprintJson: string;
}

export interface XopcSpaceBlueprintImportResponse {
  appId: string;
  extensionId: string;
  name: string;
  seededSampleCount: number;
  openRoute: string;
}

export const SPACE_SHARE_DEFAULT_HOST_SUFFIX: string = 'xopc.space';
export const SPACE_SHARE_BLUEPRINT_PATH: string = '/__space_api__/blueprint';

function extractUrlQueryParam(queryString: string): string {
  if (!queryString) return '';
  const parts = queryString.split('&');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.substring(0, eq);
    if (key === 'url') {
      const rawValue = part.substring(eq + 1);
      try {
        const decoded = decodeURIComponent(rawValue.replace(/\+/g, '%20')).trim();
        if (decoded.length > 0) return decoded;
      } catch (_err) {
        if (rawValue.trim().length > 0) return rawValue.trim();
      }
    }
  }
  return '';
}

function isImportWrapperUrl(raw: string): boolean {
  const lower = raw.toLowerCase();
  if (lower.startsWith('xopc://spaces/import?') || lower.startsWith('xopc://spaces/import/?')) {
    return true;
  }
  const match = /^https?:\/\/[^/?#@]+(?::\d+)?(\/[^?#]*)\?/.exec(lower);
  if (!match) return false;
  return match[1] === '/spaces/import' || match[1] === '/spaces/import/';
}

function unwrapNestedRemixUrl(raw: string): string {
  const hashMarker = '#/spaces/import?';
  const hashIdx = raw.indexOf(hashMarker);
  if (hashIdx >= 0) {
    const nested = extractUrlQueryParam(raw.substring(hashIdx + hashMarker.length));
    if (nested.length > 0) return nested;
  }
  if (isImportWrapperUrl(raw)) {
    const qIdx = raw.indexOf('?');
    if (qIdx >= 0) {
      const hashInQuery = raw.indexOf('#', qIdx);
      const queryOnly = hashInQuery >= 0 ? raw.substring(qIdx + 1, hashInQuery) : raw.substring(qIdx + 1);
      const nested = extractUrlQueryParam(queryOnly);
      if (nested.length > 0) return nested;
    }
  }
  return raw;
}

export function isValidSpaceCollaboratorEmail(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 200 || /\s/.test(trimmed)) return false;
  const parts = trimmed.split('@');
  if (parts.length !== 2 || parts[0].length === 0 || parts[1].length === 0) return false;
  const domainParts = parts[1].split('.');
  return domainParts.length >= 2 && domainParts.every((p: string): boolean => p.length > 0);
}

/**
 * Normalizes a user-pasted Space link (`https://slug.xopc.space`, bare host,
 * full blueprint URL, or `#/spaces/import?url=...` / `xopc://spaces/import?url=...`)
 * into the canonical `https://<host>/__space_api__/blueprint` endpoint.
 */
export function normalizeSpaceRemixBlueprintUrl(
  raw: string,
  allowedHostSuffix: string = SPACE_SHARE_DEFAULT_HOST_SUFFIX,
): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error('请输入 *.xopc.space 分享链接');
  }

  const unwrapped = unwrapNestedRemixUrl(trimmed);
  const candidate = unwrapped.indexOf('://') >= 0 ? unwrapped : 'https://' + unwrapped;
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#:@]+)(?::(\d+))?(?:[/?#].*)?$/.exec(candidate);
  if (!match) {
    throw new Error('链接格式无效，请粘贴完整的 https://xxx.xopc.space 链接');
  }

  const scheme = match[1].toLowerCase();
  const host = match[2].toLowerCase();
  const port = match[3] ?? '';
  if (scheme !== 'https' || host.length === 0) {
    throw new Error('链接格式无效，请粘贴完整的 https://xxx.xopc.space 链接');
  }

  let suffix = allowedHostSuffix.toLowerCase();
  while (suffix.startsWith('.')) {
    suffix = suffix.substring(1);
  }
  if (host !== suffix && !host.endsWith('.' + suffix)) {
    throw new Error('仅支持来自 *.' + suffix + ' 的 Space 蓝图链接');
  }

  const portPart = port.length > 0 ? ':' + port : '';
  return 'https://' + host + portPart + SPACE_SHARE_BLUEPRINT_PATH;
}
