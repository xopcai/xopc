import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { gatewaySession } from './gatewaySession';
import { signedHttpRequest } from './requestProof';

const ICON_LIMIT: number = 512 * 1024;
const ICON_CACHE_MAX: number = 256;
const iconCache: Map<string, string> = new Map<string, string>();
const pendingIcons: Map<string, Promise<string>> = new Map<string, Promise<string>>();

export function isGatewayCapabilityIconPath(url: string): boolean {
  return /^\/(?:connector-icons|channel-icons)\/[a-z0-9_%.-]+(?:\/[a-z0-9_%.-]+)?$/i.test(url)
    && !url.includes('..') && !/%(?:2e|2f|5c)/i.test(url);
}

function capabilityIconMime(bytes: Uint8Array, contentType: string): string {
  if (bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71
    && bytes[4] === 13 && bytes[5] === 10 && bytes[6] === 26 && bytes[7] === 10) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 12 && bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70
    && bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80) return 'image/webp';
  const normalizedType = contentType.split(';')[0].trim().toLowerCase();
  if (normalizedType === 'image/svg+xml') return 'image/svg+xml';
  if (bytes.length >= 4) {
    const prefixLen = Math.min(bytes.length, 256);
    let prefix = '';
    for (let i = 0; i < prefixLen; i++) {
      prefix += String.fromCharCode(bytes[i]);
    }
    const trimmed = prefix.replace(/^\uFEFF/, '').trimStart().toLowerCase();
    if (trimmed.startsWith('<svg') || (trimmed.startsWith('<?xml') && trimmed.includes('<svg'))) {
      return 'image/svg+xml';
    }
  }
  return '';
}

function headerValue(rawHeaders: Object | string | undefined, name: string): string {
  if (!rawHeaders) return '';
  try {
    const parsed = (typeof rawHeaders === 'string' ? JSON.parse(rawHeaders) : rawHeaders) as Record<string, string>;
    const key = Object.keys(parsed).find((k: string): boolean => k.toLowerCase() === name.toLowerCase());
    return key ? parsed[key] : '';
  } catch (_) {
    return '';
  }
}

export function cachedCapabilityIcon(origin: string, path: string): string {
  return iconCache.get(origin + path) ?? '';
}

export function hasCapabilityIconCache(): boolean {
  return iconCache.size > 0;
}

export function clearCapabilityIconCache(): void {
  iconCache.clear();
}

export async function fetchCapabilityIconDataUri(path: string): Promise<string> {
  if (!isGatewayCapabilityIconPath(path)) return '';
  const revision = gatewaySession.connectionRevision();
  let origin = '';
  try {
    origin = gatewaySession.activeOrigin();
  } catch (_) {
    const auth = await gatewaySession.transferAuth();
    gatewaySession.assertConnection(revision);
    origin = auth.origin;
  }
  const cacheKey = origin + path;
  const cached = iconCache.get(cacheKey);
  if (cached) return cached;
  const inFlight = pendingIcons.get(cacheKey);
  if (inFlight) return inFlight;

  const task = (async (): Promise<string> => {
    const request = http.createHttp();
    try {
      const headers: Record<string, string> = {};
      const response = await signedHttpRequest(request, origin + path, {
        method: http.RequestMethod.GET,
        header: headers,
        expectDataType: http.HttpDataType.ARRAY_BUFFER,
        maxRedirects: 0,
        maxLimit: ICON_LIMIT,
        connectTimeout: 8000,
        readTimeout: 15000,
        usingCache: false
      });
      gatewaySession.assertConnection(revision);
      if (response.responseCode !== 200 || !(response.result instanceof ArrayBuffer)
        || response.result.byteLength === 0 || response.result.byteLength > ICON_LIMIT) {
        return '';
      }
      const bytes = new Uint8Array(response.result);
      const mime = capabilityIconMime(bytes, headerValue(response.header, 'content-type'));
      if (!mime) return '';
      const dataUri = 'data:' + mime + ';base64,' + new util.Base64Helper().encodeToStringSync(bytes);
      if (iconCache.size >= ICON_CACHE_MAX) iconCache.clear();
      iconCache.set(cacheKey, dataUri);
      return dataUri;
    } catch (_) {
      return '';
    } finally {
      request.destroy();
    }
  })();

  pendingIcons.set(cacheKey, task);
  try {
    return await task;
  } finally {
    if (pendingIcons.get(cacheKey) === task) pendingIcons.delete(cacheKey);
  }
}
