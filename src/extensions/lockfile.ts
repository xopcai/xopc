import { readFile, mkdir } from 'fs/promises';
import { writeTextAtomic } from '../infra/write-file-atomic.js';
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from 'fs';
import { dirname, join } from 'path';
import { createHash } from 'crypto';
import { createLogger } from '../utils/logger.js';
import { resolveExtensionsLockPath, resolveExtensionsDir } from '../config/paths.js';

const log = createLogger('ExtensionLockfile');

export function computeExtensionDirectoryIntegrity(extensionDir: string): string | undefined {
  if (!existsSync(extensionDir)) return undefined;
  const hash = createHash('sha256');

  const walk = (dir: string, prefix = ''): void => {
    const entries = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.name !== '.DS_Store')
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const fullPath = join(dir, entry.name);
      const stat = lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        hash.update(`symlink\0${relativePath}\0${readlinkSync(fullPath)}\0`);
      } else if (stat.isDirectory()) {
        hash.update(`dir\0${relativePath}\0`);
        walk(fullPath, relativePath);
      } else if (stat.isFile()) {
        hash.update(`file\0${relativePath}\0${stat.mode & 0o777}\0${stat.size}\0`);
        hash.update(readFileSync(fullPath));
        hash.update('\0');
      }
    }
  };

  walk(extensionDir);
  return `dir-sha256-${hash.digest('base64')}`;
}

// ============================================
// Types
// ============================================

export type ExtensionSource = 'npm' | 'local' | 'git' | 'store';

export interface ExtensionLockEntry {
  /** Extension ID */
  name: string;
  /** Installed version */
  version: string;
  /** Resolved URL or path */
  resolved: string;
  /** Download artifact integrity, formatted as sha256-<base64>. */
  integrity?: string;
  /** Deterministic hash of installed files, formatted as dir-sha256-<base64>. */
  installedIntegrity?: string;
  /** Immutable artifact URL used during install, when available. */
  artifactUrl?: string;
  /** Manifest snapshot captured at install time. */
  manifest?: Record<string, unknown>;
  /** package.json snapshot captured at install time. */
  packageJson?: Record<string, unknown>;
  /** Installation timestamp */
  installedAt: string;
  /** Source type */
  source: ExtensionSource;
  /** Local path (for local extensions) */
  localPath?: string;
  /** Git reference (for git extensions) */
  gitRef?: string;
  /** Dependencies */
  dependencies?: Record<string, string>;
}

export interface ExtensionsLockfile {
  version: number;
  lockfileVersion: number;
  /** Installed extensions */
  extensions: Record<string, ExtensionLockEntry>;
  /** Last updated timestamp */
  lastUpdated?: string;
}

// ============================================
// Extension Lockfile Manager
// ============================================

export class ExtensionLockfileManager {
  private readonly lockfilePath: string;
  private readonly extensionsDir: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(lockfilePath?: string, extensionsDir = resolveExtensionsDir()) {
    this.lockfilePath = lockfilePath || resolveExtensionsLockPath();
    this.extensionsDir = extensionsDir;
  }

  private enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(task, task);
    this.writeQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  /**
   * Load the lockfile
   */
  async load(): Promise<ExtensionsLockfile> {
    if (!existsSync(this.lockfilePath)) {
      return { version: 1, lockfileVersion: 1, extensions: {} };
    }

    try {
      const content = await readFile(this.lockfilePath, 'utf-8');
      const data = JSON.parse(content);
      return {
        version: data.version || 1,
        lockfileVersion: data.lockfileVersion || 1,
        extensions: data.extensions || {},
        lastUpdated: data.lastUpdated,
      };
    } catch (error) {
      const backupPath = `${this.lockfilePath}.corrupt-${Date.now()}.bak`;
      try {
        const raw = await readFile(this.lockfilePath, 'utf-8');
        await writeTextAtomic(backupPath, raw);
      } catch {
        // Ignore backup write failures
      }
      log.error({ err: error, path: this.lockfilePath, backupPath }, 'Failed to parse extensions lockfile; backed up corrupt file');
      return { version: 1, lockfileVersion: 1, extensions: {} };
    }
  }

  /**
   * Save the lockfile
   */
  async save(data: ExtensionsLockfile): Promise<void> {
    data.lastUpdated = new Date().toISOString();

    await mkdir(dirname(this.lockfilePath), { recursive: true });
    await writeTextAtomic(this.lockfilePath, JSON.stringify(data, null, 2));

    log.debug('Lockfile saved');
  }

  /**
   * Add or update an extension entry
   */
  async upsert(
    extensionId: string,
    entry: Omit<ExtensionLockEntry, 'installedAt'>
  ): Promise<void> {
    await this.enqueueWrite(async () => {
      const data = await this.load();

      data.extensions[extensionId] = {
        ...entry,
        installedAt: new Date().toISOString(),
      };

      await this.save(data);
      log.info({ extensionId, version: entry.version }, 'Extension locked');
    });
  }

  /**
   * Remove an extension entry
   */
  async remove(extensionId: string): Promise<void> {
    await this.enqueueWrite(async () => {
      const data = await this.load();

      if (data.extensions[extensionId]) {
        delete data.extensions[extensionId];
        await this.save(data);
        log.info({ extensionId }, 'Extension removed from lockfile');
      }
    });
  }

  /**
   * Get a specific extension entry
   */
  async get(extensionId: string): Promise<ExtensionLockEntry | null> {
    const data = await this.load();
    return data.extensions[extensionId] || null;
  }

  /**
   * Check if an extension is locked
   */
  async has(extensionId: string): Promise<boolean> {
    const data = await this.load();
    return extensionId in data.extensions;
  }

  /**
   * List all locked extensions
   */
  async list(): Promise<ExtensionLockEntry[]> {
    const data = await this.load();
    return Object.values(data.extensions);
  }

  /**
   * Verify extension integrity
   */
  async verify(extensionId: string): Promise<{ valid: boolean; reason?: string }> {
    const entry = await this.get(extensionId);

    if (!entry) {
      return { valid: false, reason: 'Extension not in lockfile' };
    }

    const extDir = join(this.extensionsDir, extensionId);

    if (!existsSync(extDir)) {
      return { valid: false, reason: 'Extension directory not found' };
    }

    if (!entry.installedIntegrity) {
      return { valid: false, reason: 'Lockfile has no installed file integrity snapshot' };
    }
    const actual = computeExtensionDirectoryIntegrity(extDir);
    if (actual !== entry.installedIntegrity) {
      return { valid: false, reason: 'Installed extension files do not match the lockfile' };
    }

    return { valid: true };
  }

  /**
   * Verify all locked extensions
   */
  async verifyAll(): Promise<
    Array<{ extensionId: string; valid: boolean; reason?: string }>
  > {
    const data = await this.load();
    const results: Array<{ extensionId: string; valid: boolean; reason?: string }> = [];

    for (const extensionId of Object.keys(data.extensions)) {
      results.push({
        extensionId,
        ...(await this.verify(extensionId)),
      });
    }

    return results;
  }

  /**
   * Freeze current state (save with validation)
   */
  async freeze(): Promise<ExtensionsLockfile> {
    const data = await this.load();

    // Validate all extensions exist
    for (const [extensionId] of Object.entries(data.extensions)) {
      const extDir = join(this.extensionsDir, extensionId);

      if (!existsSync(extDir)) {
        log.warn({ extensionId }, 'Extension in lockfile but not installed');
      }
    }

    data.lastUpdated = new Date().toISOString();
    await this.save(data);

    log.info('Lockfile frozen');
    return data;
  }

}

// ============================================
// Global Instance
// ============================================

let globalManager: ExtensionLockfileManager | undefined;

export function getExtensionLockfileManager(
  lockfilePath?: string
): ExtensionLockfileManager {
  if (!globalManager) {
    globalManager = new ExtensionLockfileManager(lockfilePath);
  }
  return globalManager;
}

export function resetExtensionLockfileManager(): void {
  globalManager = undefined;
}

// ============================================
// Convenience Functions
// ============================================

export async function loadExtensionLockfile(
  lockfilePath?: string
): Promise<ExtensionsLockfile> {
  const manager = getExtensionLockfileManager(lockfilePath);
  return manager.load();
}

export async function saveExtensionLockfile(
  data: ExtensionsLockfile,
  lockfilePath?: string
): Promise<void> {
  const manager = getExtensionLockfileManager(lockfilePath);
  return manager.save(data);
}
