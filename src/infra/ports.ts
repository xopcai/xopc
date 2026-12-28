/**
 * Port Inspection & Management - Cross-platform port usage detection and cleanup
 *
 * Provides utilities to:
 * - Check if a port is in use and identify listening processes
 * - Classify whether a listener is the gateway and format diagnostics
 * - Synchronously list port listeners and force-free occupied ports
 */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';

import { createLogger } from '../utils/logger.js';

const log = createLogger('Ports');

// ─── Types ───

export type PortUsageStatus = 'free' | 'busy' | 'unknown';

export interface PortListener {
  pid?: number;
  ppid?: number;
  command?: string;
  commandLine?: string;
  address?: string;
}

export interface PortUsage {
  port: number;
  status: PortUsageStatus;
  listeners: PortListener[];
  hints: string[];
  errors?: string[];
}

export type PortListenerKind = 'gateway' | 'other' | 'unknown';

export type PortProcess = { pid: number; command?: string };

export type ForceFreePortResult = {
  killed: PortProcess[];
  waitedMs: number;
  escalatedToSigkill: boolean;
};

// ─── Output Parsing ───

/** Parse `lsof -F pcn` or `lsof -FpFc` output. */
export function parseLsofOutput(output: string): (PortProcess & { address?: string })[] {
  const listeners: (PortProcess & { address?: string })[] = [];
  let current: Partial<PortProcess & { address?: string }> = {};

  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;

    const type = line[0];
    const value = line.slice(1);

    switch (type) {
      case 'p': {
        if (current.pid) {
          listeners.push(current as PortProcess & { address?: string });
        }
        const pid = parseInt(value, 10);
        current = Number.isFinite(pid) && pid > 0 ? { pid } : {};
        break;
      }
      case 'c':
        current.command = value;
        break;
      case 'n':
        current.address = value;
        break;
    }
  }

  if (current.pid) {
    listeners.push(current as PortProcess & { address?: string });
  }

  return listeners;
}

function parseSsListeners(output: string, port: number): PortListener[] {
  const listeners: PortListener[] = [];
  const portSuffix = `:${port}`;

  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.includes('LISTEN')) continue;

    const addrPart = trimmed.split(/\s+/).find((token) => token.endsWith(portSuffix));
    if (!addrPart) continue;

    const pidMatches = [...trimmed.matchAll(/pid=(\d+)/g)];
    const cmdMatch = trimmed.match(/users:\(\("([^"]+)"/);

    if (pidMatches.length === 0) {
      listeners.push({
        ...(cmdMatch ? { command: cmdMatch[1] } : {}),
        address: addrPart,
      });
      continue;
    }

    for (const match of pidMatches) {
      const pid = parseInt(match[1], 10);
      if (!Number.isFinite(pid) || pid <= 0) continue;
      if (listeners.some((entry) => entry.pid === pid)) continue;
      listeners.push({
        pid,
        ...(cmdMatch ? { command: cmdMatch[1] } : {}),
        address: addrPart,
      });
    }
  }

  return listeners;
}

function parseNetstatListeners(output: string, port: number): (PortProcess & { address?: string })[] {
  const portSuffix = `:${port}`;
  const results: (PortProcess & { address?: string })[] = [];

  for (const line of output.split(/\r?\n/)) {
    if (!line.includes('LISTENING')) continue;
    const parts = line.trim().split(/\s+/);
    // Format: TCP  <local addr>  <foreign addr>  LISTENING  <pid>
    if (parts.length < 5) continue;
    const localAddr = parts[1];
    if (!localAddr.endsWith(portSuffix)) continue;
    const pid = parseInt(parts[parts.length - 1], 10);
    if (Number.isFinite(pid) && pid > 0 && !results.some((p) => p.pid === pid)) {
      results.push({ pid, address: localAddr });
    }
  }

  return results;
}

/**
 * Parse `netstat -ano` output (Windows) to find PIDs listening on a given port.
 * Example line:
 *   TCP    0.0.0.0:18790          0.0.0.0:0              LISTENING       1234
 */
export function parseNetstatOutput(output: string, port: number): PortProcess[] {
  return parseNetstatListeners(output, port).map(({ pid }) => ({ pid }));
}

function toPortProcesses(listeners: PortListener[]): PortProcess[] {
  const results: PortProcess[] = [];
  for (const entry of listeners) {
    if (!entry.pid || results.some((p) => p.pid === entry.pid)) continue;
    results.push(entry.command ? { pid: entry.pid, command: entry.command } : { pid: entry.pid });
  }
  return results;
}

// ─── Core Inspection API ───

/** Inspect port usage: check if busy and identify listeners */
export async function inspectPortUsage(port: number): Promise<PortUsage> {
  const errors: string[] = [];

  let listeners: PortListener[] = [];
  try {
    listeners = await detectListeners(port);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  let status: PortUsageStatus;
  if (listeners.length > 0) {
    status = 'busy';
  } else {
    status = await probePortAvailability(port);
  }

  if (status !== 'busy') {
    listeners = [];
  }

  const hints = buildPortHints(listeners, port);
  if (status === 'busy' && listeners.length === 0) {
    hints.push('Port is in use but process details unavailable (try running with elevated permissions).');
  }

  return {
    port,
    status,
    listeners,
    hints,
    errors: errors.length > 0 ? errors : undefined,
  };
}

/** Classify whether a port listener belongs to the gateway */
export function classifyPortListener(listener: PortListener, runtimePid?: number): PortListenerKind {
  if (runtimePid && listener.pid === runtimePid) {
    return 'gateway';
  }

  const cmd = (listener.command || listener.commandLine || '').toLowerCase();
  if (cmd.includes('xopc') || cmd.includes('gateway')) {
    return 'gateway';
  }

  if (listener.pid) {
    return 'other';
  }

  return 'unknown';
}

/** Format port diagnostics for display */
export function formatPortDiagnostics(usage: PortUsage): string[] {
  const lines: string[] = [];

  lines.push(`Port ${usage.port}: ${usage.status}`);

  for (const listener of usage.listeners) {
    const parts: string[] = [];
    if (listener.pid) parts.push(`pid=${listener.pid}`);
    if (listener.command) parts.push(`cmd=${listener.command}`);
    if (listener.address) parts.push(`addr=${listener.address}`);
    lines.push(`  Listener: ${parts.join(' ')}`);
  }

  for (const hint of usage.hints) {
    lines.push(`  💡 ${hint}`);
  }

  return lines;
}

// ─── Synchronous Listener Listing & Force Free ───

function listPortListenersViaSs(port: number): PortProcess[] {
  let out: string;
  try {
    out = execFileSync('ss', ['-tlnp', `sport = :${port}`], { encoding: 'utf-8' });
  } catch (err: unknown) {
    const execErr = err as { status?: number; code?: string };
    if (execErr.status === 1) {
      return [];
    }
    throw err instanceof Error ? err : new Error(String(err));
  }
  return toPortProcesses(parseSsListeners(out, port)).map(({ pid }) => ({ pid }));
}

/**
 * Read /proc/net/tcp (and /proc/net/tcp6) to find PIDs listening on a given port.
 * Falls back to an empty list if /proc is unavailable (non-Linux).
 */
function listPortListenersViaProc(port: number): PortProcess[] {
  const hexPort = port.toString(16).toUpperCase().padStart(4, '0');
  const results: PortProcess[] = [];
  const inodeSet = new Set<string>();

  for (const procFile of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let content: string;
    try {
      content = fs.readFileSync(procFile, 'utf-8');
    } catch {
      continue;
    }

    for (const line of content.split('\n').slice(1)) {
      const parts = line.trim().split(/\s+/);
      // state 0A = TCP_LISTEN
      if (parts.length < 10 || parts[3] !== '0A') continue;
      const localAddress = parts[1];
      const portHex = localAddress.split(':')[1];
      if (portHex?.toUpperCase() !== hexPort) continue;
      inodeSet.add(parts[9]);
    }
  }

  if (inodeSet.size === 0) return results;

  let pidDirs: string[];
  try {
    pidDirs = fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name));
  } catch {
    return results;
  }

  for (const pidStr of pidDirs) {
    const fdDir = `/proc/${pidStr}/fd`;
    let fds: string[];
    try {
      fds = fs.readdirSync(fdDir);
    } catch {
      continue;
    }

    for (const fd of fds) {
      let target: string;
      try {
        target = fs.readlinkSync(`${fdDir}/${fd}`);
      } catch {
        continue;
      }

      const inodeMatch = /^socket:\[(\d+)\]$/.exec(target);
      if (!inodeMatch || !inodeSet.has(inodeMatch[1])) continue;

      const pid = parseInt(pidStr, 10);
      if (!results.some((p) => p.pid === pid)) {
        let command: string | undefined;
        try {
          command = fs.readFileSync(`/proc/${pidStr}/comm`, 'utf-8').trim();
        } catch {
          // comm not readable — leave undefined
        }
        results.push(command ? { pid, command } : { pid });
      }
      break;
    }
  }

  return results;
}

function listPortListenersViaNetstat(port: number): PortProcess[] {
  let out: string;
  try {
    out = execFileSync('netstat', ['-ano', '-p', 'TCP'], {
      encoding: 'utf-8',
      windowsHide: true,
      timeout: 5000,
    });
  } catch {
    return [];
  }

  return parseNetstatOutput(out, port);
}

/** List processes listening on a TCP port synchronously. */
export function listPortListeners(port: number): PortProcess[] {
  if (process.platform === 'win32') {
    return listPortListenersViaNetstat(port);
  }

  try {
    const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-FpFc'], {
      encoding: 'utf-8',
    });
    return toPortProcesses(parseLsofOutput(out));
  } catch (err: unknown) {
    const execErr = err as { status?: number; code?: string };

    if (execErr.code !== 'ENOENT') {
      if (execErr.status === 1) return [];
      throw err instanceof Error ? err : new Error(String(err));
    }
    log.debug({ port }, 'lsof not found; trying ss fallback');
  }

  try {
    return listPortListenersViaSs(port);
  } catch (err: unknown) {
    const execErr = err as { code?: string };
    if (execErr.code !== 'ENOENT') {
      throw err instanceof Error ? err : new Error(String(err));
    }
    log.debug({ port }, 'ss not found; trying /proc/net/tcp fallback');
  }

  return listPortListenersViaProc(port);
}

/** Terminate listeners on a port (SIGTERM then SIGKILL) and wait until the port is free. */
export async function forceFreePortAndWait(
  port: number,
  opts: {
    timeoutMs?: number;
    intervalMs?: number;
    sigtermTimeoutMs?: number;
  } = {},
): Promise<ForceFreePortResult> {
  const timeoutMs = Math.max(opts.timeoutMs ?? 2000, 0);
  const intervalMs = Math.max(opts.intervalMs ?? 100, 1);
  const sigtermTimeoutMs = Math.min(Math.max(opts.sigtermTimeoutMs ?? 700, 0), timeoutMs);

  const listeners = listPortListeners(port);
  const killed: PortProcess[] = [...listeners];
  if (listeners.length === 0) {
    return { killed, waitedMs: 0, escalatedToSigkill: false };
  }

  for (const proc of listeners) {
    try {
      process.kill(proc.pid, 'SIGTERM');
      log.info({ pid: proc.pid }, 'Sent SIGTERM');
    } catch (err) {
      log.warn({ pid: proc.pid, err }, 'Failed to send SIGTERM');
    }
  }

  let waitedMs = 0;
  const checkInterval = () => new Promise<void>((r) => setTimeout(r, intervalMs));

  const sigtermTries = Math.ceil(sigtermTimeoutMs / intervalMs);
  for (let i = 0; i < sigtermTries; i++) {
    await checkInterval();
    waitedMs += intervalMs;

    const remaining = listPortListeners(port);
    if (remaining.length === 0) {
      return { killed, waitedMs, escalatedToSigkill: false };
    }
  }

  const remaining = listPortListeners(port);
  for (const proc of remaining) {
    try {
      process.kill(proc.pid, 'SIGKILL');
      log.info({ pid: proc.pid }, 'Sent SIGKILL');
    } catch (err) {
      log.warn({ pid: proc.pid, err }, 'Failed to send SIGKILL');
    }
  }

  const remainingBudget = Math.max(timeoutMs - waitedMs, 0);
  const sigkillTries = Math.ceil(remainingBudget / intervalMs);

  for (let i = 0; i < sigkillTries; i++) {
    await checkInterval();
    waitedMs += intervalMs;

    const stillRemaining = listPortListeners(port);
    if (stillRemaining.length === 0) {
      return { killed, waitedMs, escalatedToSigkill: true };
    }
  }

  throw new Error(`Port ${port} still has listeners after force free`);
}

// ─── Async Platform Detection ───

async function detectListeners(port: number): Promise<PortListener[]> {
  if (process.platform === 'win32') {
    const result = await runCommand(['netstat', '-ano', '-p', 'tcp']);
    if (result.exitCode !== 0) return [];
    return parseNetstatListeners(result.stdout, port);
  }

  const lsofResult = await runCommand(['lsof', '-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-F', 'pcn']);
  if (lsofResult.exitCode === 0 && lsofResult.stdout.trim()) {
    return parseLsofOutput(lsofResult.stdout);
  }

  const ssResult = await runCommand(['ss', '-tlnp', `sport = :${port}`]);
  if (ssResult.exitCode === 0 && ssResult.stdout.trim()) {
    return parseSsListeners(ssResult.stdout, port);
  }

  return [];
}

// ─── Port Probing ───

/** Check whether a TCP port can be bound on the given host. */
export async function checkPortAvailable(port: number, host = '0.0.0.0'): Promise<boolean> {
  return (await tryListenOnPort(port, host)) !== 'busy';
}

async function probePortAvailability(port: number): Promise<PortUsageStatus> {
  for (const host of ['127.0.0.1', '0.0.0.0']) {
    const result = await tryListenOnPort(port, host);
    if (result === 'busy') return 'busy';
  }
  return 'free';
}

function tryListenOnPort(port: number, host: string): Promise<PortUsageStatus> {
  return new Promise((resolve) => {
    const server = createServer();

    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        resolve('busy');
      } else {
        resolve('unknown');
      }
    });

    server.listen(port, host, () => {
      server.close(() => resolve('free'));
    });
  });
}

// ─── Hints ───

function buildPortHints(listeners: PortListener[], port: number): string[] {
  const hints: string[] = [];

  for (const listener of listeners) {
    const cmd = (listener.command || listener.commandLine || '').toLowerCase();
    if (cmd.includes('xopc') || cmd.includes('gateway')) {
      hints.push(`xopc gateway is already running (pid ${listener.pid}).`);
    }
  }

  if (hints.length === 0 && listeners.length > 0) {
    const pids = listeners.map((l) => l.pid).filter(Boolean);
    if (pids.length > 0) {
      hints.push(`Port ${port} is used by pid ${pids.join(', ')}.`);
    }
  }

  return hints;
}

// ─── Command Runner ───

interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  error?: string;
}

function runCommand(args: string[]): Promise<CommandResult> {
  return new Promise((resolve) => {
    try {
      const [cmd, ...cmdArgs] = args;
      const child = spawn(cmd, cmdArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 5000,
      });

      let stdout = '';
      let stderr = '';

      child.stdout?.on('data', (data) => { stdout += data.toString(); });
      child.stderr?.on('data', (data) => { stderr += data.toString(); });

      child.on('close', (code) => {
        resolve({ stdout, stderr, exitCode: code });
      });

      child.on('error', (err) => {
        resolve({ stdout: '', stderr: '', exitCode: null, error: err.message });
      });
    } catch (err) {
      resolve({ stdout: '', stderr: '', exitCode: null, error: String(err) });
    }
  });
}
