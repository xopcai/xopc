import { createInterface } from 'node:readline';

import { spawnStdioProcess } from '../process/run-process.js';
import { createLogger } from '../utils/logger.js';
import type { P2pPeerPathSnapshot } from './p2p-link-types.js';

const log = createLogger('P2pLink:Process');

export type DaemonVoiceSignalPayload = {
  kind: 'offer' | 'answer' | 'candidate';
  sdp?: string;
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
};

export type DaemonVoiceStats = {
  rttMs: number;
  jitterMs: number;
  packetLossPct: number;
  plcRatePct: number;
  targetJitterMs: number;
  queuedFrames: number;
  underrunCount: number;
  fecRecoveredCount: number;
  plcFrames: number;
  framesPlayed: number;
  level: 'good' | 'fair' | 'poor';
};

export type DaemonVoiceEouRequest = {
  text: string;
  silenceDurationMs: number;
  speechDurationMs?: number;
  isAssistantSpeaking?: boolean;
  vadMode?: string;
  recentTurns?: ReadonlyArray<{ role: string; text: string }>;
};

export type DaemonVoiceEouResponse = {
  pEndOfTurn: number;
  pBackchannel: number;
  source: string;
  latencyMs: number;
};

export type DaemonAdminCommand =
  | { cmd: 'allow_peer'; endpoint_id: string }
  | { cmd: 'revoke_peer'; endpoint_id: string }
  | { cmd: 'replace_allowed_peers'; endpoint_ids: string[] }
  | { cmd: 'open_pairing_window'; ttl_secs: number }
  | { cmd: 'close_pairing_window' }
  | { cmd: 'network_changed' }
  | { cmd: 'status' }
  | {
      cmd: 'voice_open_session';
      session_id: string;
      media_token: string;
      mode: 'quic_opus' | 'webrtc_opus';
      ipc_socket_path?: string;
      connection_epoch?: number;
      opus_config?: {
        sampleRate: number;
        channels: number;
        uplinkBitrateBps: number;
        downlinkBitrateBps: number;
        dtx: boolean;
        inbandFec: boolean;
      };
    }
  | { cmd: 'voice_update_epoch'; session_id: string; connection_epoch: number }
  | { cmd: 'voice_web_rtc_signal'; session_id: string; signal: DaemonVoiceSignalPayload }
  | { cmd: 'voice_close_session'; session_id: string }
  | { cmd: 'voice_session_stats'; session_id: string }
  | { cmd: 'voice_eval_turn'; request: DaemonVoiceEouRequest }
  | { cmd: 'shutdown' };

export type DaemonEvent =
  | { id?: number; event: 'ready'; endpoint_id: string; endpoint_addr: unknown }
  | {
      id?: number;
      event: 'status';
      endpoint_id: string;
      allowed_peers: number;
      active_peers: P2pPeerPathSnapshot[];
      uptime_secs?: number;
      relay_connected?: boolean;
      direct_addrs?: string[];
    }
  | { id?: number; event: 'voice_web_rtc_signal'; session_id: string; signal?: DaemonVoiceSignalPayload }
  | { id?: number; event: 'voice_stats'; session_id: string; stats: DaemonVoiceStats }
  | { id?: number; event: 'voice_turn_evaluated'; result: DaemonVoiceEouResponse }
  | { id?: number; event: 'ok'; cmd: string; detail?: string | null }
  | { id?: number; event: 'error'; message: string };

const DAEMON_ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'RUST_LOG',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'SSL_CERT_FILE',
  ...(process.platform === 'win32' ? ['SystemRoot', 'SYSTEMROOT', 'TMP', 'TEMP'] : []),
] as const;

export function buildDaemonProcessEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const filtered: NodeJS.ProcessEnv = {};
  for (const key of DAEMON_ENV_ALLOWLIST) {
    const value = source[key];
    if (value !== undefined) {
      filtered[key] = value;
    }
  }
  return filtered;
}

export type SpawnP2pLinkDaemonOptions = {
  binaryPath: string;
  gatewayTarget: string;
  keyPath: string;
  relayUrls: string[];
  discoveryUrl?: string;
  disableRelays?: boolean;
  allowPeers?: string[];
  readyTimeoutMs?: number;
  commandTimeoutMs?: number;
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

  const child = spawnStdioProcess({ program: opts.binaryPath, args, env: buildDaemonProcessEnv() });

  if (!child.stdin || !child.stdout || !child.stderr) {
    child.kill('SIGKILL');
    throw new Error('xopc-link-daemon spawned without stdio pipes');
  }

  let closed = false;
  child.stdin.on('error', (err: NodeJS.ErrnoException) => {
    if (closed || err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED') {
      log.debug({ pid: child.pid, code: err.code, errorMessage: err.message }, 'xopc-link-daemon stdin pipe closed');
      return;
    }
    log.warn({ pid: child.pid, code: err.code, errorMessage: err.message }, `xopc-link-daemon stdin error: ${err.message}`);
  });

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

  const pendingReplies = new Map<number, PendingReply>();
  let nextCmdId = 1;
  let readyReceived = false;

  const failAllPending = (reason: string) => {
    for (const next of pendingReplies.values()) {
      clearTimeout(next.timer);
      next.reject(new Error(reason));
    }
    pendingReplies.clear();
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
      readyReceived = true;
      clearTimeout(readyTimeout);
      const resolve = readyResolve;
      readyResolve = null;
      readyReject = null;
      resolve(parsed);
      return;
    }

    if (typeof parsed.id === 'number') {
      const waiter = pendingReplies.get(parsed.id);
      if (waiter) {
        pendingReplies.delete(parsed.id);
        clearTimeout(waiter.timer);
        waiter.resolve(parsed);
      } else {
        log.debug({ pid: child.pid, id: parsed.id, event: parsed.event }, 'Ignoring unmatched/late xopc-link-daemon reply');
      }
      return;
    }

    // Legacy fallback when an older daemon omits the correlation id.
    const oldest = pendingReplies.entries().next();
    if (!oldest.done) {
      const [id, waiter] = oldest.value;
      pendingReplies.delete(id);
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
    if (readyReceived) {
      opts.onExit?.(code, signal);
    }
  });

  const ready = await readyPromise;

  const commandTimeoutMs = Math.max(50, opts.commandTimeoutMs ?? 5_000);

  const sendCommand = (cmd: DaemonAdminCommand, timeoutMs = commandTimeoutMs): Promise<DaemonEvent> => {
    if (closed || !child.stdin?.writable) {
      return Promise.reject(new Error('xopc-link-daemon is not running'));
    }
    const id = nextCmdId++;
    return new Promise<DaemonEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingReplies.delete(id);
        reject(new Error(`xopc-link-daemon command timed out: ${cmd.cmd}`));
      }, timeoutMs);
      timer.unref?.();
      pendingReplies.set(id, { resolve, reject, timer });
      try {
        child.stdin!.write(`${JSON.stringify({ id, ...cmd })}\n`, (err) => {
          if (!err) return;
          const waiter = pendingReplies.get(id);
          if (waiter) {
            pendingReplies.delete(id);
            clearTimeout(waiter.timer);
            waiter.reject(err);
          }
        });
      } catch (err) {
        pendingReplies.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  const stop = async (): Promise<void> => {
    if (closed) return;
    try {
      await sendCommand({ cmd: 'shutdown' }, Math.min(commandTimeoutMs, 500));
    } catch {
      /* fall through to signal termination */
    }
    try {
      child.stdin?.end();
    } catch {
      /* ignore */
    }
    if (closed) return;
    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => {
        if (!closed) child.kill('SIGKILL');
        resolve();
      }, 1_000);
      killTimer.unref?.();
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
