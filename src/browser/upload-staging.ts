import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { BrowserVisual } from '@xopcai/browser-control-contract';

const SENSITIVE_BASENAME_PATTERNS = [
  /^\.env(?:\..+)?$/i,
  /\.(?:pem|key|p12|pfx|jks|kdbx|secret)$/i,
  /^id_(?:rsa|ed25519|ecdsa|dsa)(?:\..+)?$/i,
  /^\.(?:npmrc|netrc|pypirc|dockercfg)$/i,
  /^(?:credentials|secrets|auth-profiles)\.json$/i,
  /^secrets\.(?:ya?ml|toml)$/i,
  /^service[-_]?account.*\.json$/i,
  /^xopc\.json$/i,
  /^xopc\.db(?:-(?:wal|shm))?$/i,
];

const SENSITIVE_PATH_SEGMENT_PATTERNS = [
  /(?:^|\/)\.ssh(?:\/|$)/i,
  /(?:^|\/)\.aws(?:\/|$)/i,
  /(?:^|\/)\.gnupg(?:\/|$)/i,
  /(?:^|\/)\.kube(?:\/|$)/i,
  /(?:^|\/)\.xopc(?:\/|$)/i,
  /(?:^|\/)\.git\/config$/i,
];

/**
 * Returns an error reason if the file path targets a known sensitive credential,
 * private key, or xopc state file that must never be uploaded by browser automation.
 */
export function isSensitiveUploadPath(filePath: string): string | null {
  const normalized = filePath.replaceAll('\\', '/');
  const base = basename(normalized);
  if (SENSITIVE_BASENAME_PATTERNS.some((pattern) => pattern.test(base))) {
    return `Upload blocked for sensitive file: ${base}`;
  }
  if (SENSITIVE_PATH_SEGMENT_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return `Upload blocked for sensitive path: ${base}`;
  }
  return null;
}

function isPathInsideRoot(candidatePath: string, rootPath: string): boolean {
  const resolvedRoot = safeRealpath(resolve(rootPath));
  const resolvedCandidate = safeRealpath(resolve(candidatePath));
  const rel = relative(resolvedRoot, resolvedCandidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function safeRealpath(target: string): string {
  const resolved = resolve(target);
  const tail: string[] = [];
  let cursor = resolved;
  while (true) {
    try {
      if (existsSync(cursor)) {
        const real = realpathSync(cursor);
        return tail.length > 0 ? join(real, ...tail.reverse()) : real;
      }
    } catch {
      return resolved;
    }
    const parent = dirname(cursor);
    if (parent === cursor) return resolved;
    tail.push(basename(cursor));
    cursor = parent;
  }
}

function taskDirectorySegment(taskKey: string): string {
  const cleanPrefix = taskKey.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'task';
  const digest = createHash('sha256').update(taskKey).digest('hex').slice(0, 16);
  return `${cleanPrefix}-${digest}`;
}

/**
 * Isolated per-task upload staging sandbox.
 * Staged files live outside the workspace and are automatically wiped on
 * cross-origin navigation or browser session close.
 */
export class BrowserUploadStaging {
  private readonly rootDir: string;

  constructor(baseDir: string) {
    this.rootDir = resolve(baseDir);
  }

  getTaskUploadDir(taskKey: string): string {
    return join(this.rootDir, taskDirectorySegment(taskKey), 'uploads');
  }

  getTaskArtifactsDir(taskKey: string): string {
    return join(this.rootDir, taskDirectorySegment(taskKey), 'artifacts');
  }

  getTaskDownloadsDir(taskKey: string): string {
    return join(this.rootDir, taskDirectorySegment(taskKey), 'downloads');
  }

  /** Persist a visual screenshot artifact for auditability and parent review. */
  saveScreenshotArtifact(taskKey: string, visual: BrowserVisual, revision: number): string {
    const dir = this.getTaskArtifactsDir(taskKey);
    mkdirSync(dir, { recursive: true });
    const ext = visual.mimeType === 'image/png' ? 'png' : visual.mimeType === 'image/webp' ? 'webp' : 'jpg';
    const filename = `rev-${String(revision).padStart(4, '0')}-${Date.now()}.${ext}`;
    const destination = join(dir, filename);
    writeFileSync(destination, Buffer.from(visual.data, 'base64'));
    // Prune older screenshots beyond the 20 most recent per task.
    try {
      const files = readdirSync(dir).filter((name) => name.startsWith('rev-')).sort();
      while (files.length > 20) {
        const oldest = files.shift();
        if (oldest) rmSync(join(dir, oldest), { force: true });
      }
    } catch {
      // Best-effort pruning.
    }
    return destination;
  }

  isPathInTaskUploads(taskKey: string, filePath: string): boolean {
    if (!isAbsolute(filePath)) return false;
    return isPathInsideRoot(filePath, this.getTaskUploadDir(taskKey));
  }

  /**
   * Explicitly copy an authorized source file into the task's upload staging dir.
   * Rejects sensitive files and paths outside `allowedSourceRoots`.
   */
  stageFile(
    taskKey: string,
    sourcePath: string,
    allowedSourceRoots: string[],
    targetFilename?: string,
  ): string {
    if (!isAbsolute(sourcePath)) {
      throw new Error(`Upload source path must be absolute: ${sourcePath}`);
    }
    const sensitive = isSensitiveUploadPath(sourcePath);
    if (sensitive) throw new Error(sensitive);

    const normalizedSource = resolve(sourcePath);
    if (
      allowedSourceRoots.length === 0
      || !allowedSourceRoots.some((root) => isPathInsideRoot(normalizedSource, root))
    ) {
      throw new Error(`Upload source path is outside allowed roots: ${sourcePath}`);
    }
    const stat = statSync(normalizedSource);
    if (!stat.isFile()) {
      throw new Error(`Upload source path is not a regular file: ${sourcePath}`);
    }

    const rawName = (targetFilename?.trim() || basename(normalizedSource));
    if (!rawName || rawName === '.' || rawName === '..' || rawName.includes('/') || rawName.includes('\\') || rawName.includes(sep)) {
      throw new Error(`Invalid staged upload filename: ${rawName}`);
    }
    const targetSensitive = isSensitiveUploadPath(rawName);
    if (targetSensitive) throw new Error(targetSensitive);

    const uploadDir = this.getTaskUploadDir(taskKey);
    mkdirSync(uploadDir, { recursive: true });
    const destination = join(uploadDir, rawName);
    copyFileSync(normalizedSource, destination);
    return destination;
  }

  /** Wipe staged uploads for a task (e.g., on cross-origin navigation or close). */
  clearTaskUploads(taskKey: string): void {
    const uploadDir = this.getTaskUploadDir(taskKey);
    if (!existsSync(uploadDir)) return;
    rmSync(uploadDir, { recursive: true, force: true });
  }
}

export function isPathWithinAllowedRoots(filePath: string, roots: string[]): boolean {
  if (!isAbsolute(filePath)) return false;
  return roots.some((root) => isPathInsideRoot(filePath, root));
}
