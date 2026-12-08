import { http } from '@kit.NetworkKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { XopcGeneratedMediaKind } from '../model/generatedMedia';
import { generatedMediaPath } from '../common/generatedMedia';
import { gatewaySession } from './gatewaySession';
import { signedHttpRequest } from './requestProof';
import { XopcHttpError } from './transport';
import { xopcLinkTransport } from './xopcLinkNative';

interface XopcGeneratedMediaHeaders { Authorization: string; Range: string; }
const CHUNK_SIZE: number = 2 * 1024 * 1024;
const FILE_LIMIT: number = 256 * 1024 * 1024;
let tempMediaSeq: number = 0;

interface XopcPlaybackTicket { path: string; }

export async function gatewayMediaPlaybackUrl(path: string): Promise<string> {
  const revision = gatewaySession.connectionRevision();
  const ticket = JSON.parse(await gatewaySession.request('/api/media/playback-ticket', 'POST',
    JSON.stringify({ path }))) as XopcPlaybackTicket;
  gatewaySession.assertConnection(revision);
  const prefix = path + '?playbackTicket=';
  if (!ticket.path.startsWith(prefix) || !/^[A-Za-z0-9_-]{43}$/.test(ticket.path.slice(prefix.length))) {
    throw new Error('INVALID_PLAYBACK_URL');
  }
  return gatewaySession.activeOrigin().replace(/\/$/, '') + ticket.path;
}

function isP2pMediaUrl(urlOrOrigin: string): boolean {
  return urlOrOrigin.length > 0 && xopcLinkTransport.ownsProxyOrigin(urlOrOrigin);
}

/**
 * Resolves a playable source for ArkUI `Video({ src })`.
 * Over a P2P loopback proxy, ArkUI Video cannot attach `X-Xopc-Link-Guard`,
 * so the media is downloaded via authenticated `signedHttpRequest()` to a temp cache file.
 */
export async function resolveVideoPlaybackSource(
  contentPath: string,
  cacheDir: string,
  isCurrent: () => boolean,
  filePrefix: string = 'video-play',
  extension: string = '.mp4'
): Promise<string> {
  let useLocalDownload = false;
  try {
    useLocalDownload = isP2pMediaUrl(gatewaySession.activeOrigin());
  } catch (_) {
    useLocalDownload = false;
  }
  if (!useLocalDownload) {
    const url = await gatewayMediaPlaybackUrl(contentPath);
    if (!isCurrent()) throw new Error('MEDIA_TRANSFER_CANCELLED');
    if (!isP2pMediaUrl(url)) return url;
  }
  const destination = cacheDir + '/' + filePrefix + '-' + Date.now() + '-' + (++tempMediaSeq) + extension;
  await downloadGatewayMediaFile(contentPath, destination, isCurrent);
  if (!isCurrent()) {
    await removeGeneratedMediaFile(destination);
    throw new Error('MEDIA_TRANSFER_CANCELLED');
  }
  return destination;
}

export function generatedMediaContentPath(kind: XopcGeneratedMediaKind, conversationId: string, id: string): string {
  return generatedMediaPath(kind, conversationId) + '/' + encodeURIComponent(id)
    + (kind === 'music' ? '/audio' : kind === 'image' ? '/images/0' : '/video');
}

export async function removeGeneratedMediaFile(path: string): Promise<void> {
  if (path) { try { await fs.unlink(path); } catch (_) {} }
}

export async function downloadGeneratedMedia(kind: XopcGeneratedMediaKind, conversationId: string, id: string,
  destination: string, isCurrent: () => boolean): Promise<number> {
  return downloadGatewayMediaFile(generatedMediaContentPath(kind, conversationId, id), destination, isCurrent);
}

export async function downloadGatewayMediaFile(path: string, destination: string, isCurrent: () => boolean): Promise<number> {
  const revision = gatewaySession.connectionRevision();
  const output = await fs.open(destination, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
  let offset = 0;
  let expected = 0;
  let complete = false;
  try {
    do {
      if (!isCurrent()) throw new Error('MEDIA_TRANSFER_CANCELLED');
      const auth = await gatewaySession.transferAuth();
      gatewaySession.assertConnection(revision);
      const headers: XopcGeneratedMediaHeaders = { Authorization: 'Bearer ' + auth.token,
        Range: 'bytes=' + offset + '-' + (offset + CHUNK_SIZE - 1) };
      const request = http.createHttp();
      try {
        const response = await signedHttpRequest(request, auth.origin + path, { method: http.RequestMethod.GET,
          header: headers, expectDataType: http.HttpDataType.ARRAY_BUFFER, maxRedirects: 0, maxLimit: CHUNK_SIZE,
          connectTimeout: 8000, readTimeout: 30000, usingCache: false });
        gatewaySession.assertConnection(revision);
        if (!isCurrent()) throw new Error('MEDIA_TRANSFER_CANCELLED');
        if (response.responseCode !== 206) throw new XopcHttpError(response.responseCode);
        const rawHeaders = response.header;
        const responseHeaders = (typeof rawHeaders === 'string' ? JSON.parse(rawHeaders) : rawHeaders) as Record<string, string>;
        const rangeKey = Object.keys(responseHeaders).find((key: string): boolean => key.toLowerCase() === 'content-range');
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(rangeKey ? responseHeaders[rangeKey] : '');
        const bytes = response.result;
        if (!range || !(bytes instanceof ArrayBuffer)) throw new Error('INVALID_MEDIA_RANGE');
        const total = Number(range[3]);
        const length = bytes.byteLength;
        if (Number(range[1]) !== offset || Number(range[2]) !== offset + length - 1
          || !length || length > CHUNK_SIZE || total > FILE_LIMIT || offset + length > total
          || (expected !== 0 && total !== expected)) throw new Error('INVALID_MEDIA_RANGE');
        expected = total;
        if (await fs.write(output.fd, bytes) !== length) throw new Error('INCOMPLETE_FILE_WRITE');
        offset += length;
      } finally { request.destroy(); }
    } while (offset < expected);
    complete = true;
    return offset;
  } finally {
    try { await fs.close(output); }
    finally { if (!complete) await removeGeneratedMediaFile(destination); }
  }
}
