import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import {
  LocalAppBundleManifestSchema,
  type LocalAppBundleFile,
  type LocalAppBundleManifest,
} from '@xopcai/gateway-contract';

import { extensionAssetMimeType } from '../gateway/hono/lib/extension-assets.js';
import { readCollectionsFromManifestJson } from './records-store.js';
import type { StoredLocalAppRelease } from './store.js';
import type { LocalApp } from './types.js';

const MAX_BUNDLE_TOTAL_BYTES = 5 * 1024 * 1024;
const MAX_BUNDLE_FILES = 100;

function isUtf8TextMime(mimeType: string): boolean {
  return (
    mimeType.startsWith('text/') ||
    mimeType === 'application/javascript' ||
    mimeType === 'application/json' ||
    mimeType === 'image/svg+xml'
  );
}

function collectUiFiles(rootDir: string): string[] {
  const uiDir = join(rootDir, 'ui');
  if (!existsSync(uiDir)) return [];
  const realRoot = realpathSync(resolve(rootDir));
  const out: string[] = [];

  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = join(dir, entry.name);
      const realPath = realpathSync(fullPath);
      const rel = relative(realRoot, realPath).split('\\').join('/');
      if (!rel.startsWith('ui/') || rel.includes('..')) continue;
      if (entry.isDirectory()) {
        walk(realPath);
      } else if (entry.isFile()) {
        if (/\.(?:map|txt|env)$/i.test(rel)) continue;
        out.push(rel);
      }
    }
  };

  walk(uiDir);
  return out.sort();
}

export function buildLocalAppBundleManifest(
  app: LocalApp,
  release: StoredLocalAppRelease,
): LocalAppBundleManifest {
  if (!release.artifactPath || !existsSync(release.artifactPath)) {
    throw new Error(`Release artifact directory is unavailable for release ${release.id}`);
  }

  let entrypoint = 'ui/index.html';
  let permissions: string[] = [];
  try {
    const manifest = JSON.parse(release.manifestJson) as {
      ui?: { main?: unknown; permissions?: unknown };
    };
    if (typeof manifest.ui?.main === 'string' && manifest.ui.main.startsWith('ui/')) {
      entrypoint = manifest.ui.main;
    }
    if (Array.isArray(manifest.ui?.permissions)) {
      permissions = manifest.ui.permissions.filter((item): item is string => typeof item === 'string');
    }
  } catch {
    // Fall back to default entrypoint & empty permissions.
  }

  const relativePaths = collectUiFiles(release.artifactPath);
  if (relativePaths.length === 0) {
    throw new Error(`Release ${release.id} contains no UI assets under ui/`);
  }
  if (relativePaths.length > MAX_BUNDLE_FILES) {
    throw new Error(`Release ${release.id} exceeds maximum bundle file count (${MAX_BUNDLE_FILES})`);
  }

  let totalBytes = 0;
  const files: LocalAppBundleFile[] = [];
  const etagHasher = createHash('sha256');
  etagHasher.update(`${app.id}:${app.extensionId}:${release.id}:${release.sourceHash}\n`);

  for (const relPath of relativePaths) {
    const fullPath = join(release.artifactPath, relPath);
    const stat = statSync(fullPath);
    totalBytes += stat.size;
    if (totalBytes > MAX_BUNDLE_TOTAL_BYTES) {
      throw new Error(`Release ${release.id} exceeds maximum bundle size (${MAX_BUNDLE_TOTAL_BYTES} bytes)`);
    }
    const raw = readFileSync(fullPath);
    const sha256 = createHash('sha256').update(raw).digest('hex');
    const mimeType = extensionAssetMimeType(relPath);
    const encoding: 'utf8' | 'base64' = isUtf8TextMime(mimeType) ? 'utf8' : 'base64';
    files.push({
      path: relPath,
      mimeType,
      sha256,
      size: raw.length,
      encoding,
      content: encoding === 'utf8' ? raw.toString('utf8') : raw.toString('base64'),
    });
    etagHasher.update(`${relPath}:${sha256}\n`);
  }

  const etag = `"sha256:${etagHasher.digest('hex').slice(0, 32)}"`;
  const collections = readCollectionsFromManifestJson(release.manifestJson);

  return LocalAppBundleManifestSchema.parse({
    appId: app.id,
    extensionId: app.extensionId,
    releaseId: release.id,
    version: release.version,
    sourceHash: release.sourceHash,
    entrypoint,
    permissions,
    collections,
    etag,
    files,
  });
}
