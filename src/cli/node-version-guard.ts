/**
 * Lightweight Node.js version guard executed before loading CLI/Gateway modules.
 * Must stay strictly compatible with older Node.js runtimes (no Node 22+/26+ APIs
 * or import attributes) so users who install `@xopcai/xopc` with npm/pnpm on an
 * older Node version receive actionable guidance instead of a syntax/runtime crash.
 */

export const MIN_NODE_VERSION = { major: 26, minor: 12, patch: 1 } as const;
// Electron 45 runs the embedded Gateway and the desktop dev CLI on this Node release.
const MIN_ELECTRON_NODE_VERSION = { major: 24, minor: 22, patch: 0 } as const;
export const MIN_NODE_VERSION_LABEL = formatNodeVersion(MIN_NODE_VERSION);

export interface ParsedNodeVersion {
  major: number;
  minor: number;
  patch: number;
}

export function formatNodeVersion({ major, minor, patch }: ParsedNodeVersion): string {
  return `${major}.${minor}.${patch}`;
}

export function getMinimumNodeVersion(electronVersion = process.versions.electron): ParsedNodeVersion {
  return electronVersion ? MIN_ELECTRON_NODE_VERSION : MIN_NODE_VERSION;
}

export function parseNodeVersion(rawVersion: string): ParsedNodeVersion | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/i.exec(rawVersion.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return { major, minor, patch };
}

export function isSupportedNodeVersion(rawVersion: string, minimum = getMinimumNodeVersion()): boolean {
  const parsed = parseNodeVersion(rawVersion);
  if (!parsed) return false;
  if (parsed.major !== minimum.major) {
    return parsed.major > minimum.major;
  }
  if (parsed.minor !== minimum.minor) {
    return parsed.minor > minimum.minor;
  }
  return parsed.patch >= minimum.patch;
}

export function formatUnsupportedNodeVersionMessage(currentVersion: string, electronVersion = process.versions.electron): string {
  const trimmed = currentVersion.trim();
  const normalized = !trimmed ? 'unknown' : /^v/i.test(trimmed) ? trimmed : `v${trimmed}`;
  if (electronVersion) {
    return `xopc Desktop requires bundled Node.js >= ${formatNodeVersion(MIN_ELECTRON_NODE_VERSION)} `
      + `(Electron ${electronVersion} detected ${normalized}). Update xopc Desktop to continue.`;
  }
  return [
    `xopc requires Node.js >= ${MIN_NODE_VERSION_LABEL} (detected ${normalized}).`,
    '',
    'Install without managing Node.js manually:',
    '  • macOS Desktop (Homebrew):  brew install --cask xopcai/tap/xopc',
    '  • Desktop app (all OS):      https://xopc.ai/en#download',
    '  • macOS / Linux / WSL CLI:   curl -fsSL https://xopc.ai/install.sh | bash',
    '  • Windows PowerShell CLI:    irm https://xopc.ai/install.ps1 | iex',
    '',
    `Or switch to Node.js >= ${MIN_NODE_VERSION_LABEL} (e.g. via nvm, fnm, or mise) and run xopc again.`,
  ].join('\n');
}

export function ensureSupportedNodeVersion(
  currentVersion: string = process.versions.node,
  writeError: (text: string) => void = (text) => {
    process.stderr.write(`${text}\n`);
  },
  exit: (code: number) => never = (code) => process.exit(code),
  electronVersion = process.versions.electron,
): void {
  if (isSupportedNodeVersion(currentVersion, getMinimumNodeVersion(electronVersion))) {
    return;
  }
  writeError(formatUnsupportedNodeVersionMessage(currentVersion, electronVersion));
  exit(1);
}
