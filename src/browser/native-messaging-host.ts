import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';

import { browserPairingInvitationPayloadSchema, formatBrowserPairingInvitation } from '@xopcai/gateway-contract';

import { loadConfig } from '../config/loader.js';
import { browserEnrollmentPublicKeyThumbprint } from './enrollment.js';
import {
  resolveBrowserExtensionId,
} from './extension-identity.js';
import { closeXopcDatabase, openXopcDatabase } from '../storage/sqlite/connection.js';
import { createDevicePairingSetup } from '../storage/sqlite/device-pairing-repository.js';
import {
  getGatewayIdentityPublicKeyRaw,
  getOrCreateGatewayIdentity,
} from '../storage/sqlite/gateway-identity-repository.js';

export {
  BROWSER_EXTENSION_ID,
  BROWSER_NATIVE_HOST_NAME,
  DEV_BROWSER_NATIVE_HOST_NAME,
  resolveBrowserExtensionId,
  resolveBrowserNativeHostName,
} from './extension-identity.js';

export type BrowserNativeBootstrap = {
  type: 'bootstrap';
  extensionId: string;
  publicKeyJwk: unknown;
  publicKeyThumbprint: string;
  nonce: string;
};

export type BrowserNativeBootstrapResult = {
  ok: true;
  gatewayUrl: string;
  invitation: string;
  expiresAt: number;
};

function gatewayLoopbackUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

export function encodeNativeMessage(value: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(value), 'utf8');
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(payload.length, 0);
  return Buffer.concat([header, payload]);
}

export function decodeNativeMessage(buffer: Buffer): unknown {
  if (buffer.length < 4) throw new Error('Native message header is incomplete');
  const length = buffer.readUInt32LE(0);
  if (length === 0 || length > 1024 * 1024 || buffer.length !== length + 4) {
    throw new Error('Native message length is invalid');
  }
  return JSON.parse(buffer.subarray(4).toString('utf8')) as unknown;
}

export function createBrowserNativeBootstrap(
  configPath: string,
  request: Omit<BrowserNativeBootstrap, 'type'>,
): BrowserNativeBootstrapResult {
  const expectedExtensionId = resolveBrowserExtensionId();
  if (request.extensionId !== expectedExtensionId) {
    throw new Error('Browser extension identity is not trusted');
  }
  if (!/^[A-Za-z0-9_-]{24,160}$/.test(request.nonce)) throw new Error('Browser enrollment nonce is invalid');
  const publicKeyThumbprint = browserEnrollmentPublicKeyThumbprint(request.publicKeyJwk);
  if (request.publicKeyThumbprint !== publicKeyThumbprint) throw new Error('Browser enrollment key does not match');
  const config = loadConfig(configPath);
  const configuredPort = config.gateway.port;
  if (
    (process.env.XOPC_ENV === 'dev' || process.env.XOPC_ALLOW_GATEWAY_FALLBACK === '0')
    && (typeof configuredPort !== 'number' || configuredPort === 18790)
  ) {
    throw new Error('Dev Gateway port is not configured; run `pnpm run dev:init`.');
  }
  const gatewayUrl = gatewayLoopbackUrl(configuredPort ?? 18790);
  openXopcDatabase();
  try {
    const route = { id: 'local-browser', kind: 'local-browser' as const, url: gatewayUrl };
    const setup = createDevicePairingSetup([route], Date.now(), {
      targetKind: 'browser',
      ttlMs: 60_000,
      enrollment: {
        issuer: 'browser-native-host',
        extensionId: request.extensionId,
        publicKeyThumbprint,
        nonce: request.nonce,
      },
    });
    const identity = getOrCreateGatewayIdentity();
    const encoded = Buffer.from(JSON.stringify(browserPairingInvitationPayloadSchema.parse({
      version: 3,
      pairingToken: setup.token,
      gatewayId: identity.id,
      gatewayName: os.hostname(),
      gatewayPublicKey: getGatewayIdentityPublicKeyRaw(identity),
      routes: [route],
      targetKind: setup.targetKind,
      expiresAt: setup.expiresAt,
    }))).toString('base64url');
    return {
      ok: true,
      gatewayUrl,
      invitation: formatBrowserPairingInvitation(encoded),
      expiresAt: setup.expiresAt,
    };
  } finally {
    closeXopcDatabase();
  }
}

async function readOneNativeMessage(input: NodeJS.ReadableStream): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let buffered = Buffer.alloc(0);
    let expectedLength: number | undefined;
    const cleanup = () => {
      input.off('data', onData);
      input.off('end', onEnd);
      input.off('error', onError);
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onEnd = () => {
      cleanup();
      reject(new Error('Native messaging input ended before one complete request'));
    };
    const onData = (chunk: string | Buffer) => {
      buffered = Buffer.concat([buffered, Buffer.from(chunk)]);
      if (expectedLength === undefined && buffered.length >= 4) {
        expectedLength = buffered.readUInt32LE(0);
        if (expectedLength === 0 || expectedLength > 1024 * 1024) {
          cleanup();
          reject(new Error('Native message length is invalid'));
          return;
        }
      }
      if (expectedLength !== undefined && buffered.length >= expectedLength + 4) {
        cleanup();
        input.pause();
        resolve(buffered.subarray(0, expectedLength + 4));
      }
    };
    input.on('data', onData);
    input.once('end', onEnd);
    input.once('error', onError);
  });
}

interface CloudChromeBridgeHint {
  version: number;
  pid: number;
  port: number;
  bridgeSecret: string;
  startedAt: number;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function tryBootstrapCloudChromeBridge(
  configPath: string,
  request: Omit<BrowserNativeBootstrap, 'type'>,
): Promise<BrowserNativeBootstrapResult | null> {
  const hintPath = join(dirname(configPath), 'cloud-chrome-bridge.json');
  if (!existsSync(hintPath)) return null;
  let hint: CloudChromeBridgeHint;
  try {
    hint = JSON.parse(readFileSync(hintPath, 'utf8')) as CloudChromeBridgeHint;
  } catch {
    return null;
  }
  if (!hint || hint.version !== 1 || !isProcessAlive(hint.pid) || !hint.port || !hint.bridgeSecret) {
    return null;
  }
  try {
    const response = await fetch(`http://127.0.0.1:${hint.port}/internal/bootstrap`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hint.bridgeSecret}`,
      },
      body: JSON.stringify({
        extensionId: request.extensionId,
        publicKeyThumbprint: request.publicKeyThumbprint,
        nonce: request.nonce,
      }),
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as Partial<BrowserNativeBootstrapResult>;
    if (data.ok === true && typeof data.gatewayUrl === 'string' && typeof data.invitation === 'string' && typeof data.expiresAt === 'number') {
      return {
        ok: true,
        gatewayUrl: data.gatewayUrl,
        invitation: data.invitation,
        expiresAt: data.expiresAt,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function runBrowserNativeMessagingHost(configPath: string): Promise<void> {
  try {
    const request = decodeNativeMessage(await readOneNativeMessage(process.stdin));
    if (!request || typeof request !== 'object' || (request as { type?: unknown }).type !== 'bootstrap') {
      throw new Error('Unsupported native messaging request');
    }
    const bootstrap = request as BrowserNativeBootstrap;
    const expectedExtensionId = resolveBrowserExtensionId();
    if (bootstrap.extensionId !== expectedExtensionId) {
      throw new Error('Browser extension identity is not trusted');
    }
    const cloudBridge = await tryBootstrapCloudChromeBridge(configPath, bootstrap);
    const result = cloudBridge ?? createBrowserNativeBootstrap(configPath, {
      extensionId: bootstrap.extensionId,
      publicKeyJwk: bootstrap.publicKeyJwk,
      publicKeyThumbprint: bootstrap.publicKeyThumbprint,
      nonce: bootstrap.nonce,
    });
    process.stdout.write(encodeNativeMessage(result));
  } catch (error) {
    process.stdout.write(
      encodeNativeMessage({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}
