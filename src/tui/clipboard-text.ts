import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';

export class ClipboardTextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClipboardTextError';
  }
}

/** Max payload encoded into OSC 52 (~75 KB raw ≈ 100 KB base64) to stay within terminal limits. */
const OSC52_MAX_BYTES = 75_000;

export function formatOsc52Sequence(
  text: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const buf = Buffer.from(text, 'utf8');
  const payload = (buf.length > OSC52_MAX_BYTES ? buf.subarray(0, OSC52_MAX_BYTES) : buf).toString('base64');
  const osc = `\x1b]52;c;${payload}\x07`;
  if (env.TMUX) {
    // Wrap OSC 52 in tmux DCS passthrough with doubled ESC bytes.
    return `\x1bPtmux;\x1b${osc}\x1b\\`;
  }
  if (env.STY) {
    return `\x1bP${osc}\x1b\\`;
  }
  return osc;
}

export function isRemoteTerminalSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.SSH_TTY || env.SSH_CONNECTION || env.SSH_CLIENT);
}

function tryWriteOsc52(
  text: string,
  writeStream: Pick<NodeJS.WriteStream, 'isTTY' | 'write'> = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!writeStream.isTTY) return false;
  try {
    writeStream.write(formatOsc52Sequence(text, env));
    return true;
  } catch {
    return false;
  }
}

function tryWrite(command: string, args: string[], text: string): boolean {
  const result = spawnSync(command, args, {
    input: text,
    timeout: 3000,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  return !result.error && result.status === 0;
}

/**
 * Copy text to the system clipboard using platform tools, with automatic
 * OSC 52 support for SSH/tmux/remote TTY sessions or missing clipboard binaries.
 */
export async function copyTextToClipboard(text: string): Promise<void> {
  if (isRemoteTerminalSession() && tryWriteOsc52(text)) {
    return;
  }

  if (process.platform === 'darwin') {
    if (tryWrite('pbcopy', [], text)) return;
    if (tryWriteOsc52(text)) return;
    throw new ClipboardTextError('pbcopy failed');
  }

  if (process.platform === 'win32') {
    if (tryWrite('clip.exe', [], text)) return;
    if (tryWriteOsc52(text)) return;
    throw new ClipboardTextError('clip.exe failed');
  }

  const candidates: Array<[string, string[]]> = process.env.WAYLAND_DISPLAY
    ? [
        ['wl-copy', []],
        ['xclip', ['-selection', 'clipboard']],
        ['xsel', ['--clipboard', '--input']],
      ]
    : [
        ['xclip', ['-selection', 'clipboard']],
        ['xsel', ['--clipboard', '--input']],
        ['wl-copy', []],
      ];

  for (const [command, args] of candidates) {
    if (tryWrite(command, args, text)) return;
  }

  if (tryWriteOsc52(text)) return;

  throw new ClipboardTextError('No supported clipboard command found');
}
