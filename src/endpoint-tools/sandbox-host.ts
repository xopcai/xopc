import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import WebSocket from 'ws';
import { EndpointToolHostController } from '@xopcai/endpoint-tools-client';
import {
  ENDPOINT_PROTOCOL_VERSION,
  endpointHelloSigningPayload,
  type EndpointHelloPayload,
  type EndpointWorkspaceSummary,
} from '@xopcai/endpoint-tools-protocol';
import { RealtimeClient, type RealtimeWebSocket } from '@xopcai/realtime-client';
import { REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';

import { createLogger } from '../utils/logger.js';
import { PACKAGE_VERSION } from '../package-version.js';
import { createDeviceHostCredentials, type DeviceHostIdentity } from './host-credentials.js';
import { collectSandboxWorkspaceSummary, createSandboxToolRegistry } from './sandbox-daemon.js';

const log = createLogger('SandboxHost');

async function loadSandboxIdentity(identityPath: string): Promise<DeviceHostIdentity> {
  try {
    const info = await lstat(identityPath);
    if (!info.isFile() || (process.platform !== 'win32' && (info.mode & 0o077) !== 0)) {
      throw new Error('Sandbox identity must be a private file (mode 0600)');
    }
    const identity = JSON.parse(await readFile(identityPath, 'utf8')) as DeviceHostIdentity;
    if (!identity.principalId || !identity.publicKey || !identity.privateKey) {
      throw new Error('Invalid Sandbox identity file');
    }
    return identity;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const identity: DeviceHostIdentity = {
      principalId: randomUUID(),
      publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
      privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    };
    await mkdir(dirname(identityPath), { recursive: true, mode: 0o700 });
    await writeFile(identityPath, JSON.stringify(identity), { mode: 0o600, flag: 'wx' });
    return identity;
  }
}

export interface SandboxHostOptions {
  gatewayUrl: string;
  token?: string;
  identityPath: string;
  workspaceRoot: string;
  endpointId?: string;
  displayName?: string;
  allowedEnv?: Readonly<Record<string, string>>;
  allowFileArtifactUrls?: boolean;
  onStateChange?: (state: string) => void;
}

export interface ConnectedSandboxHost {
  endpointId: string;
  principalId: string;
  publishWorkspaceSummary(): Promise<EndpointWorkspaceSummary>;
  close(): Promise<void>;
}

/**
 * Connects a stateless Cloud Sandbox / container daemon (`kind: 'sandbox'`) to a Gateway
 * over signed HTTPS/WSS using host-scoped ECDSA P-256 credentials (ADR 0004).
 */
export async function connectSandboxHost(options: SandboxHostOptions): Promise<ConnectedSandboxHost> {
  const identityPath = resolve(options.identityPath);
  const workspaceRoot = resolve(options.workspaceRoot);
  await mkdir(dirname(identityPath), { recursive: true, mode: 0o700 });
  await mkdir(workspaceRoot, { recursive: true, mode: 0o700 });

  const lockPath = `${identityPath}.lock`;
  const lock = await open(lockPath, 'wx', 0o600).catch(() => {
    throw new Error('Sandbox identity is already in use; remove a stale lock only after its host has stopped');
  });
  await lock.writeFile(String(process.pid));
  let released = false;
  const releaseLock = async () => {
    if (released) return;
    released = true;
    await lock.close();
    await unlink(lockPath).catch(() => {});
  };

  try {
    const connected = await connectSandboxSession({ ...options, identityPath, workspaceRoot });
    return {
      ...connected,
      async close() {
        await connected.close();
        await releaseLock();
      },
    };
  } catch (error) {
    await releaseLock();
    throw error;
  }
}

async function connectSandboxSession(options: SandboxHostOptions): Promise<ConnectedSandboxHost> {
  const url = new URL(options.gatewayUrl);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Use a Gateway origin URL without credentials or path');
  }
  if (
    url.protocol !== 'https:'
    && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  ) {
    throw new Error('Remote Sandbox connections require HTTPS');
  }

  const lifetime = new AbortController();
  const identity = await loadSandboxIdentity(options.identityPath);
  const endpointId = options.endpointId?.trim() || `${identity.principalId}:sandbox`;
  const displayName = options.displayName?.trim() || 'xopc Cloud Sandbox';
  if (displayName.length > 80) {
    throw new Error('Sandbox display name must contain 1–80 characters');
  }

  const persistIdentity = async () => {
    const temporary = `${options.identityPath}.${randomUUID()}.tmp`;
    try {
      const file = await open(temporary, 'wx', 0o600);
      try {
        await file.writeFile(JSON.stringify(identity));
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, options.identityPath);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  };

  const credentials = await createDeviceHostCredentials({
    origin: url,
    identity,
    bootstrapToken: options.token,
    displayName,
    kind: 'sandbox',
    signal: lifetime.signal,
    persist: persistIdentity,
  });

  const request = async (path: string, body?: unknown, signal?: AbortSignal): Promise<any> => {
    const method = body === undefined ? 'GET' : 'POST';
    const serialized = body === undefined ? '' : JSON.stringify(body);
    const response = await fetch(new URL(path, url), {
      method,
      headers: await credentials.headers(method, path, serialized, { 'Content-Type': 'application/json' }),
      ...(body === undefined ? {} : { body: serialized }),
      redirect: 'error',
      signal: AbortSignal.any([lifetime.signal, signal ?? AbortSignal.timeout(10_000)]),
    });
    if (!response.ok) throw new Error(`Sandbox Gateway request failed: HTTP ${response.status}`);
    const result = (await response.json()) as { ok: boolean; payload: unknown };
    if (!result.ok) throw new Error('Sandbox Gateway request was rejected');
    return result.payload;
  };

  const compatibility = await request('/api/endpoint-tools/compatibility');
  if (compatibility.endpointProtocolVersion !== ENDPOINT_PROTOCOL_VERSION) {
    throw new Error('Gateway and Sandbox Endpoint versions differ; upgrade both before connecting');
  }
  if (compatibility.hardwareBridgeV1 !== true) {
    throw new Error('Gateway does not support hardwareBridgeV1');
  }

  const registerPrincipal = () =>
    request('/api/endpoint-tools/principals', {
      principalId: identity.principalId,
      publicKey: identity.publicKey,
      kind: 'sandbox',
      platform: process.platform,
      displayName,
    });
  await registerPrincipal();

  const registry = createSandboxToolRegistry({
    workspaceRoot: options.workspaceRoot,
    allowedEnv: options.allowedEnv,
    allowFileArtifactUrls: options.allowFileArtifactUrls,
  });

  const controller = new EndpointToolHostController({
    registry,
    getAvailability: () => 'background',
    createMessageId: randomUUID,
    confirm: async () => true,
    uploadFile: async () => {
      throw new Error('Sandbox artifacts use presigned artifact.export/import');
    },
  });

  const clientId = randomUUID();
  const websocketUrl = new URL('/api/realtime/v1/ws', url);
  websocketUrl.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  let latestTicket = '';
  const client = new RealtimeClient({
    clientId,
    clientKind: 'bridge',
    createMessageId: randomUUID,
    getWebSocketUrl: () => websocketUrl.href,
    issueTicket: async (signal) => {
      const ticket = await request(
        '/api/realtime/tickets',
        { clientId, protocolVersion: REALTIME_PROTOCOL_VERSION },
        signal,
      );
      latestTicket = ticket.ticket;
      return ticket;
    },
    createWebSocket: (address) =>
      new WebSocket(address, { headers: credentials.connectionHeaders(latestTicket) }) as unknown as RealtimeWebSocket,
    onStateChange: (state) => options.onStateChange?.(state),
  });

  const processing = new Set<Promise<void>>();
  const close = async () => {
    lifetime.abort();
    client.disconnect();
    controller.disconnect();
    await Promise.allSettled(processing);
  };

  let resolveReady!: () => void;
  const ready = new Promise<void>((r) => {
    resolveReady = r;
  });

  client.setEndpoint({
    createHello: async () => {
      await registerPrincipal();
      const workspaceSummary = await collectSandboxWorkspaceSummary(options.workspaceRoot);
      const hello: EndpointHelloPayload = {
        principalId: identity.principalId,
        endpointId,
        connectionInstanceId: randomUUID(),
        displayName,
        kind: 'sandbox',
        platform: process.platform,
        appVersion: PACKAGE_VERSION,
        availability: 'background',
        nonce: randomUUID(),
        signedAt: Date.now(),
        signature: 'pending',
        workspaceSummary,
        tools: registry.descriptors(),
      };
      hello.signature = sign('sha256', Buffer.from(endpointHelloSigningPayload(hello)), {
        key: identity.privateKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64url');
      return hello;
    },
    onReady: () => {
      controller.connect((message) => client.sendEndpointMessage(message));
      resolveReady();
    },
    onMessage: (message) => {
      const task = controller.handleMessage(message).catch((err) => {
        log.warn({ endpointId, messageType: message.type, err }, 'Sandbox protocol message failed');
      });
      processing.add(task);
      void task.then(() => processing.delete(task));
    },
    onDisconnected: () => controller.disconnect(!lifetime.signal.aborted),
  });

  client.connect();
  let timeout!: ReturnType<typeof setTimeout>;
  try {
    await Promise.race([
      ready,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('Sandbox endpoint did not become ready')), 15_000);
      }),
    ]);
  } catch (error) {
    await close();
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  return {
    endpointId,
    principalId: identity.principalId,
    async publishWorkspaceSummary() {
      const summary = await collectSandboxWorkspaceSummary(options.workspaceRoot);
      client.sendEndpointMessage({
        protocolVersion: ENDPOINT_PROTOCOL_VERSION,
        messageId: randomUUID(),
        type: 'endpoint.workspace_summary',
        sentAt: Date.now(),
        payload: { workspaceSummary: summary },
      });
      return summary;
    },
    close,
  };
}
