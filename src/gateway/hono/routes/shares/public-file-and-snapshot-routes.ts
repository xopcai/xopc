import type { Context, Hono } from 'hono';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';

import {
  applyAigcComplianceToMediaBuffer,
  buildAigcMetadataPayload,
  serializeAigcEnvelope,
} from '../../../../compliance/aigc-metadata.js';
import { resolveCompliancePolicy, type ResolvedCompliancePolicy } from '../../../../compliance/profiles.js';
import { fileRangeResponse } from '../../../../media-shared/http/file-response.js';
import type { NoteShareService } from '../../../../share/note-share-service.js';
import type { SessionShareService } from '../../../../share/session-share-service.js';
import { issueShareAssetTicket, verifyShareAssetTicket } from '../../../../share/share-asset-ticket.js';
import { logShareAudit } from '../../../../share/share-audit.js';
import {
  renderShareExpiredPage,
  renderShareLandingPage,
  renderSnapshotShareLandingPage,
  type ShareExpiredReason,
} from '../../../../share/share-landing.js';
import { consumeSharePublicLimit } from '../../../../share/share-rate-limit.js';
import { shareResponseContentType } from '../../../../share/share-store.js';
import {
  deleteThumbnail,
  placeholderSvg,
  readThumbnail,
  scheduleThumbnail,
  thumbnailContentType,
  thumbnailExists,
} from '../../../../share/share-thumbnail.js';
import { SHARE_CONFIG_DEFAULTS, type WorkspaceShareRecord } from '../../../../share/share-types.js';
import { resolveSiteShareConfig } from '../../../../share/site-share-config.js';
import { getSiteShareStore } from '../../../../share/site-share-store.js';
import { isSpaceMediaMime } from '../../../../space/repository.js';
import { SHARE_LANDING_CSP, SHARED_HTML_CSP } from '../../../security/csp.js';
import { getClientIpFromHeaders } from '../../../security/loopback.js';
import type { GatewayService } from '../../../service.js';
import { renderDirectoryLanding } from './public-directory-routes.js';
import {
  acquireDownloadSlot,
  buildLandingOg,
  isPreviewableInline,
  isRichSpaPreviewable,
  isSafeInlineSessionMime,
  legacyPlaybackSecret,
  releaseDownloadSlot,
  resolveShareConfig,
  rfc5987ContentDisposition,
  SHARE_PLAYBACK_TTL_MS,
  thumbnailRenderContext,
  type ShareStoreInstance,
} from './shared.js';

export function registerSharePublicFileAndSnapshotRoutes(
  app: Hono,
  store: ShareStoreInstance,
  service: GatewayService,
  noteShares: NoteShareService,
  sessionShares: SessionShareService,
): void {
  /** Landing page — does NOT consume downloadCount. */
  app.get('/s/:token', async (c) => {
    const clientIp = getClientIpFromHeaders({ get: (n: string) => c.req.header(n) ?? undefined });
    const rateResult = consumeSharePublicLimit(clientIp);
    if (!rateResult.allowed) {
      c.header('Retry-After', String(Math.ceil(rateResult.retryAfterMs / 1000)));
      return c.text('Too many requests', 429);
    }

    const token = c.req.param('token');
    const record = store.getByToken(token);
    if (!record) return c.html(renderShareExpiredPage('not_found'), 404);

    const validation = store.validateAccess(record);
    if (!validation.valid) {
      logShareAudit(
        'share.access_denied',
        { shareId: record.id, tokenPrefix: token.slice(0, 8), reason: validation.reason, clientIp },
        `Share access denied: ${validation.reason}`,
      );
      return c.html(renderShareExpiredPage(validation.reason as ShareExpiredReason), 410);
    }

    if (record.kind === 'directory') {
      return renderDirectoryLanding(c, store, service, record, token);
    }

    const compliancePolicy = resolveCompliancePolicy(service.currentConfig);
    const shareDisclosure = compliancePolicy.share.explicitBanner
      ? {
          text: record.kind === 'session'
            ? '内容由 AI 生成或辅助生成，请注意核实。'
            : '此分享内容可能包含由 AI 生成或辅助生成的内容。',
        }
      : null;

    if (record.kind === 'note' || record.kind === 'session') {
      const previewUrl = `/#/share/${encodeURIComponent(token)}`;
      c.header('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
      c.header('X-Frame-Options', 'DENY');
      c.header('Referrer-Policy', 'no-referrer');
      const aigcMetaJson = compliancePolicy.share.unmodifiedExportImplicitMetadata
        ? serializeAigcEnvelope(buildAigcMetadataPayload(compliancePolicy, {
            produceId: `${record.kind}:${record.id}:v${record.snapshotRevision}`,
            propagateId: `${record.id}:${record.snapshotRevision}`,
          }))
        : null;
      return c.html(renderSnapshotShareLandingPage(record, previewUrl, {
        label: record.kind === 'note' ? 'Note' : 'conversation',
        og: buildLandingOg(service, record),
        aigcDisclosure: shareDisclosure,
        aigcMetaJson,
      }));
    }

    if (c.req.query('dl') === '1') {
      return handleFileDownload(c, store, record, clientIp, false, compliancePolicy);
    }
    if (c.req.query('inline') === '1') {
      const cfg = { ...SHARE_CONFIG_DEFAULTS, ...resolveShareConfig(service) };
      if (cfg.inlinePreviewMimes.includes(record.mimeType)) {
        return handleFileDownload(c, store, record, clientIp, true, compliancePolicy);
      }
    }

    const downloadPath = `/s/${token}/download`;
    const cfg = { ...SHARE_CONFIG_DEFAULTS, ...resolveShareConfig(service) };
    const media = isSpaceMediaMime(record.mimeType);
    const previewable = !media && isPreviewableInline(record.mimeType, cfg.inlinePreviewMimes);
    const richPreviewable = isRichSpaPreviewable(record.mimeType);
    const og = buildLandingOg(service, record);
    c.header('Content-Security-Policy', SHARE_LANDING_CSP);
    return c.html(
      renderShareLandingPage(record, downloadPath, {
        playbackUrl: media ? `/s/${token}/playback` : undefined,
        inlineUrl: previewable ? `/s/${token}?inline=1` : null,
        previewUrl: richPreviewable ? `/#/share/${encodeURIComponent(token)}` : null,
        og,
        aigcDisclosure: shareDisclosure,
      }),
    );
  });

  app.on(['POST', 'GET'], '/s/:token/playback', async (c) => {
    const clientIp = getClientIpFromHeaders({ get: (name) => c.req.header(name) });
    const rate = consumeSharePublicLimit(clientIp);
    if (!rate.allowed) {
      c.header('Retry-After', String(Math.ceil(rate.retryAfterMs / 1000)));
      return c.text('Too many requests', 429);
    }
    const token = c.req.param('token');
    const record = store.getByToken(token);
    if (!record || record.kind !== 'file' || !isSpaceMediaMime(record.mimeType)) return c.text('Not found', 404);
    if (record.revoked || Date.now() >= new Date(record.expiresAt).getTime()) return c.text('Gone', 410);
    const ticketRecord = { id: record.id, snapshotRevision: 1, assetTicketSecret: record.playbackSecret ?? legacyPlaybackSecret };
    const isOpening = c.req.method === 'POST';
    if (!isOpening && !verifyShareAssetTicket(ticketRecord, c.req.query('ticket') ?? '')) return c.text('Forbidden', 403);
    if (!(await store.validateFileIntegrity(record)).valid) return c.text('Gone', 410);
    if (isOpening) {
      const access = store.consumeAccess(record.id);
      if (access.valid === false) return c.html(renderShareExpiredPage(access.reason as ShareExpiredReason), 410);
      logShareAudit('share.access', { shareId: record.id, tokenPrefix: token.slice(0, 8), clientIp, mode: 'playback' },
        `Share played: ${record.fileName}`);
      const ticket = issueShareAssetTicket(ticketRecord, SHARE_PLAYBACK_TTL_MS);
      const compliancePolicy = resolveCompliancePolicy(service.currentConfig);
      return c.html(renderShareLandingPage(record, `/s/${token}/download`, {
        playbackSource: `/s/${token}/playback?ticket=${ticket}`,
        aigcDisclosure: compliancePolicy.share.explicitBanner
          ? { text: '此分享内容可能包含由 AI 生成或辅助生成的内容。' }
          : null,
      }), 200, {
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': "default-src 'none'; media-src 'self' https:; style-src 'unsafe-inline'; form-action 'self' https:; frame-ancestors 'none'",
        'Referrer-Policy': 'no-referrer',
      });
    }
    const file = await stat(record.absolutePath).catch(() => null);
    if (!file?.isFile() || file.ino !== record.inode) return c.text('Gone', 410);
    return fileRangeResponse(record.absolutePath, file.size, c.req.header('Range'), {
      'Content-Type': record.mimeType,
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    }, c.req.method === 'HEAD');
  });

  /** Single-file download — POST so unfurl/scrapers don't consume views. */
  app.post('/s/:token/download', async (c) => {
    const clientIp = getClientIpFromHeaders({ get: (n: string) => c.req.header(n) ?? undefined });
    const rateResult = consumeSharePublicLimit(clientIp);
    if (!rateResult.allowed) {
      c.header('Retry-After', String(Math.ceil(rateResult.retryAfterMs / 1000)));
      return c.text('Too many requests', 429);
    }

    const token = c.req.param('token');
    const record = store.getByToken(token);
    if (!record) return c.html(renderShareExpiredPage('not_found'), 404);

    const validation = store.validateAccess(record);
    if (!validation.valid) {
      logShareAudit(
        'share.access_denied',
        { shareId: record.id, tokenPrefix: token.slice(0, 8), reason: validation.reason, clientIp },
        `Share download denied: ${validation.reason}`,
      );
      return c.html(renderShareExpiredPage(validation.reason as ShareExpiredReason), 410);
    }

    if (record.kind !== 'file') {
      return c.html(renderShareExpiredPage('not_found'), 404);
    }
    return handleFileDownload(c, store, record, clientIp, false, resolveCompliancePolicy(service.currentConfig));
  });

  /** Claim one state-owned snapshot view. POST prevents social unfurlers from consuming maxViews. */
  app.post('/s/:token/view', async (c) => {
    const clientIp = getClientIpFromHeaders({ get: (n: string) => c.req.header(n) ?? undefined });
    const rateResult = consumeSharePublicLimit(clientIp);
    if (!rateResult.allowed) {
      c.header('Retry-After', String(Math.ceil(rateResult.retryAfterMs / 1000)));
      return c.json({ ok: false, error: { message: 'rate_limited' } }, 429);
    }
    const token = c.req.param('token');
    const record = store.getByToken(token);
    if (!record || (record.kind !== 'note' && record.kind !== 'session')) {
      return c.json({ ok: false, error: { message: 'not_found' } }, 404);
    }
    const validation = store.validateAccess(record);
    if (!validation.valid) return c.json({ ok: false, error: { message: validation.reason } }, 410);
    try {
      const compliancePolicy = resolveCompliancePolicy(service.currentConfig);
      if (record.kind === 'session') {
        const manifest = await sessionShares.readManifest(record);
        const consumed = store.consumeAccess(record.id);
        if (consumed.valid === false) return c.json({ ok: false, error: { message: consumed.reason } }, 410);
        logShareAudit(
          'share.access',
          { shareId: record.id, sourceTranscriptId: record.sourceTranscriptId, tokenPrefix: token.slice(0, 8), clientIp, snapshotRevision: record.snapshotRevision },
          `Session share viewed: ${record.fileName}`,
        );
        const ticket = manifest.attachments.length ? sessionShares.issueAssetTicket(record) : null;
        return c.json({
          ok: true,
          payload: {
            kind: 'session',
            title: manifest.title,
            snapshotAt: manifest.snapshotAt,
            expiresAt: record.expiresAt,
            description: record.description ?? null,
            snapshotRevision: record.snapshotRevision,
            aigcDisclosure: compliancePolicy.share.explicitBanner
              ? { enabled: true, mode: 'partial' as const, label: '内容包含 AI 生成回答' }
              : { enabled: false },
            messages: manifest.messages,
            toolActivities: manifest.toolActivities,
            attachments: manifest.attachments.map(({ artifactFileName: _artifactFileName, checksum: _checksum, ...attachment }) => ({
              ...attachment,
              url: `/s/${encodeURIComponent(token)}/assets/${encodeURIComponent(attachment.id)}?ticket=${encodeURIComponent(ticket ?? '')}`,
            })),
          },
        });
      }
      const manifest = await noteShares.readManifest(record);
      const consumed = store.consumeAccess(record.id);
      if (consumed.valid === false) return c.json({ ok: false, error: { message: consumed.reason } }, 410);
      const ticket = noteShares.issueAssetTicket(record);
      logShareAudit(
        'share.access',
        { shareId: record.id, noteId: record.sourceNoteId, tokenPrefix: token.slice(0, 8), clientIp, snapshotRevision: record.snapshotRevision },
        `Note share viewed: ${record.fileName}`,
      );
      return c.json({
        ok: true,
        payload: {
          kind: 'note',
          title: manifest.title,
          markdown: noteShares.publicMarkdown(record, manifest, ticket),
          snapshotAt: manifest.snapshotAt,
          expiresAt: record.expiresAt,
          description: record.description ?? null,
          sourceVersion: record.sourceVersion,
          snapshotRevision: record.snapshotRevision,
          aigcDisclosure: compliancePolicy.share.explicitBanner
            ? { enabled: true, mode: 'partial' as const, label: '此笔记可能包含 AI 辅助生成内容' }
            : { enabled: false },
          attachments: manifest.attachments.map(({ artifactFileName: _artifactFileName, checksum: _checksum, ...attachment }) => attachment),
        },
      });
    } catch {
      logShareAudit(
        'share.access_denied',
        {
          shareId: record.id,
          ...(record.kind === 'note' ? { noteId: record.sourceNoteId } : { sourceTranscriptId: record.sourceTranscriptId }),
          tokenPrefix: token.slice(0, 8),
          clientIp,
          reason: 'artifact_missing',
        },
        'Share artifact could not be read',
      );
      return c.json({ ok: false, error: { message: 'artifact_missing' } }, 410);
    }
  });

  /** Serve one snapshotted attachment through a short-lived view ticket. */
  app.get('/s/:token/assets/:attachmentId', async (c) => {
    const clientIp = getClientIpFromHeaders({ get: (n: string) => c.req.header(n) ?? undefined });
    const rateResult = consumeSharePublicLimit(clientIp);
    if (!rateResult.allowed) {
      c.header('Retry-After', String(Math.ceil(rateResult.retryAfterMs / 1000)));
      return c.text('Too many requests', 429);
    }
    const record = store.getByToken(c.req.param('token'));
    if (!record || (record.kind !== 'note' && record.kind !== 'session')) return c.text('Not found', 404);
    if (record.revoked || Date.now() >= new Date(record.expiresAt).getTime()) return c.text('Gone', 410);
    const ticket = c.req.query('ticket') ?? '';
    const ticketValid = record.kind === 'note'
      ? noteShares.verifyAssetTicket(record, ticket)
      : sessionShares.verifyAssetTicket(record, ticket);
    if (!ticketValid) return c.text('Forbidden', 403);
    const resolved = record.kind === 'note'
      ? await noteShares.resolveAsset(record, c.req.param('attachmentId')).catch(() => null)
      : await sessionShares.resolveAsset(record, c.req.param('attachmentId')).catch(() => null);
    if (!resolved) return c.text('Not found', 404);
    const fileStat = await stat(resolved.path).catch(() => null);
    if (!fileStat?.isFile()) return c.text('Not found', 404);
    const inline = record.kind === 'session'
      ? isSafeInlineSessionMime(resolved.attachment.mimeType)
      : 'type' in resolved.attachment && resolved.attachment.type !== 'file';
    const compliancePolicy = resolveCompliancePolicy(service.currentConfig);
    const baseHeaders: Record<string, string> = {
      'Content-Type': shareResponseContentType(resolved.attachment.mimeType),
      'Content-Disposition': rfc5987ContentDisposition(inline ? 'inline' : 'attachment', resolved.attachment.fileName),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      ...(record.kind === 'session' ? { 'Content-Security-Policy': "sandbox; default-src 'none'" } : {}),
    };
    const propagated = await maybePropagateAigcMetadata(
      resolved.path,
      fileStat.size,
      resolved.attachment.mimeType,
      compliancePolicy,
      record.id,
      `${record.id}:${record.snapshotRevision}:${resolved.attachment.id}`,
    );
    if (propagated) {
      return new Response(new Uint8Array(propagated), {
        status: 200,
        headers: { ...baseHeaders, 'Content-Length': String(propagated.length) },
      });
    }
    const stream = createReadStream(resolved.path);
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: 200,
      headers: { ...baseHeaders, 'Content-Length': String(fileStat.size) },
    });
  });

  /** Metadata (for link preview cards / unfurl). Does NOT consume views. */
  app.get('/s/:token/meta', async (c) => {
    const clientIp = getClientIpFromHeaders({ get: (n: string) => c.req.header(n) ?? undefined });
    const rateResult = consumeSharePublicLimit(clientIp);
    if (!rateResult.allowed) {
      c.header('Retry-After', String(Math.ceil(rateResult.retryAfterMs / 1000)));
      return c.text('Too many requests', 429);
    }

    const token = c.req.param('token');
    const record = store.getByToken(token);
    if (!record) return c.json({ valid: false }, 404);

    const validation = store.validateAccess(record);
    const remainingViews = record.maxViews !== null ? Math.max(0, record.maxViews - record.downloadCount) : null;

    return c.json({
      kind: record.kind,
      fileName: record.fileName,
      fileSize: record.fileSize,
      mimeType: record.mimeType,
      description: record.description ?? null,
      expiresAt: record.expiresAt,
      remainingViews,
      valid: validation.valid,
      directory: record.directory ?? null,
      ...(record.kind === 'note' ? {
        sourceVersion: record.sourceVersion,
        snapshotRevision: record.snapshotRevision,
        attachmentCount: record.attachmentCount,
      } : record.kind === 'session' ? {
        cutoffSeq: record.cutoffSeq,
        snapshotRevision: record.snapshotRevision,
        messageCount: record.messageCount,
        attachmentCount: record.attachmentCount,
        includeToolActivities: record.includeToolActivities,
      } : {}),
    });
  });

  /** HEAD check. */
  app.on('HEAD', '/s/:token', async (c) => {
    const token = c.req.param('token');
    const record = store.getByToken(token);
    if (!record) return c.body(null, 404);
    const validation = store.validateAccess(record);
    return c.body(null, validation.valid ? 200 : 410);
  });

  /** Thumbnail (jpeg/png/svg) — does NOT consume views. */
  app.get('/s/:token/thumbnail', async (c) => {
    const clientIp = getClientIpFromHeaders({ get: (n: string) => c.req.header(n) ?? undefined });
    const rateResult = consumeSharePublicLimit(clientIp);
    if (!rateResult.allowed) {
      c.header('Retry-After', String(Math.ceil(rateResult.retryAfterMs / 1000)));
      return c.text('Too many requests', 429);
    }
    const token = c.req.param('token');
    const record = store.getByToken(token);
    if (!record) return c.body(null, 404);
    const validation = store.validateAccess(record);
    if (!validation.valid) return c.body(null, 410);

    const cached = await readThumbnail(token);
    if (cached) {
      return new Response(cached, {
        status: 200,
        headers: {
          'Content-Type': thumbnailContentType(cached),
          'Cache-Control': 'public, max-age=300',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    if (record.kind === 'note' || record.kind === 'session') {
      const placeholder = placeholderSvg(record.fileName, 'text');
      return new Response(placeholder, {
        status: 200,
        headers: {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'public, max-age=60',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    scheduleThumbnail({ scope: 'file', token, recordId: record.id }, thumbnailRenderContext(service));
    const placeholder = placeholderSvg(record.fileName, record.kind === 'directory' ? 'folder' : 'file');
    return new Response(placeholder, {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=10',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  app.on('HEAD', '/s/:token/thumbnail', async (c) => {
    const token = c.req.param('token');
    const record = store.getByToken(token);
    if (!record) return c.body(null, 404);
    const validation = store.validateAccess(record);
    if (!validation.valid) return c.body(null, 410);
    const ready = await thumbnailExists(token);
    return c.body(null, ready ? 200 : 202);
  });

  /** Site-share thumbnail. Shape mirrors /s/:token/thumbnail. */
  app.get('/site/:token/thumbnail', async (c) => {
    const clientIp = getClientIpFromHeaders({ get: (n: string) => c.req.header(n) ?? undefined });
    const rateResult = consumeSharePublicLimit(clientIp);
    if (!rateResult.allowed) {
      c.header('Retry-After', String(Math.ceil(rateResult.retryAfterMs / 1000)));
      return c.text('Too many requests', 429);
    }
    const token = c.req.param('token');
    const siteStore = getSiteShareStore(resolveSiteShareConfig(service));
    const record = siteStore.getByToken(token);
    if (!record) return c.body(null, 404);
    const validation = siteStore.validateAccess(record);
    if (!validation.valid) return c.body(null, 410);

    const cached = await readThumbnail(token);
    if (cached) {
      return new Response(cached, {
        status: 200,
        headers: {
          'Content-Type': thumbnailContentType(cached),
          'Cache-Control': 'public, max-age=300',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    scheduleThumbnail({ scope: 'site', token, recordId: record.id }, thumbnailRenderContext(service));
    const placeholder = placeholderSvg(record.description ?? 'site share', 'html');
    return new Response(placeholder, {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=10',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  app.on('HEAD', '/site/:token/thumbnail', async (c) => {
    const token = c.req.param('token');
    const ready = await thumbnailExists(token);
    return c.body(null, ready ? 200 : 202);
  });

  store.setCleanupHook((rec) => {
    void deleteThumbnail(rec.token);
  });
}

const MAX_PROPAGATE_METADATA_BYTES = 24 * 1024 * 1024;
const PROPAGATABLE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'video/mp4',
  'text/html',
]);

async function maybePropagateAigcMetadata(
  filePath: string,
  fileSize: number,
  mimeType: string,
  policy: ResolvedCompliancePolicy | undefined,
  produceId: string,
  propagateId: string,
): Promise<Buffer | null> {
  if (!policy?.share.propagatorMetadataOnDownload) return null;
  const normalizedMime = mimeType.split(';')[0]!.trim().toLowerCase();
  if (fileSize <= 0 || fileSize > MAX_PROPAGATE_METADATA_BYTES || !PROPAGATABLE_MIMES.has(normalizedMime)) {
    return null;
  }
  const raw = await readFile(filePath).catch(() => null);
  if (!raw) return null;
  const result = applyAigcComplianceToMediaBuffer(raw, normalizedMime, {
    policy,
    produceId,
    propagateId,
  });
  return result.modified ? result.buffer : null;
}

async function handleFileDownload(
  _c: Context,
  store: ShareStoreInstance,
  record: WorkspaceShareRecord,
  clientIp: string,
  inline = false,
  compliancePolicy?: ResolvedCompliancePolicy,
): Promise<Response> {
  if (!acquireDownloadSlot(record.token)) {
    return new Response('Too many concurrent downloads for this share', { status: 429 });
  }

  try {
    const integrity = await store.validateFileIntegrity(record);
    if (!integrity.valid) {
      logShareAudit(
        'share.access_denied',
        { shareId: record.id, tokenPrefix: record.token.slice(0, 8), reason: integrity.reason, clientIp },
        `Share file integrity check failed: ${integrity.reason}`,
      );
      return new Response(renderShareExpiredPage((integrity.reason ?? 'file_deleted') as ShareExpiredReason), {
        status: 410,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    store.incrementDownloadCount(record.id);

    logShareAudit(
      'share.access',
      { shareId: record.id, tokenPrefix: record.token.slice(0, 8), clientIp, downloadCount: record.downloadCount },
      `Share downloaded: ${record.fileName}`,
    );

    const fileStat = await stat(record.absolutePath);
    const disposition = rfc5987ContentDisposition(inline ? 'inline' : 'attachment', record.fileName);
    const baseHeaders: Record<string, string> = {
      'Content-Type': shareResponseContentType(record.mimeType),
      ...(inline && record.mimeType === 'text/html' ? { 'Content-Security-Policy': SHARED_HTML_CSP } : {}),
      'Content-Disposition': disposition,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    };

    const propagated = await maybePropagateAigcMetadata(
      record.absolutePath,
      fileStat.size,
      record.mimeType,
      compliancePolicy,
      record.id,
      `${record.id}:${record.downloadCount}`,
    );
    if (propagated) {
      return new Response(new Uint8Array(propagated), {
        status: 200,
        headers: { ...baseHeaders, 'Content-Length': String(propagated.length) },
      });
    }

    const stream = createReadStream(record.absolutePath);
    const webStream = Readable.toWeb(stream) as ReadableStream;

    return new Response(webStream, {
      status: 200,
      headers: { ...baseHeaders, 'Content-Length': String(fileStat.size) },
    });
  } finally {
    releaseDownloadSlot(record.token);
  }
}
