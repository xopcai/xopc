import { describe, it, expect } from '@ohos/hypium';
import { http, webSocket } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { abilityDelegatorRegistry } from '@kit.TestKit';
import { detectBarcode, scanCore } from '@kit.ScanKit';
import { decodeBase64Url, readMobilePairingInvitation } from '../../../main/ets/common/protocol';
import { XopcRoute } from '../../../main/ets/model/gateway';
import { XopcDeviceCrypto } from '../../../main/ets/service/deviceCrypto';
import { XopcGatewaySession } from '../../../main/ets/service/gatewaySession';
import { connectionProof } from '../../../main/ets/service/requestProof';
import { XopcSecureStore, fromUtf8 } from '../../../main/ets/service/secureStore';
import { XopcHttpError } from '../../../main/ets/service/transport';
import { xopcLinkTransport } from '../../../main/ets/service/xopcLinkNative';
import { XOPC_LINK_DEFAULT_DISCOVERY_URL, XopcLinkPathKind } from '../../../main/ets/service/xopcLinkTransport';

const LOG_DOMAIN = 0x0001;
const LOG_TAG = 'XopcP2pLinkTest';

interface LivePeerTarget {
  endpointId: string;
  discoveryUrl?: string;
  expectedPath?: XopcLinkPathKind;
  invitation?: string;
  qrImage?: string;
  secretKeyHex?: string;
  healthPath?: string;
  downloadPath?: string;
}

interface GuardHeaderMap {
  'X-Xopc-Link-Guard': string;
}

interface P2pSessionList {
  items: Object[];
}

interface P2pTicketPayload {
  ticket: string;
}

interface P2pTicketEnvelope {
  payload: P2pTicketPayload;
}

interface P2pTicketRequestBody {
  clientId: string;
  clientKind: string;
  protocolVersion: number;
}

function verifyWebSocketHandshake(wsUrl: string, headers: Record<string, string>): Promise<boolean> {
  return new Promise<boolean>((resolve: (opened: boolean) => void): void => {
    const ws = webSocket.createWebSocket();
    let settled = false;
    const finish = (opened: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.off('open');
      ws.off('error');
      ws.off('close');
      ws.close().catch((_error: Error): void => {});
      resolve(opened);
    };
    const timer = setTimeout((): void => { finish(false); }, 10000);
    ws.on('open', (_err: BusinessError, _value: Object): void => { finish(true); });
    ws.on('error', (_err: BusinessError): void => { finish(false); });
    ws.on('close', (_err: BusinessError, _value: webSocket.CloseResult): void => { finish(false); });
    ws.connect(wsUrl, { header: headers }).catch((_error: Error): void => { finish(false); });
  });
}

class P2pPairingTestStore extends XopcSecureStore {
  private prefix: string;
  constructor(prefix: string) { super(); this.prefix = prefix; }
  async read(key: string): Promise<string | undefined> { return super.read(this.prefix + key); }
  async write(key: string, value: string): Promise<void> { return super.write(this.prefix + key, value); }
  async remove(key: string): Promise<void> { return super.remove(this.prefix + key); }
}

function waitForP2pTest(delayMs: number): Promise<void> {
  return new Promise<void>((resolve: () => void): void => { setTimeout(resolve, delayMs); });
}

async function sessionsDenial(session: XopcGatewaySession): Promise<string> {
  try {
    await session.request('/api/sessions');
    return '';
  } catch (error) {
    return error instanceof XopcHttpError ? 'HTTP_' + error.status : (error as Error).message;
  }
}

async function readOptionalLivePeerTarget(): Promise<LivePeerTarget | null> {
  try {
    const context = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().createModuleContext('entry_test');
    const text = fromUtf8(await context.resourceManager.getRawFileContent('p2p-live-target.json')).trim();
    if (!text) return null;
    const parsed = JSON.parse(text) as LivePeerTarget;
    return parsed.endpointId ? parsed : null;
  } catch (_) {
    return null;
  }
}

export default function p2pLinkTest(): void {
  describe('XopcNativeP2pLink', (): void => {
    it('loadsNativeNapiAndStartsIrohRuntime', 0, async (): Promise<void> => {
      const available = xopcLinkTransport.isNativeAvailable();
      hilog.info(LOG_DOMAIN, LOG_TAG, 'xopc-link native available=%{public}s', String(available));
      expect(available).assertTrue();

      const keyHex = xopcLinkTransport.generateSecretKeyHex();
      expect(keyHex.length).assertEqual(64);

      try {
        const started = await xopcLinkTransport.start(keyHex);
        hilog.info(LOG_DOMAIN, LOG_TAG, 'Iroh started endpointId=%{public}s', started.clientEndpointId);
        expect(started.clientEndpointId.length).assertEqual(64);
        expect(started.localGuardToken.length > 16).assertTrue();
        await xopcLinkTransport.notifyNetworkChanged();
      } finally {
        await xopcLinkTransport.close();
      }
    });

    it('connectsToLiveDesktopPeerOverIrohQuic', 0, async (): Promise<void> => {
      const target = await readOptionalLivePeerTarget();
      if (!target) {
        hilog.info(LOG_DOMAIN, LOG_TAG, 'No p2p-live-target.json rawfile; skipping live peer test');
        return;
      }
      const keyHex = target.secretKeyHex && target.secretKeyHex.length === 64
        ? target.secretKeyHex
        : xopcLinkTransport.generateSecretKeyHex();
      const discoveryUrl = target.discoveryUrl ?? XOPC_LINK_DEFAULT_DISCOVERY_URL;
      const healthPath = target.healthPath ?? '/api/health';

      try {
        const started = await xopcLinkTransport.start(keyHex, undefined, discoveryUrl);
        hilog.info(LOG_DOMAIN, LOG_TAG, 'Live clientEndpointId=%{public}s', started.clientEndpointId);

        hilog.info(LOG_DOMAIN, LOG_TAG, 'Discovering peer endpointId=%{public}s via %{public}s',
          target.endpointId, discoveryUrl);
        const proxy = await xopcLinkTransport.ensurePeerProxy(target.endpointId);
        hilog.info(LOG_DOMAIN, LOG_TAG, 'Local loopback proxy=%{public}s ws=%{public}s', proxy.localBaseUrl, proxy.localWsUrl);
        expect(proxy.localBaseUrl.startsWith('http://127.0.0.1:')).assertTrue();
        expect(proxy.localWsUrl.startsWith('ws://127.0.0.1:')).assertTrue();

        const client = http.createHttp();
        const headers: GuardHeaderMap = { 'X-Xopc-Link-Guard': proxy.localGuardToken };
        let body = '';
        let status = 0;
        let noGuardStatus = 0;
        let blockedRouteStatus = 0;
        const roundMs: number[] = [];
        const t0 = Date.now();
        try {
          // 1. Missing X-Xopc-Link-Guard must be rejected with 403 by local loopback proxy
          const unguarded = await client.request(proxy.localBaseUrl + healthPath, {
            method: http.RequestMethod.GET,
            expectDataType: http.HttpDataType.STRING,
            connectTimeout: 5000,
            readTimeout: 5000,
            usingCache: false
          });
          noGuardStatus = unguarded.responseCode;

          // 2. Authorized /api/health across Iroh QUIC -> Mac xopc-link -> Mac Gateway 127.0.0.1:18790
          for (let i = 0; i < 5; i++) {
            const rt0 = Date.now();
            const resp = await client.request(proxy.localBaseUrl + healthPath, {
              method: http.RequestMethod.GET,
              header: headers,
              expectDataType: http.HttpDataType.STRING,
              connectTimeout: 15000,
              readTimeout: 15000,
              usingCache: false
            });
            roundMs.push(Date.now() - rt0);
            status = resp.responseCode;
            body = typeof resp.result === 'string' ? resp.result : '';
          }

          // 3. Non-pairing route /api/sessions must be rejected by server PeerGatekeeper (403)
          const blocked = await client.request(proxy.localBaseUrl + '/api/sessions', {
            method: http.RequestMethod.GET,
            header: headers,
            expectDataType: http.HttpDataType.STRING,
            connectTimeout: 10000,
            readTimeout: 10000,
            usingCache: false
          });
          blockedRouteStatus = blocked.responseCode;
        } finally {
          client.destroy();
        }
        const elapsedMs = Date.now() - t0;
        const path = await xopcLinkTransport.peerPath(target.endpointId);
        hilog.info(
          LOG_DOMAIN,
          LOG_TAG,
          'LIVE_P2P_RESULT status=%{public}d noGuard=%{public}d blocked=%{public}d totalMs=%{public}d rounds=%{public}s pathKind=%{public}s remoteAddr=%{public}s rttMs=%{public}s body=%{public}s',
          status,
          noGuardStatus,
          blockedRouteStatus,
          elapsedMs,
          JSON.stringify(roundMs),
          path ? path.selectedKind : 'none',
          path?.selectedRemoteAddr ?? 'none',
          path?.rttMs !== undefined ? String(path.rttMs) : 'none',
          body
        );
        expect(noGuardStatus).assertEqual(403);
        expect(status).assertEqual(200);
        expect(body.includes('"ok"')).assertTrue();
        expect(blockedRouteStatus).assertEqual(403);
        expect(proxy.localGuardToken.length > 16).assertTrue();
      } finally {
        await xopcLinkTransport.close();
      }
    });
  });

  describe('XopcNativeP2pPairingLifecycle', (): void => {
    it('pairsAndLosesAuthenticatedAccessAfterDesktopRevocation', 0, async (): Promise<void> => {
      const target = await readOptionalLivePeerTarget();
      if (!target || (!target.invitation && !target.qrImage)) {
        hilog.info(LOG_DOMAIN, LOG_TAG, 'No live P2P pairing invitation; skipping pairing lifecycle test');
        return;
      }
      let invitationUrl = target.invitation ?? '';
      if (target.qrImage) {
        const size = 480;
        const frame = decodeBase64Url(target.qrImage);
        expect(frame.length).assertEqual(size * size * 3 / 2);
        const decoded = await detectBarcode.decodeImage({
          byteBuffer: frame.buffer, width: size, height: size, format: detectBarcode.ImageFormat.NV21
        }, { scanTypes: [scanCore.ScanType.QR_CODE], enableMultiMode: false });
        invitationUrl = decoded.scanResults[0]?.originalValue ?? '';
        expect(invitationUrl.length > 0).assertTrue();
        hilog.info(LOG_DOMAIN, LOG_TAG, 'P2P_PAIRING_QR_DECODED');
      }
      const invitation = readMobilePairingInvitation(invitationUrl, Date.now());
      const link = invitation.p2pLink;
      if (!link) throw new Error('P2P_INVITATION_REQUIRED');
      expect(link.endpointId).assertEqual(target.endpointId);
      const prefix = 'p2p-pairing-test-' + new XopcDeviceCrypto().uuid() + '-';
      const crypto = new XopcDeviceCrypto(prefix + 'key');
      const store = new P2pPairingTestStore(prefix);
      let session = new XopcGatewaySession(store, crypto);
      try {
        hilog.info(LOG_DOMAIN, LOG_TAG, 'P2P_PAIRING_DISCOVERY endpointId=%{public}s via %{public}s',
          link.endpointId, link.discoveryUrl ?? XOPC_LINK_DEFAULT_DISCOVERY_URL);
        const profile = await session.pair(invitationUrl, (code: string): void => {
          hilog.info(LOG_DOMAIN, LOG_TAG, 'P2P_PAIRING_PENDING gateway=%{public}s code=%{public}s', target.endpointId, code);
        });
        expect(profile.routes.find((route: XopcRoute): boolean => route.id === profile.activeRouteId)?.kind).assertEqual('p2p');
        const key = await store.read('xopc-link-key');
        if (!key) throw new Error('P2P_KEY_NOT_PERSISTED');
        const peer = (await xopcLinkTransport.start(key, [link.relayUrl], link.discoveryUrl)).clientEndpointId;

        await xopcLinkTransport.close();
        session = new XopcGatewaySession(store, crypto);
        expect((await session.restore())?.deviceId).assertEqual(profile.deviceId);
        const sessions = JSON.parse(await session.request('/api/sessions')) as P2pSessionList;
        expect(Array.isArray(sessions.items)).assertTrue();
        expect((await xopcLinkTransport.start(key, [link.relayUrl], link.discoveryUrl)).clientEndpointId).assertEqual(peer);

        // Verify live ws://127.0.0.1:<port> WebSocket handshake over P2P loopback proxy.
        const ticketBody: P2pTicketRequestBody = {
          clientId: 'harmonyos:' + profile.deviceId,
          clientKind: 'mobile',
          protocolVersion: 2
        };
        const ticketResp = JSON.parse(await session.request('/api/realtime/tickets', 'POST', JSON.stringify(ticketBody))) as P2pTicketEnvelope;
        const activeProxy = xopcLinkTransport.peerProxy(link.endpointId);
        expect(activeProxy !== undefined && activeProxy.localWsUrl.startsWith('ws://127.0.0.1:')).assertTrue();
        const wsUrl = activeProxy!.localWsUrl + '/api/realtime/v1/ws';
        const wsHeaders = await connectionProof(wsUrl, ticketResp.payload.ticket);
        const wsOpened = await verifyWebSocketHandshake(wsUrl, wsHeaders);
        expect(wsOpened).assertTrue();

        const path = await xopcLinkTransport.peerPath(link.endpointId);
        if (target.expectedPath) expect(path?.selectedKind).assertEqual(target.expectedPath);
        if (path?.selectedKind === 'relay') expect(path.selectedRemoteAddr?.includes(link.relayUrl)).assertTrue();
        hilog.info(LOG_DOMAIN, LOG_TAG, 'P2P_PAIRING_AUTHENTICATED device=%{public}s peer=%{public}s pathKind=%{public}s path=%{public}s sessions=200 ws=open',
          profile.deviceId, peer, path?.selectedKind ?? 'unknown', path?.selectedRemoteAddr ?? '');

        const revokeDeadline = Date.now() + 40000;
        let existing = '';
        while (!existing && Date.now() < revokeDeadline) {
          await waitForP2pTest(350);
          existing = await sessionsDenial(session);
        }
        expect(existing.length > 0).assertTrue();
        await xopcLinkTransport.close();
        session = new XopcGatewaySession(store, crypto);
        expect((await session.restore())?.deviceId).assertEqual(profile.deviceId);
        const fresh = await sessionsDenial(session);
        expect(fresh.length > 0).assertTrue();
        hilog.info(LOG_DOMAIN, LOG_TAG, 'P2P_PAIRING_REVOKED existing=%{public}s fresh=%{public}s', existing, fresh);
      } finally {
        await xopcLinkTransport.close();
        await session.disconnect();
        await store.remove('xopc-link-key');
      }
    }, 105000);
  });
}
