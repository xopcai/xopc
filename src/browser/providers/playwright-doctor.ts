import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface PlaywrightChromiumDoctorResult {
  installed: boolean;
  executablePath?: string | null;
  source?: 'playwright' | 'system';
  reason?: string;
}

const SYSTEM_CHROMIUM_CANDIDATES: Record<string, string[]> = {
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ],
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ],
};

/** Locate a locally installed Chromium-family browser binary as a zero-install fallback. */
export async function findSystemChromiumExecutable(): Promise<string | undefined> {
  const candidates = SYSTEM_CHROMIUM_CANDIDATES[process.platform] ?? [];
  for (const candidate of candidates) {
    try {
      const st = await stat(candidate);
      if (st.isFile()) return candidate;
    } catch {
      // Candidate not installed on this host.
    }
  }
  return undefined;
}

function playwrightMissingError(cause: unknown): Error {
  return new Error(
    'Browser automation requires playwright-core@1.60.0. Install it alongside @xopcai/xopc; '
    + 'use npm install -g when xopc is installed globally.',
    { cause },
  );
}

/** Root directory of the `playwright-core` package (Electron extraResources or node_modules). */
export function resolvePlaywrightCoreRoot(): string {
  const envRoot = process.env.XOPC_PLAYWRIGHT_CORE_ROOT?.trim();
  if (envRoot) {
    const pkgJson = join(envRoot, 'package.json');
    if (!existsSync(pkgJson)) {
      throw new Error(`playwright-core package.json not found under XOPC_PLAYWRIGHT_CORE_ROOT (${envRoot})`);
    }
    return envRoot;
  }

  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const bundledRoot = join(resourcesPath, 'playwright-core');
    if (existsSync(join(bundledRoot, 'package.json'))) return bundledRoot;
  }

  try {
    const require = createRequire(fileURLToPath(import.meta.url));
    const pkgJson = require.resolve('playwright-core/package.json');
    return dirname(pkgJson);
  } catch (cause) {
    throw playwrightMissingError(cause);
  }
}

/** Absolute path to bundled `playwright-core/cli.js` (same revision as runtime). */
export function resolvePlaywrightCoreCliPath(): string {
  return join(resolvePlaywrightCoreRoot(), 'cli.js');
}

/** Load playwright-core (Electron extraResources or node_modules). */
export async function loadPlaywrightCoreModule(): Promise<typeof import('playwright-core')> {
  const entry = join(resolvePlaywrightCoreRoot(), 'index.js');
  try {
    return createRequire(import.meta.url)(entry) as typeof import('playwright-core');
  } catch (cause) {
    throw playwrightMissingError(cause);
  }
}

/** Check whether playwright-core's default Chromium revision is on disk. */
export async function playwrightChromiumDoctor(): Promise<PlaywrightChromiumDoctorResult> {
  try {
    const pw = await loadPlaywrightCoreModule();
    const chromium = pw.chromium
      ?? (pw as { default?: { chromium?: (typeof pw)['chromium'] } }).default?.chromium;
    if (!chromium?.executablePath) {
      return { installed: false, reason: 'playwright-core missing' };
    }

    let executablePath: string;
    try {
      executablePath = chromium.executablePath();
    } catch (err) {
      return {
        installed: false,
        reason: err instanceof Error ? err.message : String(err),
      };
    }

    try {
      const st = await stat(executablePath);
      if (st.isFile()) return { installed: true, executablePath, source: 'playwright' };
    } catch {
      // Fall through to system Chromium detection.
    }
    const systemExecutable = await findSystemChromiumExecutable();
    if (systemExecutable) {
      return { installed: true, executablePath: systemExecutable, source: 'system' };
    }
    return {
      installed: false,
      executablePath,
      reason: 'Chromium executable not found on disk',
    };
  } catch (e) {
    return { installed: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
