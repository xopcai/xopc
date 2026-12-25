import { access, lstat, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

export type NativeCommandSandbox = { access: 'read-only' | 'workspace-write'; network: boolean; workspace: string };

let nativeSandboxAvailabilityPromise: Promise<boolean> | undefined;

/** Detect whether the host OS provides a supported native command sandbox (`sandbox-exec` or `bwrap`). */
export function isNativeSandboxAvailable(): Promise<boolean> {
  if (!nativeSandboxAvailabilityPromise) {
    nativeSandboxAvailabilityPromise = (async () => {
      if (process.platform === 'darwin') {
        try {
          await access('/usr/bin/sandbox-exec');
          return true;
        } catch {
          return false;
        }
      }
      if (process.platform === 'linux') {
        const candidates = (process.env.PATH ?? '/usr/bin:/bin').split(delimiter).map(path => `${path}/bwrap`);
        for (const path of candidates) {
          try {
            await access(path);
            return true;
          } catch {
            // Try next PATH entry.
          }
        }
        return false;
      }
      return false;
    })();
  }
  return nativeSandboxAvailabilityPromise;
}

/** The selected OS boundary must be available; execution never falls back to an unrestricted host. */
export async function sandboxCommand(launch: { executable: string; args: string[]; shell: boolean }, sandbox: NativeCommandSandbox) {
  const workspace = await realpath(sandbox.workspace);
  const program = launch.shell ? '/bin/sh' : launch.executable;
  const args = launch.shell ? ['-c', launch.executable] : launch.args;
  const gitPath = join(workspace, '.git');
  const gitIsPointerFile = await lstat(gitPath).then(s => s.isFile()).catch(() => false);
  const gitHooksPath = join(gitPath, 'hooks');
  const gitConfigPath = join(gitPath, 'config');

  if (process.platform === 'darwin') {
    await access('/usr/bin/sandbox-exec');
    const writePaths = sandbox.access === 'workspace-write' ? [workspace, await realpath(tmpdir())] : [];
    const gitProtections = sandbox.access === 'workspace-write'
      ? [
          `(deny file-write* (subpath ${JSON.stringify(gitHooksPath)}))`,
          `(deny file-write* (literal ${JSON.stringify(gitConfigPath)}))`,
          ...(gitIsPointerFile ? [`(deny file-write* (literal ${JSON.stringify(gitPath)}))`] : []),
        ].join(' ')
      : '';
    // Seatbelt evaluates matching rules in last-match-wins order: deny rules after workspace allow
    // prevent sandboxed commands from tampering with Git hooks/config for host-side escape.
    const profile = [
      '(version 1)',
      '(allow default)',
      '(deny file-write*)',
      ...writePaths.map(path => `(allow file-write* (subpath ${JSON.stringify(path)}))`),
      gitProtections,
      sandbox.network ? '' : '(deny network*)',
    ].filter(Boolean).join(' ');
    return { executable: '/usr/bin/sandbox-exec', args: ['-p', profile, program, ...args], shell: false };
  }
  if (process.platform === 'linux') {
    const candidates = (process.env.PATH ?? '/usr/bin:/bin').split(delimiter).map(path => `${path}/bwrap`);
    let bwrap: string | undefined;
    for (const path of candidates) { try { await access(path); bwrap = path; break; } catch {} }
    if (!bwrap) throw new Error('OS sandbox requires bubblewrap (bwrap) on Linux. Install it before selecting sandboxed execution.');
    const gitRoOverlays = sandbox.access === 'workspace-write'
      ? [
          '--ro-bind-try', gitHooksPath, gitHooksPath,
          '--ro-bind-try', gitConfigPath, gitConfigPath,
          ...(gitIsPointerFile ? ['--ro-bind-try', gitPath, gitPath] : []),
        ]
      : [];
    return { executable: bwrap, shell: false, args: ['--die-with-parent', '--new-session', '--unshare-pid', '--unshare-uts', '--unshare-ipc',
      ...(sandbox.network ? [] : ['--unshare-net']), '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
      ...(sandbox.access === 'workspace-write' ? ['--bind', workspace, workspace, '--tmpfs', '/tmp', ...gitRoOverlays] : []), '--', program, ...args] };
  }
  throw new Error(`Native OS sandbox is unavailable on ${process.platform}. Choose an available execution environment explicitly.`);
}
