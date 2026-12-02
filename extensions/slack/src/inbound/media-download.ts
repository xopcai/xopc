import { saveMediaBuffer } from '@xopcai/xopc/media/index.js';
import type { InboundMessage } from '@xopcai/xopc/infra/bus/index.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import { slackJsonCall } from '../transport/client.js';

const log = createLogger('SlackMediaDownload');

export const MAX_SLACK_FILES_PER_MESSAGE = 8;
const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 30_000;

export interface SlackFileObject {
  id?: string;
  name?: string;
  title?: string;
  mimetype?: string;
  filetype?: string;
  size?: number;
  url_private_download?: string;
  url_private?: string;
  subtype?: string;
}

export interface SlackDownloadedMedia {
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
  attachment: NonNullable<InboundMessage['attachments']>[number];
  placeholder: string;
  isAudio: boolean;
  isImage: boolean;
  buffer: Buffer;
}

export interface SlackUnavailableFile {
  fileId: string;
  name: string;
  reason: string;
}

export interface SlackInboundMediaResult {
  downloaded: SlackDownloadedMedia[];
  unavailable: SlackUnavailableFile[];
  attachments: NonNullable<InboundMessage['attachments']>;
  summaryLines: string[];
}

function isSlackOwnedHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'slack.com' || host.endsWith('.slack.com') || host.endsWith('.slack-edge.com');
}

function normalizeSlackFileMime(file: SlackFileObject, headerMime: string): string {
  const declared = (file.mimetype || '').split(';')[0]?.trim().toLowerCase() || '';
  const header = (headerMime || '').split(';')[0]?.trim().toLowerCase() || '';
  const ft = (file.filetype || '').toLowerCase();

  // Slack audio clips sometimes report video/mp4 or application/octet-stream for m4a/webm audio.
  if (file.subtype === 'slack_audio' || ft === 'm4a' || ft === 'mp3' || ft === 'ogg' || ft === 'wav') {
    if (declared.startsWith('audio/')) return declared;
    if (ft === 'm4a') return 'audio/mp4';
    if (ft === 'mp3') return 'audio/mpeg';
    if (ft === 'ogg') return 'audio/ogg';
    if (ft === 'wav') return 'audio/wav';
    return 'audio/mp4';
  }
  if (declared && declared !== 'application/octet-stream') return declared;
  if (header && header !== 'application/octet-stream') return header;
  return 'application/octet-stream';
}

function classifyAttachmentType(mimeType: string, file: SlackFileObject): 'image' | 'audio' | 'video' | 'file' {
  if (file.subtype === 'slack_audio' || mimeType.startsWith('audio/')) return 'audio';
  if (mimeType.startsWith('image/') && mimeType !== 'image/svg+xml') return 'image';
  if (mimeType.startsWith('video/')) return 'video';
  return 'file';
}

export function formatSlackFilePlaceholder(file: {
  id?: string;
  name?: string;
  title?: string;
  mimetype?: string;
  size?: number;
}): string {
  const name = file.name || file.title || file.id || 'file';
  const parts = [name];
  if (file.id) parts.push(`id=${file.id}`);
  if (file.mimetype) parts.push(`type=${file.mimetype}`);
  if (typeof file.size === 'number' && Number.isFinite(file.size)) parts.push(`size=${file.size}`);
  return `[Slack file: ${parts.join(', ')}]`;
}

async function fetchSlackPrivateFileBytes(params: {
  url: string;
  token: string;
  maxBytes: number;
  signal?: AbortSignal;
}): Promise<{ buffer: Buffer; contentType: string }> {
  let currentUrl = params.url;
  let response: Response | undefined;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let parsed: URL;
    try {
      parsed = new URL(currentUrl);
    } catch {
      throw new Error('Invalid Slack file URL');
    }
    if (parsed.protocol !== 'https:' || !isSlackOwnedHost(parsed.hostname) || parsed.username || parsed.password) {
      throw new Error(`Refused to fetch non-Slack file host: ${parsed.hostname}`);
    }

    const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
    const signal = params.signal ? AbortSignal.any([params.signal, timeout]) : timeout;
    // Only send Authorization header to Slack-owned hosts.
    response = await fetch(parsed.href, {
      method: 'GET',
      headers: { authorization: `Bearer ${params.token}` },
      redirect: 'manual',
      signal,
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => undefined);
      if (!location) throw new Error(`Slack file redirect missing Location (HTTP ${response.status})`);
      if (hop === MAX_REDIRECTS) throw new Error('Too many redirects downloading Slack file');
      currentUrl = new URL(location, parsed.href).href;
      continue;
    }
    break;
  }

  if (!response || !response.ok) {
    await response?.body?.cancel().catch(() => undefined);
    throw new Error(`HTTP ${response?.status ?? 'unknown'}`);
  }

  const contentType = (response.headers.get('content-type') || '').split(';')[0]?.trim().toLowerCase() || '';
  if (contentType === 'text/html' || contentType === 'application/xhtml+xml') {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('Slack returned HTML auth/login page instead of file bytes (check files:read scope)');
  }

  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > params.maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`exceeds max size (${contentLength} > ${params.maxBytes} bytes)`);
  }

  let buffer: Buffer;
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > params.maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error(`exceeds max size (${total} > ${params.maxBytes} bytes)`);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    buffer = Buffer.concat(chunks, total);
  } else {
    buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > params.maxBytes) {
      throw new Error(`exceeds max size (${buffer.length} > ${params.maxBytes} bytes)`);
    }
  }

  if (buffer.length === 0) throw new Error('empty file payload');
  return { buffer, contentType };
}

export async function downloadSlackFile(params: {
  file: SlackFileObject;
  token: string;
  maxBytes: number;
  proxyUrl?: string;
  signal?: AbortSignal;
}): Promise<SlackDownloadedMedia> {
  const { file, token, maxBytes, proxyUrl, signal } = params;
  const fileId = (file.id || '').trim();
  const name = (file.name || file.title || fileId || 'slack-file').trim();

  if (typeof file.size === 'number' && file.size > maxBytes) {
    throw new Error(`exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit`);
  }

  let downloadUrl = (file.url_private_download || file.url_private || '').trim();
  if (!downloadUrl && fileId) {
    const refreshed = await slackJsonCall('files.info', token, { file: fileId }, { proxyUrl, signal });
    const f = refreshed.file as SlackFileObject | undefined;
    downloadUrl = (f?.url_private_download || f?.url_private || '').trim();
  }
  if (!downloadUrl) {
    throw new Error('missing download URL');
  }

  let fetched: { buffer: Buffer; contentType: string };
  try {
    fetched = await fetchSlackPrivateFileBytes({ url: downloadUrl, token, maxBytes, signal });
  } catch (firstErr) {
    // Refresh expired URL once via files.info
    if (!fileId) throw firstErr;
    const refreshed = await slackJsonCall('files.info', token, { file: fileId }, { proxyUrl, signal });
    const f = refreshed.file as SlackFileObject | undefined;
    const refreshedUrl = (f?.url_private_download || f?.url_private || '').trim();
    if (!refreshedUrl || refreshedUrl === downloadUrl) throw firstErr;
    fetched = await fetchSlackPrivateFileBytes({ url: refreshedUrl, token, maxBytes, signal });
  }

  const mimeType = normalizeSlackFileMime(file, fetched.contentType);
  const kind = classifyAttachmentType(mimeType, file);

  let uri: string | undefined;
  try {
    const saved = await saveMediaBuffer(fetched.buffer, {
      contentType: mimeType,
      bucket: 'inbound',
      maxBytes,
      originalFilename: name,
    });
    uri = saved.uri;
  } catch (err) {
    log.debug({ fileId, name, err }, 'Falling back to inline base64 attachment (media store unavailable)');
  }

  const attachment: NonNullable<InboundMessage['attachments']>[number] = {
    type: kind,
    mimeType,
    name,
    size: fetched.buffer.length,
    ...(uri ? { uri } : { data: fetched.buffer.toString('base64') }),
  };

  return {
    fileId: fileId || name,
    name,
    mimeType,
    size: fetched.buffer.length,
    attachment,
    placeholder: formatSlackFilePlaceholder({
      id: fileId || undefined,
      name,
      mimetype: mimeType,
      size: fetched.buffer.length,
    }),
    isAudio: kind === 'audio',
    isImage: kind === 'image',
    buffer: fetched.buffer,
  };
}

export async function downloadSlackMessageFiles(params: {
  files: readonly SlackFileObject[] | undefined;
  token: string;
  maxBytes: number;
  proxyUrl?: string;
  signal?: AbortSignal;
}): Promise<SlackInboundMediaResult> {
  const files = params.files ?? [];
  const downloaded: SlackDownloadedMedia[] = [];
  const unavailable: SlackUnavailableFile[] = [];

  if (files.length === 0) {
    return { downloaded, unavailable, attachments: [], summaryLines: [] };
  }

  const toProcess = files.slice(0, MAX_SLACK_FILES_PER_MESSAGE);
  const omitted = files.slice(MAX_SLACK_FILES_PER_MESSAGE);

  for (const file of toProcess) {
    const fileId = (file.id || '').trim() || 'unknown';
    const name = (file.name || file.title || fileId).trim();
    try {
      const item = await downloadSlackFile({
        file,
        token: params.token,
        maxBytes: params.maxBytes,
        proxyUrl: params.proxyUrl,
        signal: params.signal,
      });
      downloaded.push(item);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      log.warn({ fileId, name, reason }, `Slack inbound file download failed: ${reason}`);
      unavailable.push({ fileId, name, reason });
    }
  }

  for (const file of omitted) {
    unavailable.push({
      fileId: (file.id || '').trim() || 'unknown',
      name: (file.name || file.title || 'file').trim(),
      reason: `omitted: ${MAX_SLACK_FILES_PER_MESSAGE}-file limit`,
    });
  }

  const summaryLines: string[] = [
    ...downloaded.map((d) => d.placeholder),
    ...unavailable.map((u) => `[Slack file unavailable: ${u.name} (id=${u.fileId}, reason=${u.reason})]`),
  ];

  return {
    downloaded,
    unavailable,
    attachments: downloaded.map((d) => d.attachment),
    summaryLines,
  };
}
