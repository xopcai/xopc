import { createPublicKey, randomUUID, verify } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

import {
  BROWSER_CONTROL_ENDPOINT_DESCRIPTOR,
  DESKTOP_CHROME_CONTROL_TOOL_NAME,
} from '@xopcai/browser-control-contract';
import { ENDPOINT_PROTOCOL_VERSION } from '@xopcai/endpoint-tools-protocol';
import { readBrowserPairingInvitation } from '@xopcai/gateway-contract';
import { parseServerRealtimeMessage, REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';

import { ChromeBridgeRelay } from '../chrome-bridge-relay.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function verifyEd25519Raw(rawPublicKeyBase64Url: string, signedPayload: string, signatureBase64Url: string): boolean {
  // Wrap 32-byte raw Ed25519 public key in SPKI DER header (RFC 8410)
  const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex');
  const rawPub = Buffer.from(rawPublicKeyBase64Url, 'base64url');
  const key = createPublicKey({ key: Buffer.concat([spkiPrefix, rawPub]), format: 'der', type: 'spki' });
  return verify(null, Buffer.from(signedPayload, 'utf8'), key, Buffer.from(signatureBase64Url, 'base64url'));
}

describe('ChromeBridgeRelay (Phase 3 Electron Cloud Chrome Bridge)', () => {
  it('verifies Ed25519 signed pairing/refresh and relays real RealtimeProtocol v2 tool.invoke/tool.result', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xopc-chrome-bridge-'));
    tempDirs.push(dir);
    const hintPath = join(dir, 'cloud-chrome-bridge.json');

    let blocked: string | null = null;
    let lastStatus = { connected: false, tabsCount: 0 };
    const relay = new ChromeBridgeRelay({
      hintFilePath: hintPath,
      isBlocked: () => blocked,
      onStatusChange: (status) => {
        lastStatus = status;
      },
    });
    await relay.start();

    const hint = JSON.parse(await readFile(hintPath, 'utf8')) as {
      port: number;
      bridgeSecret: string;
      pid: number;
    };
    expect(hint.port).toBeGreaterThan(0);
    expect(hint.pid).toBe(process.pid);

    // 1. Native host bootstrap
    const bootRes = await fetch(`http://127.0.0.1:${hint.port}/internal/bootstrap`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hint.bridgeSecret}`,
      },
      body: JSON.stringify({ extensionId: 'test-ext-id' }),
    });
    expect(bootRes.status).toBe(200);
    const bootJson = (await bootRes.json()) as { ok: boolean; gatewayUrl: string; invitation: string };
    expect(bootJson.ok).toBe(true);

    const encoded = readBrowserPairingInvitation(bootJson.invitation);
    expect(encoded).toBeTruthy();
    const invitePayload = JSON.parse(Buffer.from(encoded!, 'base64url').toString('utf8')) as {
      pairingToken: string;
      gatewayId: string;
      gatewayPublicKey: string;
    };

    // 2. Step 1 pairing request -> Ed25519 signed response
    const reqId = randomUUID();
    const pairStep1 = await fetch(`${bootJson.gatewayUrl}/api/device-pairing/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gatewayId: invitePayload.gatewayId,
        requestId: reqId,
        pairingToken: invitePayload.pairingToken,
        nonce: 'nonce-1',
      }),
    });
    expect(pairStep1.status).toBe(200);
    const signed1 = (await pairStep1.json()) as { signedPayload: string; signature: string };
    expect(verifyEd25519Raw(invitePayload.gatewayPublicKey, signed1.signedPayload, signed1.signature)).toBe(true);
    const decoded1 = JSON.parse(Buffer.from(signed1.signedPayload, 'base64url').toString('utf8')) as {
      request: { status: string; deviceId: string };
    };
    expect(decoded1.request.status).toBe('approved');

    // 3. Step 2 pairing complete -> registers initial refresh token
    const initialRefreshToken = `xopc_rt_${randomUUID()}_initialsecret`;
    const pairStep2 = await fetch(`${bootJson.gatewayUrl}/api/device-pairing/requests/${reqId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gatewayId: invitePayload.gatewayId,
        requestId: reqId,
        nonce: 'nonce-2',
        initialRefreshToken,
      }),
    });
    expect(pairStep2.status).toBe(200);
    const signed2 = (await pairStep2.json()) as { signedPayload: string; signature: string };
    expect(verifyEd25519Raw(invitePayload.gatewayPublicKey, signed2.signedPayload, signed2.signature)).toBe(true);

    // 4. Access-token refresh via `/api/device-auth/refresh` -> Ed25519 signed device-refresh-v3 proof
    const nextRefreshToken = `xopc_rt_${randomUUID()}_rotatedsecret`;
    const refreshRes = await fetch(`${bootJson.gatewayUrl}/api/device-auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        refreshToken: initialRefreshToken,
        nextRefreshToken,
        requestId: randomUUID(),
        requestProofVersion: 1,
        nonce: 'nonce-3',
      }),
    });
    expect(refreshRes.status).toBe(200);
    const signedRefresh = (await refreshRes.json()) as { signedPayload: string; signature: string };
    expect(verifyEd25519Raw(invitePayload.gatewayPublicKey, signedRefresh.signedPayload, signedRefresh.signature)).toBe(true);
    const refreshProof = JSON.parse(Buffer.from(signedRefresh.signedPayload, 'base64url').toString('utf8')) as {
      purpose: string;
      tokens: { accessToken: string; refreshToken: string };
    };
    expect(refreshProof.purpose).toBe('device-refresh-v3');
    expect(refreshProof.tokens.refreshToken).toBe(nextRefreshToken);
    const token = refreshProof.tokens.accessToken;

    // 5. Issue realtime ticket
    const ticketRes = await fetch(`${bootJson.gatewayUrl}/api/realtime/tickets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const ticketJson = (await ticketRes.json()) as { payload: { ticket: string } };
    expect(ticketJson.payload.ticket.length).toBeGreaterThanOrEqual(32);

    // 6. Connect WS using real RealtimeProtocol v2 & EndpointToolsProtocol v3 envelopes
    const ws = new WebSocket(`ws://127.0.0.1:${hint.port}/api/realtime/v1/ws`);
    await new Promise<void>((resolve) => ws.once('open', resolve));

    const readyPromise = new Promise<void>((resolve, reject) => {
      ws.on('message', (raw) => {
        try {
          const msg = parseServerRealtimeMessage(JSON.parse(String(raw)));
          if (msg.kind === 'realtime.ready') {
            expect(msg.payload.endpoint?.endpointId).toBe('chrome-ext-1');
            resolve();
          } else if (msg.kind === 'endpoint.message' && msg.payload.type === 'tool.invoke') {
            ws.send(
              JSON.stringify({
                protocolVersion: REALTIME_PROTOCOL_VERSION,
                messageId: randomUUID(),
                kind: 'endpoint.message',
                sentAt: Date.now(),
                payload: {
                  protocolVersion: ENDPOINT_PROTOCOL_VERSION,
                  messageId: randomUUID(),
                  type: 'tool.result',
                  sentAt: Date.now(),
                  payload: {
                    invocationId: msg.payload.payload.invocationId,
                    content: [{ type: 'json', value: { ok: true, tabs: [{ tabId: '42', title: 'Logged In Portal' }] } }],
                  },
                },
              }),
            );
          }
        } catch (err) {
          reject(err);
        }
      });
    });

    ws.send(
      JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: randomUUID(),
        kind: 'realtime.hello',
        sentAt: Date.now(),
        payload: {
          ticket: ticketJson.payload.ticket,
          clientId: randomUUID(),
          clientKind: 'browser_extension',
          subscriptions: [],
          endpoint: {
            principalId: decoded1.request.deviceId,
            endpointId: 'chrome-ext-1',
            connectionInstanceId: randomUUID(),
            displayName: 'Chrome Extension',
            kind: 'browser',
            platform: 'chrome',
            appVersion: '1.0.0',
            availability: 'background',
            nonce: randomUUID(),
            signedAt: Date.now(),
            signature: 'a'.repeat(64),
            tools: [BROWSER_CONTROL_ENDPOINT_DESCRIPTOR],
          },
        },
      }),
    );
    await readyPromise;

    expect(lastStatus.connected).toBe(true);

    // 7. Invoke desktop.chrome.control tool definition
    const def = relay.toolDefinition();
    expect(def.descriptor.name).toBe(DESKTOP_CHROME_CONTROL_TOOL_NAME);
    const out = await def.execute(
      { input: { action: 'cdp_relay', op: 'list_tabs' }, timeoutMs: 5_000 },
      { signal: new AbortController().signal, invocationId: 'inv-1' } as any,
    );
    expect((out.content[0] as any).value.ok).toBe(true);
    expect((out.content[0] as any).value.tabs[0].tabId).toBe('42');

    // 8. Kill switch blocks relayed invocations
    blocked = 'Desktop Companion bridge is paused by user.';
    await expect(
      def.execute(
        { input: { action: 'cdp_relay', op: 'list_tabs' } },
        { signal: new AbortController().signal, invocationId: 'inv-2' } as any,
      ),
    ).rejects.toThrow(/paused/);

    ws.close();
    await relay.close();
  });
});
