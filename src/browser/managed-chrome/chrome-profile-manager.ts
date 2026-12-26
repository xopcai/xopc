import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { resolveStateDir } from '../../config/paths.js';
import type { Config } from '../../config/schema.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('ManagedChromeProfile');

const SAFE_PROFILE_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/i;
const LOCK_META_FILE = 'xopc-managed-chrome-lock.json';
const CHROME_SINGLETON_FILES = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'];

export interface ResolvedManagedChromeProfile {
  /** Absolute path passed to `--user-data-dir`. */
  userDataDir: string;
  /** Profile slug (e.g. `'default'`, `'work'`, or `'ephemeral-<id>'`). */
  slug: string;
  /** When true, directory is deleted after the Chrome process exits. */
  ephemeral: boolean;
  /** Default downloads directory seeded into Chrome Preferences. */
  downloadsDir: string;
}

export interface ManagedChromeLockMeta {
  pid: number;
  wsEndpoint: string;
  guardProxyPort?: number;
  startedAt: number;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // EPERM means process exists but belongs to another user.
    return code === 'EPERM';
  }
}

/**
 * Resolve the `--user-data-dir` for a managed real Chrome session.
 *
 * Defaults to a persistent profile (`~/.xopc/chrome-profiles/default`) so users
 * do not have to re-authenticate on every session, unless `profile.storage` is
 * explicitly `'temporary'`.
 */
export function resolveManagedChromeProfile(
  config: Config['browser'],
  sessionId: string,
  baseRoot?: string,
): ResolvedManagedChromeProfile {
  const root = resolve(baseRoot || config.profile?.dir?.trim() || join(resolveStateDir(), 'chrome-profiles'));
  const downloadsDir = join(resolveStateDir(), 'browser-downloads');
  const storageMode = config.profile?.storage ?? 'existing';

  if (storageMode === 'temporary') {
    const safeSession = sessionId.replace(/[^a-z0-9._-]/gi, '').slice(0, 32) || 'session';
    const slug = `ephemeral-${safeSession}`;
    return {
      userDataDir: join(root, '.ephemeral', slug),
      slug,
      ephemeral: true,
      downloadsDir,
    };
  }

  const envProfile = process.env.XOPC_BROWSER_PROFILE?.trim();
  const rawName = (envProfile || config.profile?.name || 'default').trim();
  // Map legacy 'ephemeral' default to 'default' for persistent real-Chrome mode
  // unless user explicitly selected `storage: 'temporary'`.
  const normalizedSlug = rawName === 'ephemeral' || !SAFE_PROFILE_SLUG_RE.test(rawName)
    ? 'default'
    : rawName;

  return {
    userDataDir: join(root, normalizedSlug),
    slug: normalizedSlug,
    ephemeral: false,
    downloadsDir,
  };
}

/** Ensure the profile directory exists, clean stale locks from dead processes, and seed Preferences. */
export function prepareManagedChromeProfileDir(profile: ResolvedManagedChromeProfile): void {
  mkdirSync(profile.userDataDir, { recursive: true, mode: 0o700 });
  mkdirSync(profile.downloadsDir, { recursive: true, mode: 0o700 });

  const lockMeta = readManagedChromeLock(profile.userDataDir);
  if (lockMeta && !isPidAlive(lockMeta.pid)) {
    log.info({ userDataDir: profile.userDataDir, stalePid: lockMeta.pid }, 'Cleaning stale managed Chrome lock files');
    clearManagedChromeLock(profile.userDataDir);
    for (const file of CHROME_SINGLETON_FILES) {
      try {
        rmSync(join(profile.userDataDir, file), { force: true });
      } catch {
        // Best-effort cleanup of stale Chromium singleton files.
      }
    }
  }

  const defaultDir = join(profile.userDataDir, 'Default');
  const prefsPath = join(defaultDir, 'Preferences');
  if (!existsSync(prefsPath)) {
    mkdirSync(defaultDir, { recursive: true, mode: 0o700 });
    const initialPrefs = {
      browser: {
        check_default_browser: false,
      },
      credentials_enable_service: false,
      profile: {
        password_manager_enabled: false,
        default_content_setting_values: {
          notifications: 2,
        },
      },
      download: {
        default_directory: profile.downloadsDir,
        prompt_for_download: false,
      },
      translate: {
        enabled: false,
      },
    };
    try {
      writeFileSync(prefsPath, JSON.stringify(initialPrefs, null, 2), { mode: 0o600 });
    } catch {
      // Non-fatal; Chrome will initialize default Preferences itself.
    }
  }
}

export function readManagedChromeLock(userDataDir: string): ManagedChromeLockMeta | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(userDataDir, LOCK_META_FILE), 'utf8')) as Partial<ManagedChromeLockMeta>;
    if (typeof raw.pid === 'number' && typeof raw.wsEndpoint === 'string') {
      return {
        pid: raw.pid,
        wsEndpoint: raw.wsEndpoint,
        ...(typeof raw.guardProxyPort === 'number' ? { guardProxyPort: raw.guardProxyPort } : {}),
        startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : Date.now(),
      };
    }
  } catch {
    // Missing or unreadable lock metadata.
  }
  return undefined;
}

export function writeManagedChromeLock(userDataDir: string, meta: ManagedChromeLockMeta): void {
  try {
    writeFileSync(join(userDataDir, LOCK_META_FILE), JSON.stringify(meta, null, 2), { mode: 0o600 });
  } catch {
    // Best-effort metadata persistence.
  }
}

export function clearManagedChromeLock(userDataDir: string): void {
  try {
    rmSync(join(userDataDir, LOCK_META_FILE), { force: true });
  } catch {
    // Ignore cleanup race.
  }
}

export function cleanupEphemeralProfileDir(profile: ResolvedManagedChromeProfile): void {
  if (!profile.ephemeral) return;
  try {
    rmSync(profile.userDataDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup of ephemeral profile directory.
  }
}
