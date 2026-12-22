import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_DEV_GATEWAY_PORT,
  PRODUCTION_GATEWAY_PORT,
  assertNotProductionPath,
  buildDevEnvironment,
  resolveDevGatewayTarget,
  verifyLiveDevGatewayIdentity,
} from '../dev-env.mjs';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('scripts/dev-env.mjs', () => {
  it('derives isolated dev paths and strips cross-env and production secrets', () => {
    const fakeHome = makeTempDir('xopc-dev-home-');
    const devDir = path.join(fakeHome, '.xopc-dev');
    fs.mkdirSync(devDir, { recursive: true });
    fs.writeFileSync(path.join(devDir, '.env.dev'), 'DEV_CUSTOM_KEY=from-dev-file\nXOPC_GATEWAY_TOKEN=ignored\n');

    const { env, paths } = buildDevEnvironment({
      HOME: fakeHome,
      PATH: process.env.PATH ?? '',
      XOPC_STATE_DIR: path.join(fakeHome, '.xopc'),
      XOPC_CONFIG_PATH: path.join(fakeHome, '.xopc', 'xopc.json'),
      XOPC_GATEWAY_URL: 'http://127.0.0.1:18790',
      XOPC_GATEWAY_TOKEN: 'prod-secret-token',
      TELEGRAM_BOT_TOKEN: 'prod-telegram-token',
      APNS_KEY_ID: 'prod-apns-key',
      NPM_TOKEN: 'prod-npm-token',
    });

    expect(paths.stateDir).toBe(devDir);
    expect(env.XOPC_ENV).toBe('dev');
    expect(env.XOPC_STATE_DIR).toBe(devDir);
    expect(env.XOPC_CONFIG_PATH).toBe(path.join(devDir, 'xopc.json'));
    expect(env.XOPC_CONFIG).toBe(path.join(devDir, 'xopc.json'));
    expect(env.XOPC_WORKSPACE).toBe(path.join(devDir, 'workspace'));
    expect(env.XOPC_LOG_DIR).toBe(path.join(devDir, 'logs'));
    expect(env.XOPC_CREDENTIALS_DIR).toBe(path.join(devDir, 'credentials'));
    expect(env.PI_CODING_AGENT_DIR).toBe(path.join(devDir, 'pi'));
    expect(env.XOPC_ELECTRON_USER_DATA_DIR).toBe(path.join(devDir, 'electron'));

    expect(env.XOPC_GATEWAY_URL).toBeUndefined();
    expect(env.XOPC_GATEWAY_TOKEN).toBeUndefined();
    expect(env.TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect(env.APNS_KEY_ID).toBeUndefined();
    expect(env.NPM_TOKEN).toBeUndefined();

    expect(env.DEV_CUSTOM_KEY).toBe('from-dev-file');
    expect(env.XOPC_DISABLE_DOTENV).toBe('1');
    expect(env.XOPC_ALLOW_GATEWAY_FALLBACK).toBe('0');
    expect(env.XOPC_SKIP_CHANNELS).toBe('1');
    expect(env.XOPC_DISABLE_AUTOMATIONS).toBe('1');
    expect(env.XOPC_DISABLE_EXTERNAL_PUSH).toBe('1');
    expect(env.XOPC_DISABLE_AUTO_TUNNEL).toBe('1');
    expect(env.XOPC_SKIP_BROWSER_NATIVE_HOST_INSTALL).toBe('1');
    expect(env.XOPC_ELECTRON_SKIP_PROTOCOL_REGISTRATION).toBe('1');
    expect(env.XOPC_ELECTRON_DISABLE_GLOBAL_HOTKEYS).toBe('1');
    expect(env.XOPC_ELECTRON_DISABLE_SLEEP_HELPER).toBe('1');
  });

  it('rejects direct and symlinked paths targeting ~/.xopc', () => {
    const fakeHome = makeTempDir('xopc-symlink-home-');
    const prodDir = path.join(fakeHome, '.xopc');
    fs.mkdirSync(prodDir, { recursive: true });
    const symlinkDev = path.join(fakeHome, '.xopc-dev');
    fs.symlinkSync(prodDir, symlinkDev);

    expect(() => assertNotProductionPath(prodDir, 'stateDir', { HOME: fakeHome })).toThrow(/production state directory/i);
    expect(() => assertNotProductionPath(path.join(prodDir, 'xopc.json'), 'configPath', { HOME: fakeHome })).toThrow(/production state directory/i);
    expect(() => assertNotProductionPath(symlinkDev, 'stateDir', { HOME: fakeHome })).toThrow(/production state directory/i);
    expect(() => buildDevEnvironment({ HOME: fakeHome, XOPC_DEV_STATE_DIR: symlinkDev })).toThrow(/production state directory/i);
  });

  it('validates dev config port and refuses missing config or reserved production port 18790', () => {
    const fakeHome = makeTempDir('xopc-port-home-');
    const devDir = path.join(fakeHome, '.xopc-dev');
    fs.mkdirSync(devDir, { recursive: true });

    expect(() => resolveDevGatewayTarget({ env: { HOME: fakeHome } })).toThrow(/dev:init/);

    const configPath = path.join(devDir, 'xopc.json');
    fs.writeFileSync(configPath, JSON.stringify({ gateway: { port: PRODUCTION_GATEWAY_PORT } }));
    expect(() => resolveDevGatewayTarget({ env: { HOME: fakeHome } })).toThrow(/18790/);

    fs.writeFileSync(
      configPath,
      JSON.stringify({
        gateway: {
          port: DEFAULT_DEV_GATEWAY_PORT,
          auth: { mode: 'token', token: 'dev-tok-123' },
        },
      }),
    );
    const target = resolveDevGatewayTarget({ env: { HOME: fakeHome } });
    expect(target.port).toBe(DEFAULT_DEV_GATEWAY_PORT);
    expect(target.origin).toBe(`http://127.0.0.1:${DEFAULT_DEV_GATEWAY_PORT}`);
    expect(target.token).toBe('dev-tok-123');
  });

  it('verifies live Gateway challenge signature and rejects mismatched Gateway identity', async () => {
    const keypair = crypto.generateKeyPairSync('ed25519');
    const expectedPubPem = keypair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const otherKeypair = crypto.generateKeyPairSync('ed25519');

    const expectedGatewayId = '11111111-1111-4111-8111-111111111111';
    const wrongGatewayId = '22222222-2222-4222-8222-222222222222';

    const makeMockFetch = (gatewayId: string, signKey: crypto.KeyObject) =>
      async (url: string | URL, init?: RequestInit) => {
        const href = String(url);
        if (href.endsWith('/api/gateway-identity/challenge')) {
          const reqBody = JSON.parse(String(init?.body ?? '{}')) as { nonce: string };
          const signedPayload = Buffer.from(JSON.stringify({
            purpose: 'gateway-route-v1',
            gatewayId,
            nonce: reqBody.nonce,
            serverTime: Date.now(),
            requestProofVersion: 1,
            expiresAt: Date.now() + 30_000,
          })).toString('base64url');
          const signature = crypto.sign(null, Buffer.from(signedPayload), signKey).toString('base64url');
          return new Response(JSON.stringify({ signedPayload, signature }), { status: 200 });
        }
        if (href.endsWith('/api/endpoint-tools/compatibility')) {
          return new Response(JSON.stringify({ ok: true, payload: { gatewayId } }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      };

    const okResult = await verifyLiveDevGatewayIdentity({
      origin: 'http://127.0.0.1:18791',
      token: 'dev-token',
      expectedGatewayId,
      expectedPublicKeyPem: expectedPubPem,
      fetchImpl: makeMockFetch(expectedGatewayId, keypair.privateKey) as typeof fetch,
    });
    expect(okResult).toEqual({ ok: true, gatewayId: expectedGatewayId });

    const mismatchIdResult = await verifyLiveDevGatewayIdentity({
      origin: 'http://127.0.0.1:18791',
      token: 'dev-token',
      expectedGatewayId,
      expectedPublicKeyPem: expectedPubPem,
      fetchImpl: makeMockFetch(wrongGatewayId, keypair.privateKey) as typeof fetch,
    });
    expect(mismatchIdResult.ok).toBe(false);
    expect(mismatchIdResult.reason).toBe('identity_mismatch');

    const mismatchSigResult = await verifyLiveDevGatewayIdentity({
      origin: 'http://127.0.0.1:18791',
      token: 'dev-token',
      expectedGatewayId,
      expectedPublicKeyPem: expectedPubPem,
      fetchImpl: makeMockFetch(expectedGatewayId, otherKeypair.privateKey) as typeof fetch,
    });
    expect(mismatchSigResult.ok).toBe(false);
    expect(mismatchSigResult.reason).toBe('signature_mismatch');
  });
});
