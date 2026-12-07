import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

import { createLogger } from '../utils/logger.js';
import type { P2pPeerPathSnapshot } from './p2p-link-types.js';

const log = createLogger('P2pLink:Process');

export type DaemonAdminCommand =
  | { cmd: 'allow_peer'; endpoint_id: string }
  | { cmd: 'revoke_peer'; endpoint_id: string }
  | { cmd: 'replace_allowed_peers'; endpoint_ids: string[] }
  | { cmd: 'open_pairing_window'; ttl_secs: number }
  | { cmd: 'close_pairing_window' }
  | { cmd: 'network_changed' }
  | { cmd: 'status' }
  | { cmd: 'shutdown' };

export type DaemonEvent =
  | { event: 'ready'; endpoint_id: string; endpoint_addr: unknown }
  | { event: 'status'; endpoint_id: string; allowed_peers: number; active_peers: P2pPeerPathSnapshot[] }
  | { event: 'ok'; cmd: string; detail?: string | null }
  | { event: 'error'; message: string };

export type SpawnP2pLinkDaemonOptions = {
  binaryPath: string;
  gatewayTarget: string;
  keyPath: string;
  relayUrls: string[];
  discoveryUrl?: string;
  disableRelays?: boolean;
  allowPeers?: string[];
  readyTimeoutMs?: number;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
};

export type P2pLinkProcessHandle = {
  readonly pid: number | null;
  readonly endpointId: string;
  readonly endpointAddr: unknown;
  sendCommand(cmd: DaemonAdminCommand): Promise<DaemonEvent>;
  stop(): Promise<void>;
};

export async function spawnP2pLinkDaemon(
  opts: SpawnP2pLinkDaemonOptions,
): Promise<P2pLinkProcessHandle> {
  const args: string[] = [
    '--gateway-target',
    opts.gatewayTarget,
    '--key-path',
    opts.keyPath,
  ];

  if (opts.disableRelays) {
    args.push('--disable-relays');
  } else {
    for (const url of opts.relayUrls) {
      args.push('--relay-url', url);
    }
  }

  if (opts.discoveryUrl && !opts.disableRelays) {
    args.push('--discovery-url', opts.discoveryUrl);
  }

  for (const peer of opts.allowPeers ?? []) {
    args.push('--allow-peer', peer);
  }

  const child: ChildProcess = spawn(opts.binaryPath, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env },
  });

  if (!child.stdin || !child.stdout || !child.stderr) {
    child.kill('SIGKILL');
    throw new Error('xopc-link-daemon spawned without stdio pipes');
  }

  const stderrLines = createInterface({ input: child.stderr });
  stderrLines.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    log.debug({ pid: child.pid, linePreview: trimmed.slice(0, 240) }, `daemon: ${trimmed.slice(0, 240)}`);
  });

  type PendingReply = {
    resolve: (ev: DaemonEvent) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  };

  const pendingReplies: PendingReply[] = [];
  let closed = false;

  const failAllPending = (reason: string) => {
    while (pendingReplies.length > 0) {
      const next = pendingReplies.shift()!;
      clearTimeout(next.timer);
      next.reject(new Error(reason));
    }
  };

  let readyResolve: ((ev: Extract<DaemonEvent, { event: 'ready' }>) => void) | null = null;
  let readyReject: ((err: Error) => void) | null = null;

  const readyPromise = new Promise<Extract<DaemonEvent, { event: 'ready' }>>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });

  const readyTimeout = setTimeout(() => {
    if (readyReject) {
      const reject = readyReject;
      readyResolve = null;
      readyReject = null;
      child.kill('SIGKILL');
      reject(new Error(`xopc-link-daemon timed out waiting for ready event (${opts.readyTimeoutMs ?? 15_000}ms)`));
    }
  }, opts.readyTimeoutMs ?? 15_000);

  const stdoutLines = createInterface({ input: child.stdout });
  stdoutLines.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: DaemonEvent;
    try {
      parsed = JSON.parse(trimmed) as DaemonEvent;
    } catch {
      log.warn({ pid: child.pid, linePreview: trimmed.slice(0, 160) }, 'Non-JSON line from xopc-link-daemon stdout');
      return;
    }

    if (parsed.event === 'ready' && readyResolve) {
      clearTimeout(readyTimeout);
      const resolve = readyResolve;
      readyResolve = null;
      readyReject = null;
      resolve(parsed);
      return;
    }

    const waiter = pendingReplies.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(parsed);
    }
  });

  child.once('error', (err) => {
    closed = true;
    clearTimeout(readyTimeout);
    if (readyReject) {
      const reject = readyReject;
      readyResolve = null;
      readyReject = null;
      reject(err);
    }
    failAllPending(`xopc-link-daemon process error: ${err.message}`);
  });

  child.once('exit', (code, signal) => {
    closed = true;
    clearTimeout(readyTimeout);
    stdoutLines.close();
    stderrLines.close();
    if (readyReject) {
      const reject = readyReject;
      readyResolve = null;
      readyReject = null;
      reject(new Error(`xopc-link-daemon exited before ready (code=${code ?? 'null'}, signal=${signal ?? 'null'})`));
    }
    failAllPending(`xopc-link-daemon exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`);
    opts.onExit?.(code, signal);
  });

  const ready = await readyPromise;

  const sendCommand = (cmd: DaemonAdminCommand): Promise<DaemonEvent> => {
    if (closed || !child.stdin?.writable) {
      return Promise.reject(new Error('xopc-link-daemon is not running'));
    }
    return new Promise<DaemonEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = pendingReplies.findIndex((p) => p.timer === timer);
        if (idx >= 0) pendingReplies.splice(idx, 1);
        reject(new Error(`xopc-link-daemon command timed out: ${cmd.cmd}`));
      }, 5_000);
      pendingReplies.push({ resolve, reject, timer });
      try {
        child.stdin!.write(`${JSON.stringify(cmd)}\n`);
      } catch (err) {
        const idx = pendingReplies.findIndex((p) => p.timer === timer);
        if (idx >= 0) pendingReplies.splice(idx, 1);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  const stop = async (): Promise<void> => {
    if (closed) return;
    try {
      await sendCommand({ cmd: 'shutdown' });
    } catch {
      /* fall through to signal termination */
    }
    if (closed) return;
    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => {
        if (!closed) child.kill('SIGKILL');
        resolve();
      }, 3_000);
      child.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
      if (!closed) child.kill('SIGTERM');
    });
  };

  return {
    pid: child.pid ?? null,
    endpointId: ready.endpoint_id,
    endpointAddr: ready.endpoint_addr,
    sendCommand,
    stop,
  };
}
