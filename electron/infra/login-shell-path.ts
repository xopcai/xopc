import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const PATH_MARKER = '__XOPC_LOGIN_PATH__';
const RESOLVE_TIMEOUT_MS = 4_000;

let cachedLoginPath: string | undefined;
let inflightResolve: Promise<string> | null = null;

function dedupePathEntries(entries: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of entries) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

async function discoverFallbackToolDirs(home: string, platform: NodeJS.Platform): Promise<string[]> {
  if (platform === 'win32') return [];
  const dirs = [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/local/sbin',
    join(home, '.local', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.cargo', 'bin'),
    join(home, 'go', 'bin'),
    join(home, '.fnm', 'current', 'bin'),
    join(home, '.asdf', 'shims'),
    join(home, '.mise', 'shims'),
  ];
  // Include newest installed nvm node bin directory when present
  try {
    const nvmVersions = join(home, '.nvm', 'versions', 'node');
    const entries = (await readdir(nvmVersions)).filter((v) => v.startsWith('v')).sort().reverse();
    if (entries[0]) {
      dirs.push(join(nvmVersions, entries[0], 'bin'));
    }
  } catch {
    /* nvm not installed */
  }
  return dirs;
}

/**
 * Extracts a login-shell PATH on macOS/Linux so packaged GUI Electron apps (whose default
 * `process.env.PATH` is only `/usr/bin:/bin:/usr/sbin:/sbin`) can discover user-installed
 * developer CLIs (`claude`, `codex`, `pnpm`, `node`, `vitest`, `cargo`, `go`, etc.).
 */
export async function resolveLoginShellPath(options?: {
  forceRefresh?: boolean;
  platform?: NodeJS.Platform;
  basePath?: string;
  shell?: string;
  home?: string;
  execShell?: (shell: string) => Promise<string>;
}): Promise<string> {
  const isCustom = Boolean(options?.platform || options?.basePath !== undefined || options?.shell || options?.home || options?.execShell);
  if (!isCustom && !options?.forceRefresh && cachedLoginPath) {
    return cachedLoginPath;
  }
  if (!isCustom && !options?.forceRefresh && inflightResolve) {
    return inflightResolve;
  }

  const run = async (): Promise<string> => {
    const platform = options?.platform ?? process.platform;
    const basePath = options?.basePath ?? process.env.PATH ?? '';
    const baseEntries = basePath.split(delimiter).filter(Boolean);

    if (platform === 'win32') {
      return dedupePathEntries(baseEntries).join(delimiter);
    }

    const home = options?.home ?? homedir();
    const shell = options?.shell ?? process.env.SHELL ?? (platform === 'darwin' ? '/bin/zsh' : '/bin/bash');

    let shellEntries: string[] = [];
    try {
      const stdout = options?.execShell
        ? await options.execShell(shell)
        : (
            await execFileAsync(
              shell,
              ['-ilc', `printf '${PATH_MARKER}%s${PATH_MARKER}' "$PATH"`],
              {
                timeout: RESOLVE_TIMEOUT_MS,
                maxBuffer: 64 * 1024,
                env: {
                  ...process.env,
                  HOME: home,
                  TERM: 'dumb',
                },
              },
            )
          ).stdout;
      const start = stdout.indexOf(PATH_MARKER);
      const end = start >= 0 ? stdout.indexOf(PATH_MARKER, start + PATH_MARKER.length) : -1;
      const extracted = start >= 0 && end > start
        ? stdout.slice(start + PATH_MARKER.length, end)
        : stdout.trim();
      if (extracted) {
        shellEntries = extracted.split(delimiter).filter(Boolean);
      }
    } catch {
      /* fall back to well-known directories + current PATH */
    }

    const fallbackDirs = await discoverFallbackToolDirs(home, platform);
    return dedupePathEntries([...shellEntries, ...baseEntries, ...fallbackDirs]).join(delimiter);
  };

  if (isCustom) {
    return run();
  }

  inflightResolve = run()
    .then((resolved) => {
      cachedLoginPath = resolved;
      return resolved;
    })
    .finally(() => {
      inflightResolve = null;
    });
  return inflightResolve;
}

export function getCachedLoginShellPath(): string | undefined {
  return cachedLoginPath;
}

export function clearLoginShellPathCacheForTests(): void {
  cachedLoginPath = undefined;
  inflightResolve = null;
}

export function applyLoginShellPath(env: NodeJS.ProcessEnv, resolvedPath: string | undefined): NodeJS.ProcessEnv {
  if (!resolvedPath) return env;
  return {
    ...env,
    PATH: resolvedPath,
  };
}
