import { fetchMediaUriBlob } from '@/features/preview-runtime/media-fetch';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

const XOPC_MEDIA_PREFIX = '/xopc/media?';
const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function isSafePathSegment(raw: string): boolean {
  const value = raw.trim();
  return Boolean(
    value
    && value !== '.'
    && value !== '..'
    && !value.includes('/')
    && !value.includes('\\')
    && !/[\u0000-\u001f\u007f]/.test(value),
  );
}

function decodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw).trim();
    return isSafePathSegment(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

export function isGatewayImageApiPath(raw: string): boolean {
  const value = raw.trim();
  if (!value.startsWith('/api/')) return false;
  let url: URL;
  try {
    url = new URL(value, 'https://xopc.local');
  } catch {
    return false;
  }
  const pathname = url.pathname;
  if (pathname === '/api/media/read') {
    return Boolean(url.searchParams.get('uri')?.trim().startsWith('media://'));
  }
  if (/^\/api\/image-generation\/sessions\/[^/]+\/jobs\/[a-f0-9]{64}\/images\/[0-9]+$/i.test(pathname)) {
    return true;
  }
  if (/^\/api\/files\/[^/]+\/content$/i.test(pathname)) {
    return true;
  }
  if (/^\/api\/files\/[^/]+\/versions\/[a-f0-9-]{36}\/content$/i.test(pathname)) {
    return true;
  }
  if (/^\/api\/notes\/[^/]+\/media\/[^/]+$/i.test(pathname)) {
    return true;
  }
  if (/^\/api\/spaces\/items\/[a-f0-9-]{36}\/versions\/[a-f0-9-]{36}\/content$/i.test(pathname)) {
    return true;
  }
  return false;
}

/**
 * Resolve custom internal media URI schemes (`media://`, `xopc-file:`, `xopc-file-version:`,
 * `xopc-attachment://notes/...`, `xopc-space:...`) into a canonical raw URI string.
 */
export function parseInternalMediaImageUri(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (value.startsWith(XOPC_MEDIA_PREFIX)) {
    try {
      const url = new URL(value, 'https://xopc.local');
      if (url.pathname !== '/xopc/media') return null;
      const uri = url.searchParams.get('uri')?.trim() ?? '';
      return uri ? parseInternalMediaImageUri(uri) : null;
    } catch {
      return null;
    }
  }
  if (value.startsWith('media://')) {
    const rest = value.slice('media://'.length);
    const slash = rest.indexOf('/');
    if (slash <= 0 || slash === rest.length - 1) return null;
    const bucket = rest.slice(0, slash);
    const id = rest.slice(slash + 1);
    if (!['inbound', 'outbound', 'tts'].includes(bucket) || !isSafePathSegment(id)) return null;
    return value;
  }
  if (value.startsWith('xopc-file-version:')) {
    const parts = value.slice('xopc-file-version:'.length).split('/');
    if (parts.length !== 2) return null;
    if (!decodeSegment(parts[0] ?? '') || !UUID_RE.test(parts[1] ?? '')) return null;
    return value;
  }
  if (value.startsWith('xopc-file:')) {
    const rawId = value.slice('xopc-file:'.length);
    if (rawId.includes('?') || rawId.includes('#') || !decodeSegment(rawId)) return null;
    return value;
  }
  if (value.startsWith('xopc-attachment://notes/')) {
    const parts = value.slice('xopc-attachment://notes/'.length).split('/');
    if (parts.length !== 2) return null;
    if (!decodeSegment(parts[0] ?? '') || !decodeSegment(parts[1] ?? '')) return null;
    return value;
  }
  if (value.startsWith('xopc-space:')) {
    const parts = value.slice('xopc-space:'.length).split('/');
    if (parts.length !== 2) return null;
    if (!UUID_RE.test(parts[0] ?? '') || !UUID_RE.test(parts[1] ?? '')) return null;
    return value;
  }
  return null;
}

/**
 * Rewrite internal media URIs into a sanitizer-safe relative URL before `rehypeSanitize`
 * and `defaultUrlTransform`, so `ChatImage` can load them via authenticated `apiFetch`.
 */
export function normalizeGatewayChatImageSrc(raw: string): string | null {
  const internalUri = parseInternalMediaImageUri(raw);
  if (internalUri) {
    const params = new URLSearchParams({ uri: internalUri });
    return `/xopc/media?${params.toString()}`;
  }
  if (isGatewayImageApiPath(raw)) {
    return raw.trim();
  }
  return null;
}

/**
 * Extract a gateway-backed image source from a normalized Markdown `img[src]` attribute.
 */
export function parseGatewayChatImageSource(raw: string): string | null {
  const internalUri = parseInternalMediaImageUri(raw);
  if (internalUri) return internalUri;
  if (isGatewayImageApiPath(raw)) return raw.trim();
  return null;
}

function gatewayApiPathForInternalUri(uri: string): string | null {
  if (uri.startsWith('xopc-file-version:')) {
    const [rawFileId, versionId] = uri.slice('xopc-file-version:'.length).split('/');
    const fileId = decodeSegment(rawFileId ?? '');
    if (!fileId || !versionId || !UUID_RE.test(versionId)) return null;
    return `/api/files/${encodeURIComponent(fileId)}/versions/${encodeURIComponent(versionId)}/content`;
  }
  if (uri.startsWith('xopc-attachment://notes/')) {
    const [rawNoteId, rawAttachmentId] = uri.slice('xopc-attachment://notes/'.length).split('/');
    const noteId = decodeSegment(rawNoteId ?? '');
    const attachmentId = decodeSegment(rawAttachmentId ?? '');
    if (!noteId || !attachmentId) return null;
    return `/api/notes/${encodeURIComponent(noteId)}/media/${encodeURIComponent(attachmentId)}`;
  }
  if (uri.startsWith('xopc-space:')) {
    const [itemId, versionId] = uri.slice('xopc-space:'.length).split('/');
    if (!itemId || !versionId || !UUID_RE.test(itemId) || !UUID_RE.test(versionId)) return null;
    return `/api/spaces/items/${encodeURIComponent(itemId)}/versions/${encodeURIComponent(versionId)}/content`;
  }
  return null;
}

export async function fetchGatewayChatImageBlob(
  source: string,
  opts: { conversationId?: string | null },
): Promise<Blob> {
  const trimmed = source.trim();
  if (trimmed.startsWith('media://') || trimmed.startsWith('xopc-file:')) {
    const result = await fetchMediaUriBlob({
      uri: trimmed,
      conversationId: opts.conversationId,
    });
    if (!result.ok) {
      throw new Error(result.reason === 'http' ? `HTTP ${result.status}` : result.message);
    }
    return result.blob;
  }

  let readPath = gatewayApiPathForInternalUri(trimmed);
  if (!readPath && isGatewayImageApiPath(trimmed)) {
    const url = new URL(trimmed, 'https://xopc.local');
    if (url.pathname === '/api/media/read' && !url.searchParams.get('conversationId') && !url.searchParams.get('taskId') && opts.conversationId?.trim()) {
      url.searchParams.set('conversationId', opts.conversationId.trim());
    }
    readPath = `${url.pathname}${url.search}`;
  }
  if (!readPath) {
    throw new Error('Unsupported gateway image source');
  }
  const response = await apiFetch(apiUrl(readPath));
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.blob();
}
