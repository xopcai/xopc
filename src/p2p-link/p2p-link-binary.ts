import { accessSync, constants } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DAEMON_NAME = process.platform === 'win32' ? 'xopc-link-daemon.exe' : 'xopc-link-daemon';

function isExecutable(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function repoRootCandidates(): string[] {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  return [
    process.cwd(),
    resolve(currentDir, '..', '..'),
    resolve(currentDir, '..', '..', '..'),
  ];
}

/**
 * Resolves the `xopc-link-daemon` sidecar binary in deterministic priority order:
 * 1. Explicit override via argument or `XOPC_LINK_DAEMON_BIN`
 * 2. Packaged Electron resources (`<resourcesPath>/bin/xopc-link-daemon`)
 * 3. Local Rust workspace release/debug builds (`native/xopc-link/target/{release,debug}/...`)
 * 4. System `PATH`
 */
export function resolveP2pLinkDaemonBinary(overridePath?: string): string | null {
  const candidates: string[] = [];

  const explicit = overridePath?.trim() || process.env.XOPC_LINK_DAEMON_BIN?.trim();
  if (explicit) {
    candidates.push(explicit);
  }

  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    candidates.push(join(resourcesPath, 'bin', DAEMON_NAME));
  }

  for (const root of repoRootCandidates()) {
    candidates.push(
      join(root, 'native', 'xopc-link', 'target', 'release', DAEMON_NAME),
      join(root, 'native', 'xopc-link', 'target', 'debug', DAEMON_NAME),
      join(root, 'electron', 'resources', 'bin', DAEMON_NAME),
    );
  }

  const pathDirs = (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean);
  for (const dir of pathDirs) {
    candidates.push(join(dir, DAEMON_NAME));
  }

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (isExecutable(candidate)) {
      return candidate;
    }
  }
  return null;
}
