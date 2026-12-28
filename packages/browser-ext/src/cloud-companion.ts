import {
  BROWSER_CONTROL_ENDPOINT_DESCRIPTOR,
  type BrowserActionInput,
} from '@xopcai/browser-control-contract';
import {
  EndpointToolHostController,
  EndpointToolRegistry,
} from '@xopcai/endpoint-tools-client';
import {
  endpointHelloSigningPayload,
  type EndpointHelloPayload,
  type EndpointToolDescriptor,
} from '@xopcai/endpoint-tools-protocol';
import { RealtimeClient, type RealtimeWebSocket } from '@xopcai/realtime-client';
import { REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';

import { executeExtensionRelayInput, wrapRelayResult } from './cdp-relay';
import { getBrowserExtensionClientHeaders, getBrowserExtensionVersion } from './client-metadata';
import { fitBrowserControlResultToFrame } from './result-budget';

export const CLOUD_COMPANION_STORAGE_KEY = 'xopc.browser.cloud-companion';
export const CLOUD_CELL_HIBERNATED_CLOSE_CODE = 4100;

export interface CloudCompanionExtensionProfile {
  cloudOrigin: string;
  deviceId: string;
  companionToken: string;
  workspaceId: string;
  displayName: string;
  publicKeySpki: string;
  privateKeyJwk: JsonWebKey;
  enrolledAt: number;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function generateCloudCompanionKeyPair(): Promise<{ publicKeySpki: string; privateKeyJwk: JsonWebKey }> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  const privateKeyJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return {
    publicKeySpki: encodeBase64Url(spki),
    privateKeyJwk,
  };
}

async function signPayloadP1363(privateKeyJwk: JsonWebKey, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'jwk',
    privateKeyJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(payload),
  );
  return encodeBase64Url(new Uint8Array(sig));
}

export async function readCloudCompanionProfile(): Promise<CloudCompanionExtensionProfile | null> {
  const stored = await chrome.storage.local.get(CLOUD_COMPANION_STORAGE_KEY);
  const val = stored[CLOUD_COMPANION_STORAGE_KEY] as CloudCompanionExtensionProfile | undefined;
  if (!val || typeof val.cloudOrigin !== 'string' || typeof val.companionToken !== 'string') return null;
  return val;
}

export async function clearCloudCompanionProfile(): Promise<void> {
  await chrome.storage.local.remove(CLOUD_COMPANION_STORAGE_KEY);
}

/**
 * Phase 4: Enrolls this Chrome Extension directly with `xopc-cloud-edge` using a one-time
 * pairing code generated in `app.xopc.ai` (no Electron desktop app required).
 */
export async function enrollCloudCompanion(input: {
  cloudOrigin: string;
  pairingCode: string;
  displayName?: string;
  fetchImpl?: typeof fetch;
}): Promise<CloudCompanionExtensionProfile> {
  const origin = new URL(input.cloudOrigin.trim()).origin;
  const pairingCode = input.pairingCode.trim();
  if (!pairingCode.startsWith('xopc_chp_')) {
    throw new Error('Invalid Cloud pairing code. Expected code starting with xopc_chp_.');
  }
  const { publicKeySpki, privateKeyJwk } = await generateCloudCompanionKeyPair();
  const fetchFn = input.fetchImpl ?? fetch;
  const response = await fetchFn(`${origin}/api/cloud/companion/chrome/enroll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pairingCode,
      publicKeySpki,
      ...(input.displayName?.trim() ? { displayName: input.displayName.trim() } : {}),
    }),
  });
  const data = (await response.json().catch(() => ({}))) as {
    ok?: boolean;
    deviceId?: string;
    companionToken?: string;
    workspaceId?: string;
    displayName?: string;
    error?: { message?: string };
  };
  if (!response.ok || !data.ok || !data.deviceId || !data.companionToken || !data.workspaceId) {
    throw new Error(data.error?.message || `Cloud enrollment failed (HTTP ${response.status})`);
  }

  const profile: CloudCompanionExtensionProfile = {
    cloudOrigin: origin,
    deviceId: data.deviceId,
    companionToken: data.companionToken,
    workspaceId: data.workspaceId,
    displayName: data.displayName || 'Chrome Extension',
    publicKeySpki,
    privateKeyJwk,
    enrolledAt: Date.now(),
  };
  await chrome.storage.local.set({ [CLOUD_COMPANION_STORAGE_KEY]: profile });
  return profile;
}

export interface CloudExtensionStandbyBridgeOptions {
  profile: CloudCompanionExtensionProfile;
  createWebSocket?: (url: string) => WebSocket;
  fetchImpl?: typeof fetch;
  onStatusChange?: (status: { standbyConnected: boolean; cellAttached: boolean; cellLifecycle: string }) => void;
}

/**
 * Hibernation-aware direct Cloud bridge for Chrome Extension (Phase 4).
 * Connects to `WSS /api/cloud/companion/ws?token=...` with $0 Cell cost and attaches
 * passive `WSS /api/realtime/v1/ws?wsRole=companion-endpoint&token=...` only when the
 * tenant's Fly.io Cell wakes.
 */
export class CloudExtensionStandbyBridge {
  private standbyWs?: WebSocket;
  private realtime?: RealtimeClient;
  private controller?: EndpointToolHostController;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private standbyConnected = false;
  private cellAttached = false;
  private cellLifecycle = 'wakeable';

  constructor(private readonly options: CloudExtensionStandbyBridgeOptions) {}

  getStatus() {
    return {
      standbyConnected: this.standbyConnected,
      cellAttached: this.cellAttached,
      cellLifecycle: this.cellLifecycle,
      deviceId: this.options.profile.deviceId,
      cloudOrigin: this.options.profile.cloudOrigin,
      displayName: this.options.profile.displayName,
    };
  }

  start(): void {
    this.stopped = false;
    this.connectStandby();
  }

  close(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.detachCell();
    if (this.standbyWs) {
      try {
        this.standbyWs.close(1000, 'extension_closed');
      } catch {
        /* ignore */
      }
      this.standbyWs = undefined;
    }
    this.standbyConnected = false;
  }

  private emitStatus(): void {
    this.options.onStatusChange?.({
      standbyConnected: this.standbyConnected,
      cellAttached: this.cellAttached,
      cellLifecycle: this.cellLifecycle,
    });
  }

  private connectStandby(): void {
    if (this.stopped || this.standbyWs) return;
    const { cloudOrigin, companionToken, deviceId, displayName } = this.options.profile;
    const wsUrl = `${cloudOrigin.replace(/^http/i, 'ws')}/api/cloud/companion/ws?token=${encodeURIComponent(companionToken)}`;
    const makeWs = this.options.createWebSocket ?? ((u: string) => new WebSocket(u));
    const ws = makeWs(wsUrl);
    this.standbyWs = ws;

    ws.addEventListener('open', () => {
      if (this.stopped || this.standbyWs !== ws) {
        ws.close();
        return;
      }
      this.standbyConnected = true;
      this.emitStatus();
      ws.send(
        JSON.stringify({
          type: 'companion.hello',
          deviceId,
          principalId: deviceId,
          kind: 'browser_extension',
          displayName,
          platform: 'chrome',
          chromeConnected: true,
          chromeTabsCount: 0,
          capabilities: ['browser.control'],
        }),
      );
    });

    ws.addEventListener('message', (event) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = typeof msg.type === 'string' ? msg.type : '';
      if (type === 'companion.ack') {
        this.cellLifecycle = typeof msg.cellLifecycle === 'string' ? msg.cellLifecycle : 'wakeable';
        this.emitStatus();
        if (this.cellLifecycle === 'online') {
          void this.attachCell();
        }
      } else if (type === 'cell.awake') {
        this.cellLifecycle = 'online';
        this.emitStatus();
        void this.attachCell();
      } else if (type === 'cell.hibernated') {
        this.cellLifecycle = 'wakeable';
        this.detachCell();
        this.emitStatus();
      }
    });

    ws.addEventListener('close', (event) => {
      if (this.standbyWs !== ws) return;
      this.standbyWs = undefined;
      this.standbyConnected = false;
      this.emitStatus();
      // 4003 = revoked by owner; do not reconnect
      if (event.code === 4003) {
        void clearCloudCompanionProfile();
        return;
      }
      if (!this.stopped) {
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => this.connectStandby(), 5_000);
      }
    });
  }

  private detachCell(): void {
    this.cellAttached = false;
    this.realtime?.disconnect();
    this.realtime = undefined;
    this.controller?.disconnect();
    this.controller = undefined;
  }

  private async attachCell(): Promise<void> {
    if (this.stopped || this.realtime) return;
    const { cloudOrigin, companionToken, deviceId, displayName, publicKeySpki, privateKeyJwk } = this.options.profile;
    const fetchFn = this.options.fetchImpl ?? fetch;
    const makeWs = this.options.createWebSocket ?? ((u: string) => new WebSocket(u));

    const registry = new EndpointToolRegistry([
      {
        descriptor: BROWSER_CONTROL_ENDPOINT_DESCRIPTOR as unknown as EndpointToolDescriptor,
        execute: async (args, context) => {
          const input = args.input;
          if (!input || typeof input !== 'object') throw new TypeError('Browser control input is required');
          const action = input as BrowserActionInput;
          const outcome = await executeExtensionRelayInput(action, context.signal);
          return {
            content: [{ type: 'json', value: fitBrowserControlResultToFrame(wrapRelayResult(action.action, outcome)) }],
          };
        },
      },
    ]);

    const controller = new EndpointToolHostController({
      registry,
      getAvailability: () => 'background',
      confirm: async () => false,
      uploadFile: async () => {
        throw new Error('Browser control does not upload endpoint files');
      },
      createMessageId: () => crypto.randomUUID(),
    });
    this.controller = controller;

    const clientId = crypto.randomUUID();
    const endpointId = `${deviceId}:browser`;
    const authHeaders = {
      ...getBrowserExtensionClientHeaders(),
      Authorization: `Bearer ${companionToken}`,
      'Content-Type': 'application/json',
    };

    const client = new RealtimeClient({
      clientId,
      clientKind: 'browser_extension',
      getWebSocketUrl: () =>
        `${cloudOrigin.replace(/^http/i, 'ws')}/api/realtime/v1/ws?wsRole=companion-endpoint&token=${encodeURIComponent(companionToken)}`,
      issueTicket: async (signal) => {
        const res = await fetchFn(`${cloudOrigin}/api/realtime/tickets`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            clientId,
            protocolVersion: REALTIME_PROTOCOL_VERSION,
          }),
          signal,
        });
        const body = (await res.json()) as { payload?: { ticket: string; realtime: { minVersion: number; maxVersion: number; capabilities: string[] } } };
        if (!res.ok || !body.payload?.ticket) throw new Error(`Cloud realtime ticket failed (${res.status})`);
        return body.payload;
      },
      createWebSocket: (url) => {
        const ws = makeWs(url);
        ws.addEventListener('close', (ev) => {
          if (ev.code === CLOUD_CELL_HIBERNATED_CLOSE_CODE) {
            this.cellLifecycle = 'wakeable';
            this.detachCell();
            this.emitStatus();
          }
        });
        return ws as unknown as RealtimeWebSocket;
      },
      createMessageId: () => crypto.randomUUID(),
    });

    client.setEndpoint({
      createHello: async () => {
        await fetchFn(`${cloudOrigin}/api/endpoint-tools/principals`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            principalId: deviceId,
            publicKey: publicKeySpki,
            kind: 'browser',
            platform: 'chrome',
            displayName,
          }),
        });
        const hello: EndpointHelloPayload = {
          principalId: deviceId,
          endpointId,
          connectionInstanceId: crypto.randomUUID(),
          kind: 'browser',
          platform: 'chrome',
          displayName,
          appVersion: getBrowserExtensionVersion(),
          availability: 'background',
          nonce: crypto.randomUUID(),
          signedAt: Date.now(),
          signature: 'pending',
          tools: registry.descriptors(),
        };
        hello.signature = await signPayloadP1363(privateKeyJwk, endpointHelloSigningPayload(hello));
        return hello;
      },
      onReady: () => {
        if (this.realtime !== client) return;
        this.cellAttached = true;
        controller.connect((msg) => client.sendEndpointMessage(msg));
        this.emitStatus();
      },
      onMessage: (msg) => {
        void controller.handleMessage(msg);
      },
      onDisconnected: () => {
        this.cellAttached = false;
        controller.disconnect();
        this.emitStatus();
      },
    });

    this.realtime = client;
    client.connect();
  }
}
