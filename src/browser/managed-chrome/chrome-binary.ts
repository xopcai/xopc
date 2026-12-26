import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { playwrightChromiumDoctor } from '../providers/playwright-doctor.js';

export type ManagedChromeChannel =
  | 'auto'
  | 'chrome'
  | 'chrome-for-testing'
  | 'edge'
  | 'brave'
  | 'chromium';

export type ManagedChromeBrand =
  | 'chrome'
  | 'edge'
  | 'brave'
  | 'chromium'
  | 'chrome-for-testing'
  | 'custom';

export interface ResolvedChromeBinary {
  executablePath: string;
  brand: ManagedChromeBrand;
  source: 'explicit' | 'system' | 'playwright';
}

interface BinaryCandidate {
  brand: ManagedChromeBrand;
  paths: string[];
}

function getPlatformCandidates(platform: NodeJS.Platform = process.platform): BinaryCandidate[] {
  if (platform === 'darwin') {
    const home = homedir();
    return [
      {
        brand: 'chrome',
        paths: [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
        ],
      },
      {
        brand: 'edge',
        paths: [
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          join(home, 'Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'),
        ],
      },
      {
        brand: 'brave',
        paths: [
          '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
          join(home, 'Applications/Brave Browser.app/Contents/MacOS/Brave Browser'),
        ],
      },
      {
        brand: 'chromium',
        paths: [
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
          join(home, 'Applications/Chromium.app/Contents/MacOS/Chromium'),
        ],
      },
    ];
  }

  if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    const programFiles = process.env.PROGRAMFILES ?? 'C:\\Program Files';
    const programFilesX86 = process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
    return [
      {
        brand: 'chrome',
        paths: [
          join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ],
      },
      {
        brand: 'edge',
        paths: [
          join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ],
      },
      {
        brand: 'brave',
        paths: [
          join(programFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
          join(programFilesX86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
          join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
        ],
      },
      {
        brand: 'chromium',
        paths: [
          join(localAppData, 'Chromium', 'Application', 'chrome.exe'),
        ],
      },
    ];
  }

  return [
    {
      brand: 'chrome',
      paths: [
        '/usr/bin/google-chrome-stable',
        '/usr/bin/google-chrome',
        '/opt/google/chrome/chrome',
      ],
    },
    {
      brand: 'edge',
      paths: [
        '/usr/bin/microsoft-edge-stable',
        '/usr/bin/microsoft-edge',
      ],
    },
    {
      brand: 'brave',
      paths: [
        '/usr/bin/brave-browser-stable',
        '/usr/bin/brave-browser',
      ],
    },
    {
      brand: 'chromium',
      paths: [
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/snap/bin/chromium',
      ],
    },
  ];
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    const st = await stat(path);
    return st.isFile();
  } catch {
    return false;
  }
}

export interface ResolveChromeBinaryOptions {
  executablePath?: string;
  channel?: ManagedChromeChannel;
  platform?: NodeJS.Platform;
  /** Injectable existence checker for deterministic unit tests. */
  checkFile?: (path: string) => Promise<boolean>;
  /** Injectable Playwright Chromium lookup for deterministic unit tests. */
  resolvePlaywrightBinary?: () => Promise<string | undefined>;
}

/**
 * Locate the best available real Chrome / Chromium-family binary on this host.
 * Returns `undefined` when none is installed so desktop callers can fall back
 * silently to the Electron embedded browser.
 */
export async function resolveManagedChromeBinary(
  options: ResolveChromeBinaryOptions = {},
): Promise<ResolvedChromeBinary | undefined> {
  const check = options.checkFile ?? isExecutableFile;
  const channel = options.channel ?? 'auto';

  if (options.executablePath?.trim()) {
    const explicit = options.executablePath.trim();
    if (await check(explicit)) {
      return { executablePath: explicit, brand: 'custom', source: 'explicit' };
    }
  }

  const resolvePlaywright = options.resolvePlaywrightBinary ?? (async () => {
    const doc = await playwrightChromiumDoctor();
    if (doc.installed && doc.source === 'playwright' && doc.executablePath && existsSync(doc.executablePath)) {
      return doc.executablePath;
    }
    return undefined;
  });

  if (channel === 'chrome-for-testing') {
    const pwPath = await resolvePlaywright();
    if (pwPath) {
      return { executablePath: pwPath, brand: 'chrome-for-testing', source: 'playwright' };
    }
    return undefined;
  }

  const candidates = getPlatformCandidates(options.platform);
  const filtered = channel === 'auto'
    ? candidates
    : candidates.filter((entry) => entry.brand === channel);

  for (const entry of filtered) {
    for (const candidatePath of entry.paths) {
      if (await check(candidatePath)) {
        return { executablePath: candidatePath, brand: entry.brand, source: 'system' };
      }
    }
  }

  if (channel === 'auto' || channel === 'chromium') {
    const pwPath = await resolvePlaywright();
    if (pwPath) {
      return { executablePath: pwPath, brand: 'chrome-for-testing', source: 'playwright' };
    }
  }

  return undefined;
}

/** Determine whether the current host environment can display a headed Chrome window. */
export function hasGraphicalDisplay(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  if (env.CI === 'true' || env.CI === '1' || env.VITEST === 'true') return false;
  if (platform === 'darwin') {
    return !env.SSH_CONNECTION;
  }
  if (platform === 'win32') {
    return true;
  }
  return Boolean(env.DISPLAY?.trim() || env.WAYLAND_DISPLAY?.trim());
}
