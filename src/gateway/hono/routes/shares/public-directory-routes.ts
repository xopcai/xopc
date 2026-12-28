import type { Context, Hono } from 'hono';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';

import { resolveCompliancePolicy } from '../../../../compliance/profiles.js';
import { logShareAudit } from '../../../../share/share-audit.js';
import {
  renderFolderLandingPage,
  renderShareExpiredPage,
  type ShareExpiredReason,
} from '../../../../share/share-landing.js';
import { consumeSharePublicLimit } from '../../../../share/share-rate-limit.js';
import { shareResponseContentType, type DirectoryListing } from '../../../../share/share-store.js';
import { SHARE_CONFIG_DEFAULTS, type DirectoryShareRecord } from '../../../../share/share-types.js';
import { createZipStream, planDirectoryFiles } from '../../../../share/share-zip.js';
import { SHARE_LANDING_CSP, SHARED_HTML_CSP } from '../../../security/csp.js';
import { getClientIpFromHeaders } from '../../../security/loopback.js';
import type { GatewayService } from '../../../service.js';
import {
  acquireDownloadSlot,
  acquireZipSlot,
  buildLandingOg,
  releaseDownloadSlot,
  releaseZipSlot,
  resolveShareConfig,
  rfc5987ContentDisposition,
  type ShareStoreInstance,
} from './shared.js';

export function registerSharePublicDirectoryRoutes(
  app: Hono,
  store: ShareStoreInstance,
  service: GatewayService,
): void {
  /** Directory child file (GET — preview counts as download per product). */
  app.get('/s/:token/file', async (c) => {
    const clientIp = getClientIpFromHeaders({ get: (n: string) => c.req.header(n) ?? undefined });
    const rateResult = consumeSharePublicLimit(clientIp);
    if (!rateResult.allowed) {
      c.header('Retry-After', String(Math.ceil(rateResult.retryAfterMs / 1000)));
      return c.text('Too many requests', 429);
    }

    const token = c.req.param('token');
    const record = store.getByToken(token);
    if (!record) return c.html(renderShareExpiredPage('not_found'), 404);
    if (record.kind !== 'directory') return c.html(renderShareExpiredPage('not_found'), 404);

    const validation = store.validateAccess(record);
    if (!validation.valid) {
      return c.html(renderShareExpiredPage(validation.reason as ShareExpiredReason), 410);
    }

    const relPath = c.req.query('path') ?? '';
    const inline = c.req.query('inline') === '1' || c.req.query('dl') !== '1';
    return handleDirectoryFile(c, store, service, record, relPath, clientIp, inline);
  });

  /** Directory JSON listing. */
  app.get('/s/:token/tree', async (c) => {
    const clientIp = getClientIpFromHeaders({ get: (n: string) => c.req.header(n) ?? undefined });
    const rateResult = consumeSharePublicLimit(clientIp);
    if (!rateResult.allowed) {
      c.header('Retry-After', String(Math.ceil(rateResult.retryAfterMs / 1000)));
      return c.text('Too many requests', 429);
    }

    const token = c.req.param('token');
    const record = store.getByToken(token);
    if (!record) return c.json({ ok: false, error: { message: 'not_found' } }, 404);
    if (record.kind !== 'directory') return c.json({ ok: false, error: { message: 'not_directory' } }, 400);

    const validation = store.validateAccess(record);
    if (!validation.valid) {
      return c.json({ ok: false, error: { message: validation.reason } }, 410);
    }

    const path = c.req.query('path') ?? '';
    if ((c.req.header('accept') ?? '').includes('text/html')) {
      return renderDirectoryLanding(c, store, service, record, token, path);
    }
    try {
      const listing = await store.listDirectory(record, path);
      return c.json({ ok: true, payload: listing });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { message } }, 400);
    }
  });

  /** Folder ZIP download (whole share or sub-path). */
  app.get('/s/:token/zip', async (c) => {
    const clientIp = getClientIpFromHeaders({ get: (n: string) => c.req.header(n) ?? undefined });
    const rateResult = consumeSharePublicLimit(clientIp);
    if (!rateResult.allowed) {
      c.header('Retry-After', String(Math.ceil(rateResult.retryAfterMs / 1000)));
      return c.text('Too many requests', 429);
    }

    const token = c.req.param('token');
    const record = store.getByToken(token);
    if (!record) return c.html(renderShareExpiredPage('not_found'), 404);
    if (record.kind !== 'directory') return c.html(renderShareExpiredPage('not_found'), 404);

    const validation = store.validateAccess(record);
    if (!validation.valid) {
      return c.html(renderShareExpiredPage(validation.reason as ShareExpiredReason), 410);
    }

    return handleDirectoryZip(c, store, service, record, c.req.query('path') ?? '', clientIp);
  });
}

export async function renderDirectoryLanding(
  c: Context,
  store: ShareStoreInstance,
  service: GatewayService,
  record: DirectoryShareRecord,
  token: string,
  subPath = '',
): Promise<Response> {
  store.updateConfig(resolveShareConfig(service));
  const urls = {
    tree: (p: string) => (p ? `/s/${token}/tree?path=${encodeURIComponent(p)}` : `/s/${token}`),
    file: (p: string) => `/s/${token}/file?path=${encodeURIComponent(p)}`,
    zip: (p: string) => (p ? `/s/${token}/zip?path=${encodeURIComponent(p)}` : `/s/${token}/zip`),
  };

  let listing: DirectoryListing | null = null;
  if (record.directory?.mode !== 'zip-only') {
    try {
      listing = await store.listDirectory(record, subPath);
    } catch (err) {
      logShareAudit(
        'share.access_denied',
        { shareId: record.id, tokenPrefix: record.token.slice(0, 8), subPath, reason: String(err) },
        'Directory listing failed',
      );
      return c.html(renderShareExpiredPage('not_found'), 404);
    }
  }
  const og = buildLandingOg(service, record);
  const compliancePolicy = resolveCompliancePolicy(service.currentConfig);
  const aigcDisclosure = compliancePolicy.share.explicitBanner
    ? { text: '此目录分享可能包含由 AI 生成或辅助生成的内容。' }
    : null;
  c.header('Content-Security-Policy', SHARE_LANDING_CSP);
  return c.html(renderFolderLandingPage(record, listing, urls, { og, aigcDisclosure })) as unknown as Response;
}

async function handleDirectoryFile(
  c: Context,
  store: ShareStoreInstance,
  service: GatewayService,
  record: DirectoryShareRecord,
  relPath: string,
  clientIp: string,
  inline: boolean,
): Promise<Response> {
  if (!acquireDownloadSlot(record.token)) {
    return new Response('Too many concurrent downloads for this share', { status: 429 });
  }

  try {
    const resolved = await store.resolveDirectoryChild(record, relPath);
    if (resolved.ok !== true) {
      logShareAudit(
        'share.access_denied',
        { shareId: record.id, tokenPrefix: record.token.slice(0, 8), reason: resolved.reason, clientIp, relPath },
        `Directory child resolution failed: ${resolved.reason}`,
      );
      return c.html(renderShareExpiredPage('not_found'), 404);
    }
    const integrity = await store.validateFileIntegrity(record);
    if (!integrity.valid) {
      return c.html(renderShareExpiredPage((integrity.reason ?? 'file_deleted') as ShareExpiredReason), 410);
    }

    const fileStat = await stat(resolved.absolutePath);
    if (!fileStat.isFile()) {
      return c.html(renderShareExpiredPage('not_found'), 404);
    }

    store.updateConfig(resolveShareConfig(service));
    const cfg = store.getConfig();
    if (fileStat.size > cfg.maxFileSize) {
      return c.html(renderShareExpiredPage('not_found'), 410);
    }

    const cfgPreview = { ...SHARE_CONFIG_DEFAULTS, ...resolveShareConfig(service) };
    const baseName = relPath.split('/').pop() || record.fileName;
    const { resolveMimeType } = await import('../../../../share/share-store.js');
    const mime = resolveMimeType(baseName);
    const useInline = inline && cfgPreview.inlinePreviewMimes.includes(mime);

    const access = store.consumeAccess(record.id);
    if (!access.valid) {
      return c.html(renderShareExpiredPage(access.reason as ShareExpiredReason), 410);
    }
    logShareAudit(
      'share.access',
      { shareId: record.id, tokenPrefix: record.token.slice(0, 8), clientIp, relPath, mode: useInline ? 'inline' : 'attachment' },
      `Directory file served: ${baseName}`,
    );

    const stream = createReadStream(resolved.absolutePath);
    const webStream = Readable.toWeb(stream) as ReadableStream;
    const disposition = rfc5987ContentDisposition(useInline ? 'inline' : 'attachment', baseName);

    return new Response(webStream, {
      status: 200,
      headers: {
        'Content-Type': shareResponseContentType(mime),
        ...(useInline && mime === 'text/html' ? { 'Content-Security-Policy': SHARED_HTML_CSP } : {}),
        'Content-Disposition': disposition,
        'Content-Length': String(fileStat.size),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
      },
    });
  } finally {
    releaseDownloadSlot(record.token);
  }
}

async function handleDirectoryZip(
  c: Context,
  store: ShareStoreInstance,
  service: GatewayService,
  record: DirectoryShareRecord,
  subPath: string,
  clientIp: string,
): Promise<Response> {
  store.updateConfig(resolveShareConfig(service));
  const cfg = store.getConfig();
  const zipLimit = cfg.directory.zipConcurrency;
  if (!acquireZipSlot(record.token, zipLimit)) {
    return new Response('Too many concurrent ZIP streams for this share', { status: 429 });
  }

  try {
    const resolved = await store.resolveDirectoryChild(record, subPath);
    if (resolved.ok !== true) {
      return c.html(renderShareExpiredPage('not_found'), 404);
    }
    const integrity = await store.validateFileIntegrity(record);
    if (!integrity.valid) {
      return c.html(renderShareExpiredPage((integrity.reason ?? 'file_deleted') as ShareExpiredReason), 410);
    }

    const files = await planDirectoryFiles(record, {
      rootRelativePath: subPath,
      maxFileCount: cfg.directory.maxFileCount,
      maxFolderSize: cfg.directory.maxFolderSize,
      followSymlinks: record.directory?.followSymlinks ?? false,
      maxDepth: record.directory?.maxDepth ?? cfg.directory.maxDepth,
    });

    const access = store.consumeAccess(record.id);
    if (!access.valid) {
      return c.html(renderShareExpiredPage(access.reason as ShareExpiredReason), 410);
    }
    logShareAudit(
      'share.access',
      { shareId: record.id, tokenPrefix: record.token.slice(0, 8), clientIp, mode: 'zip', subPath, fileCount: files.length },
      `Directory zip served: ${record.fileName}${subPath ? '/' + subPath : ''}`,
    );

    const zipName = subPath
      ? `${record.fileName}-${subPath.replace(/[\\/]/g, '_')}.zip`
      : `${record.fileName}.zip`;
    const stream = createZipStream({ files });
    const webStream = Readable.toWeb(stream) as ReadableStream;

    return new Response(webStream, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': rfc5987ContentDisposition('attachment', zipName),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return new Response(`zip build failed: ${message}`, { status: 500 });
  } finally {
    releaseZipSlot(record.token);
  }
}
