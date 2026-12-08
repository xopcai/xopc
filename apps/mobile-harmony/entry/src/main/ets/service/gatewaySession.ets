import { registerRequestProof } from './requestProof';
import { XopcDeviceCrypto } from './deviceCrypto';
import { chatHistoryCache } from './chatHistoryCache';
import { chatModelCache } from './chatModelCache';
import { chatSessionCache } from './chatSessionCache';
import { XopcSecureStore } from './secureStore';
import { XopcTransport, XopcHttpError } from './transport';
import { XopcTransferAuth } from '../model/files';
import { XopcGatewayProfiles, gatewayCredentialKey } from './gatewayProfiles';
import { formatMobilePairingInvitation, formatMobilePairingInvitationV5, makeP2pRoute, pairingProof, readMobilePairingInvitation, validateRoutes } from '../common/protocol';
import { xopcLinkTransport } from './xopcLinkNative';
import { XopcLinkStartResult } from './xopcLinkTransport';
import {
  XopcInvitation, XopcP2pLinkInvitation, XopcDevice, XopcPairingBody, XopcPairingJournal, XopcPairingResponse, XopcProfile, XopcGatewayProbe,
  XopcSignedEnvelope, XopcProbeBody, XopcProbeProof, XopcRefreshAttempt, XopcRefreshBody, XopcRoute,
  XopcRefreshProof, XopcNonceBody, XopcIdentityProof, XopcTokens
} from '../model/gateway';

interface XopcStatusPayload { status: string; version?: string; }

export class XopcGatewaySession {
  private store: XopcSecureStore;
  private crypto: XopcDeviceCrypto;
  private transport: XopcTransport;
  private profile?: XopcProfile;
  private tokens?: XopcTokens;
  private clockOffsetMs: number = 0;
  private refreshTask?: Promise<string>;
  private pairingTask?: Promise<XopcProfile>;
  private p2pKeyTask?: Promise<string>;
  private generation: number = 0;
  private verifiedUntil: Map<string, number> = new Map<string, number>();
  private foreground: boolean = true;
  private profiles: XopcGatewayProfiles;
  private changing: boolean = false;
  private switching: boolean = false;

  constructor(store: XopcSecureStore = new XopcSecureStore(), crypto: XopcDeviceCrypto = new XopcDeviceCrypto(),
    transport: XopcTransport = new XopcTransport()) {
    this.store = store; this.crypto = crypto; this.transport = transport;
    this.profiles = new XopcGatewayProfiles(store);
  }

  setForeground(value: boolean): void { this.foreground = value; }
  isForeground(): boolean { return this.foreground; }

  async restore(progress: (code: string) => void = (_code: string): void => {}): Promise<XopcProfile | undefined> {
    const generation = this.generation;
    await this.profiles.restore();
    this.assertGeneration(generation);
    this.profile = this.profiles.active();
    const pending = await this.store.read('pairing');
    this.assertGeneration(generation);
    if (pending) {
      const journal = JSON.parse(pending) as XopcPairingJournal;
      const link = journal.invitation.version === 5 ? formatMobilePairingInvitationV5(journal.invitation)
        : formatMobilePairingInvitation(journal.invitation);
      return this.pair(link, progress);
    }
    return this.profile;
  }

  currentProfile(): XopcProfile | undefined { return this.profile; }
  async deviceCapabilityAllowed(tool: string, revision: number): Promise<boolean> {
    const value = await this.store.read(this.deviceCapabilityKey(tool, revision));
    this.assertConnection(revision);
    return value === 'allowed';
  }
  async allowDeviceCapability(tool: string, revision: number): Promise<void> {
    await this.store.write(this.deviceCapabilityKey(tool, revision), 'allowed');
    this.assertConnection(revision);
  }
  private deviceCapabilityKey(tool: string, revision: number): string {
    this.assertConnection(revision);
    const profile = this.profile;
    if (!profile) throw new Error('NOT_PAIRED');
    return gatewayCredentialKey(profile.gatewayId, 'capability.' + profile.deviceId + '.' + tool);
  }
  connectionRevision(): number { return this.generation; }
  assertConnection(revision: number): void {
    this.assertGeneration(revision);
    if (this.changing) throw new Error('OPERATION_CANCELLED');
  }
  savedProfiles(): XopcProfile[] { return this.profiles.list(); }

  async probeProfile(gatewayId: string): Promise<XopcGatewayProbe> {
    const target = this.profiles.list().find((item: XopcProfile): boolean => item.gatewayId === gatewayId);
    if (!target) throw new Error('NOT_PAIRED');
    const session = this.profile?.gatewayId === gatewayId ? this : new XopcGatewaySession(this.store, this.crypto, this.transport);
    if (session !== this) session.profile = {
      gatewayId: target.gatewayId, name: target.name, gatewayPublicKey: target.gatewayPublicKey,
      deviceId: target.deviceId, routes: target.routes.slice(), activeRouteId: target.activeRouteId
    };
    const started = Date.now();
    const raw = await session.request('/api/status');
    const payload = JSON.parse(raw) as XopcStatusPayload;
    if (typeof payload.status !== 'string') throw new Error('INVALID_GATEWAY_STATUS');
    return {
      gatewayId, status: payload.status, latencyMs: Date.now() - started,
      routeUrl: session.activeRouteUrl(), checkedAt: Date.now(),
      version: typeof payload.version === 'string' ? payload.version.trim() : ''
    };
  }

  async activate(gatewayId: string): Promise<void> {
    if (this.changing || this.switching || this.pairingTask) throw new Error('GATEWAY_OPERATION_BUSY');
    if (this.profile?.gatewayId === gatewayId) return;
    const target = this.profiles.list().find((item: XopcProfile): boolean => item.gatewayId === gatewayId);
    if (!target) throw new Error('NOT_PAIRED');
    this.switching = true;
    try {
      // Verify in an isolated session. Failed switches never publish the candidate profile or token.
      const candidate = new XopcGatewaySession(this.store, this.crypto, this.transport);
      candidate.profile = {
        gatewayId: target.gatewayId, name: target.name, gatewayPublicKey: target.gatewayPublicKey,
        deviceId: target.deviceId, routes: target.routes.slice(), activeRouteId: target.activeRouteId
      };
      await candidate.request('/api/status');
      if (this.refreshTask) { try { await this.refreshTask; } catch (_) {} }
      this.changing = true; ++this.generation;
      await this.profiles.activate(gatewayId);
      this.profile = candidate.profile; this.tokens = candidate.tokens; this.clockOffsetMs = candidate.clockOffsetMs; this.verifiedUntil.clear();
    } finally { this.changing = false; this.switching = false; }
  }

  async selectRoute(gatewayId: string, routeId: string): Promise<XopcGatewayProbe> {
    if (this.changing || this.switching || this.pairingTask) throw new Error('GATEWAY_OPERATION_BUSY');
    const current = this.profile;
    if (!current || current.gatewayId !== gatewayId) throw new Error('GATEWAY_CHANGED');
    const route = current.routes.find((item: XopcRoute): boolean => item.id === routeId);
    if (!route) throw new Error('NO_VERIFIED_ROUTE');
    const generation = this.generation;
    const started = Date.now();
    this.switching = true;
    try {
      const token = await this.accessToken();
      const origin = await this.resolveRoute(route);
      await this.verifyRoute(current, origin);
      this.bindRequestProof(token, current, origin);
      const raw = await this.transport.request(origin, '/api/status', 'GET', '', token);
      const payload = JSON.parse(raw) as XopcStatusPayload;
      if (typeof payload.status !== 'string' || !payload.status.trim()) throw new Error('INVALID_GATEWAY_STATUS');
      this.assertGeneration(generation);
      this.changing = true;
      const selected = await this.profiles.setActiveRoute(gatewayId, routeId);
      this.assertGeneration(generation);
      this.profile = selected;
      ++this.generation;
      return {
        gatewayId, status: payload.status, latencyMs: Date.now() - started,
        routeUrl: route.url, checkedAt: Date.now(), version: typeof payload.version === 'string' ? payload.version.trim() : ''
      };
    } finally { this.changing = false; this.switching = false; }
  }

  async renameProfile(gatewayId: string, name: string): Promise<void> {
    if (this.changing || this.switching || this.pairingTask) throw new Error('GATEWAY_OPERATION_BUSY');
    this.changing = true;
    try { await this.profiles.rename(gatewayId, name); this.profile = this.profiles.active(); }
    finally { this.changing = false; }
  }

  async removeProfile(gatewayId: string): Promise<void> {
    if (this.changing || this.switching || this.pairingTask) throw new Error('GATEWAY_OPERATION_BUSY');
    this.changing = true; ++this.generation;
    try {
      if (this.refreshTask) { try { await this.refreshTask; } catch (_) {} }
      const active = this.profile?.gatewayId === gatewayId;
      await chatHistoryCache.remove(gatewayId);
      await chatModelCache.remove(gatewayId);
      await chatSessionCache.remove(gatewayId);
      await this.profiles.remove(gatewayId);
      if (active) { this.profile = this.profiles.active(); this.tokens = undefined; this.verifiedUntil.clear(); }
      // Device and endpoint keys are shared by the remaining profiles and must survive removal.
    } finally { this.changing = false; }
  }

  async pair(link: string, progress: (code: string) => void): Promise<XopcProfile> {
    if (this.pairingTask) return this.pairingTask;
    if (this.changing || this.switching) throw new Error('GATEWAY_OPERATION_BUSY');
    this.changing = true;
    const generation = ++this.generation;
    this.pairingTask = this.pairInternal(link, progress, generation);
    try { return await this.pairingTask; } finally { this.pairingTask = undefined; this.changing = false; }
  }

  private assertGeneration(generation: number): void {
    if (generation !== this.generation) throw new Error('OPERATION_CANCELLED');
  }

  private async pairInternal(link: string, progress: (code: string) => void, generation: number): Promise<XopcProfile> {
    if (this.refreshTask) { try { await this.refreshTask; } catch (_) {} }
    this.assertGeneration(generation);
    const saved = await this.store.read('pairing');
    // A completed request can be recovered after the invitation expiry, using only its durable journal.
    const invitation = readMobilePairingInvitation(link, saved ? 0 : Date.now());
    const existing = this.profiles.list().find((item: XopcProfile): boolean => item.gatewayId === invitation.gatewayId);
    const pin = await this.store.read(gatewayCredentialKey(invitation.gatewayId, 'identity'));
    if ((existing && existing.gatewayPublicKey !== invitation.gatewayPublicKey) || (pin && pin !== invitation.gatewayPublicKey)) {
      throw new Error('GATEWAY_IDENTITY_MISMATCH');
    }
    let journal: XopcPairingJournal;
    if (saved) {
      journal = JSON.parse(saved) as XopcPairingJournal;
      if (JSON.stringify(journal.invitation) !== JSON.stringify(invitation)) throw new Error('PAIRING_ALREADY_PENDING');
    } else {
      const origin = await this.probe(invitation);
      this.assertGeneration(generation);
      const device: XopcDevice = { displayName: 'HarmonyOS', platform: 'harmonyos', publicKeyJwk: await this.crypto.publicKey() };
      const p2pLink = invitation.p2pLink;
      if (p2pLink && xopcLinkTransport.isNativeAvailable()) {
        try {
          device.p2pEndpointId = (await this.startP2p(p2pLink)).clientEndpointId;
        } catch (error) {
          if (origin === makeP2pRoute(p2pLink).url) throw error as Error;
        }
      }
      journal = {
        invitation, origin, requestId: this.crypto.uuid(), idempotencyKey: this.crypto.uuid(),
        initialRefreshToken: await this.crypto.refreshToken(),
        device
      };
      await this.store.write('pairing', JSON.stringify(journal));
    }
    this.assertGeneration(generation);
    let result = await this.pairingRequest(journal, 'request');
    while (result.request.status === 'pending') {
      progress(result.request.confirmationCode);
      await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 1500); });
      this.assertGeneration(generation);
      if (!this.foreground) continue;
      if (Date.now() >= result.request.expiresAt) throw new Error('PAIRING_EXPIRED');
      result = await this.pairingRequest(journal, 'status');
    }
    if (result.request.status !== 'approved' && result.request.status !== 'completed') {
      await this.store.remove('pairing');
      throw new Error('PAIRING_' + result.request.status.toUpperCase());
    }
    this.assertGeneration(generation);
    result = await this.pairingRequest(journal, 'complete');
    if (!result.request.deviceId || !result.routes || result.request.status !== 'completed') throw new Error('INVALID_PAIRING_RESPONSE');
    const routes = result.routes.length > 0 ? validateRoutes(result.routes) : [];
    const p2pLink = journal.invitation.p2pLink;
    if (p2pLink && journal.device.p2pEndpointId) routes.unshift(makeP2pRoute(p2pLink));
    if (routes.length === 0) throw new Error('NO_VERIFIED_ROUTE');
    const profile: XopcProfile = {
      gatewayId: invitation.gatewayId, name: result.gateway.name,
      gatewayPublicKey: invitation.gatewayPublicKey, deviceId: result.request.deviceId,
      routes, activeRouteId: routes.find((route): boolean => route.url === journal.origin)?.id ?? routes[0].id
    };
    this.assertGeneration(generation);
    // Both writes are repeatable after a crash; don't rotate until the pairing journal is removed.
    await this.store.write(gatewayCredentialKey(profile.gatewayId, 'refresh'), journal.initialRefreshToken);
    await this.store.remove(gatewayCredentialKey(profile.gatewayId, 'refresh-attempt'));
    await this.profiles.save(profile);
    await this.store.remove('pairing');
    this.assertGeneration(generation);
    this.profile = profile; this.tokens = undefined; this.verifiedUntil.clear();
    this.refreshTask = this.refresh();
    try { await this.refreshTask; } finally { this.refreshTask = undefined; }
    this.assertGeneration(generation);
    return profile;
  }

  private async probe(invitation: XopcInvitation): Promise<string> {
    const pairingId = invitation.pairingToken.slice(10).split('_')[0];
    const body: XopcProbeBody = { pairingId };
    const origins = invitation.origins.slice();
    if (invitation.p2pLink) origins.unshift(makeP2pRoute(invitation.p2pLink).url);
    for (const routeUrl of origins) {
      try {
        const origin = await this.resolvePairingOrigin(invitation, routeUrl);
        const envelope = JSON.parse(await this.transport.request(origin, '/api/device-pairing/probe', 'POST', JSON.stringify(body))) as XopcSignedEnvelope;
        const proof = JSON.parse(await this.crypto.verify(invitation.gatewayPublicKey, envelope)) as XopcProbeProof;
        if (proof.gatewayId !== invitation.gatewayId || proof.pairingId !== pairingId || !Number.isFinite(proof.issuedAt)
          || Math.abs(Date.now() - proof.issuedAt) > 300000) throw new Error('GATEWAY_IDENTITY_MISMATCH');
        return routeUrl;
      } catch (error) { if (error instanceof XopcHttpError && error.status < 500 && ![404, 408, 425, 429].includes(error.status)) throw error; }
    }
    throw new Error('NO_VERIFIED_ROUTE');
  }

  private loadOrCreateP2pKey(): Promise<string> {
    if (this.p2pKeyTask) return this.p2pKeyTask;
    const task = this.loadOrCreateP2pKeyInternal();
    this.p2pKeyTask = task;
    return task.finally((): void => {
      if (this.p2pKeyTask === task) this.p2pKeyTask = undefined;
    });
  }

  private async loadOrCreateP2pKeyInternal(): Promise<string> {
    const keyName = 'xopc-link-key';
    let key = await this.store.read(keyName);
    if (!key || !/^[0-9a-f]{64}$/i.test(key)) {
      key = xopcLinkTransport.generateSecretKeyHex();
      await this.store.write(keyName, key);
    }
    return key.toLowerCase();
  }

  private async startP2p(link: XopcP2pLinkInvitation): Promise<XopcLinkStartResult> {
    const key = await this.loadOrCreateP2pKey();
    return xopcLinkTransport.start(key, [link.relayUrl], link.discoveryUrl);
  }

  private async resolveRoute(route: XopcRoute): Promise<string> {
    const link = route.p2pLink;
    if (!link) return route.url;
    const started = await this.startP2p(link);
    const proxy = xopcLinkTransport.peerProxy(link.endpointId, started.runtimeKey)
      ?? await xopcLinkTransport.ensurePeerProxy(link, started.runtimeKey);
    return proxy.localBaseUrl;
  }

  private async resolvePairingOrigin(invitation: XopcInvitation, origin: string): Promise<string> {
    const link = invitation.p2pLink;
    if (!link) return origin;
    const route = makeP2pRoute(link);
    return route.url === origin ? this.resolveRoute(route) : origin;
  }

  private bindRequestProof(token: string, profile: XopcProfile, origin: string): void {
    registerRequestProof(token, profile.gatewayId, [origin], this.crypto, this.clockOffsetMs);
  }

  private async pairingRequest(journal: XopcPairingJournal, action: string): Promise<XopcPairingResponse> {
    const body: XopcPairingBody = {
      gatewayId: journal.invitation.gatewayId, requestId: journal.requestId,
      pairingToken: journal.invitation.pairingToken, timestamp: Date.now(), nonce: await this.crypto.nonce()
    };
    if (action === 'request') body.device = journal.device;
    if (action === 'complete') { body.idempotencyKey = journal.idempotencyKey; body.initialRefreshToken = journal.initialRefreshToken; }
    body.signature = await this.crypto.sign(pairingProof(action, body));
    const path = action === 'request' ? '/api/device-pairing/requests' : '/api/device-pairing/requests/' + journal.requestId + '/' + action;
    const origin = await this.resolvePairingOrigin(journal.invitation, journal.origin);
    const envelope = JSON.parse(await this.transport.request(origin, path, 'POST', JSON.stringify(body))) as XopcSignedEnvelope;
    const result = JSON.parse(await this.crypto.verify(journal.invitation.gatewayPublicKey, envelope)) as XopcPairingResponse;
    if (!result.gateway || !result.request || result.gateway.id !== journal.invitation.gatewayId
      || result.nonce !== body.nonce || result.request.requestId !== journal.requestId
      || typeof result.request.status !== 'string') throw new Error('GATEWAY_IDENTITY_MISMATCH');
    return result;
  }

  async cancelPairing(): Promise<void> {
    if (this.changing && !this.pairingTask) throw new Error('GATEWAY_OPERATION_BUSY');
    this.generation++;
    if (this.pairingTask) { try { await this.pairingTask; } catch (_) { /* Cancellation is expected. */ } }
    const saved = await this.store.read('pairing');
    if (saved) {
      await this.pairingRequest(JSON.parse(saved) as XopcPairingJournal, 'cancel');
      await this.store.remove('pairing');
    }
  }

  async verifyRoute(profile: XopcProfile, origin: string): Promise<void> {
    const cacheKey = profile.gatewayId + ':' + origin;
    if ((this.verifiedUntil.get(cacheKey) ?? 0) > Date.now()) return;
    const body: XopcNonceBody = { nonce: await this.crypto.nonce() };
    const envelope = JSON.parse(await this.transport.request(origin, '/api/gateway-identity/challenge', 'POST', JSON.stringify(body))) as XopcSignedEnvelope;
    const proof = JSON.parse(await this.crypto.verify(profile.gatewayPublicKey, envelope)) as XopcIdentityProof;
    const serverTime = proof.serverTime ?? Date.now();
    if (proof.purpose !== 'gateway-route-v1' || proof.gatewayId !== profile.gatewayId || proof.nonce !== body.nonce
      || !(proof.expiresAt > serverTime) || proof.expiresAt > serverTime + 60000) throw new Error('GATEWAY_IDENTITY_MISMATCH');
    this.clockOffsetMs = serverTime - Date.now();
    this.verifiedUntil.set(cacheKey, Date.now() + 30000);
  }

  async accessToken(): Promise<string> {
    if (this.changing) throw new Error('GATEWAY_OPERATION_BUSY');
    if (this.tokens && this.tokens.accessTokenExpiresAt > Date.now() + this.clockOffsetMs + 30000) return this.tokens.accessToken;
    if (this.refreshTask) return this.refreshTask;
    this.refreshTask = this.refresh();
    try { return await this.refreshTask; } finally { this.refreshTask = undefined; }
  }

  private async refresh(): Promise<string> {
    const profile = this.profile;
    const generation = this.generation;
    if (!profile) throw new Error('NOT_PAIRED');
    const refreshKey = gatewayCredentialKey(profile.gatewayId, 'refresh');
    const attemptKey = gatewayCredentialKey(profile.gatewayId, 'refresh-attempt');
    const refreshToken = await this.store.read(refreshKey);
    if (!refreshToken) throw new Error('DEVICE_CREDENTIALS_MISSING');
    const saved = await this.store.read(attemptKey);
    let attempt: XopcRefreshAttempt;
    if (saved && (JSON.parse(saved) as XopcRefreshAttempt).refreshToken === refreshToken) {
      attempt = JSON.parse(saved) as XopcRefreshAttempt;
    } else {
      attempt = { refreshToken, nextRefreshToken: await this.crypto.refreshToken(), requestId: this.crypto.uuid() };
      await this.store.write(attemptKey, JSON.stringify(attempt));
    }
    const routes = profile.routes.slice().sort((left: XopcRoute, right: XopcRoute): number =>
      (left.id === profile.activeRouteId ? -1 : 0) - (right.id === profile.activeRouteId ? -1 : 0));
    for (const route of routes) {
      try {
        const origin = await this.resolveRoute(route);
        await this.verifyRoute(profile, origin);
        const body: XopcRefreshBody = {
          refreshToken, nextRefreshToken: attempt.nextRefreshToken, requestId: attempt.requestId,
          timestamp: Date.now() + this.clockOffsetMs, nonce: await this.crypto.nonce(), signature: '', requestProofVersion: 1
        };
        body.signature = await this.crypto.sign('xopc-device-refresh-v2\n' + refreshToken.slice(8).split('_')[0] + '\n'
          + body.timestamp + '\n' + body.nonce + '\n' + attempt.requestId + '\n' + attempt.nextRefreshToken + '\nrequest-proof:1');
        this.assertGeneration(generation);
        const envelope = JSON.parse(await this.transport.request(origin, '/api/device-auth/refresh', 'POST', JSON.stringify(body))) as XopcSignedEnvelope;
        const proof = JSON.parse(await this.crypto.verify(profile.gatewayPublicKey, envelope)) as XopcRefreshProof;
        if (proof.purpose !== 'device-refresh-v3' || proof.gatewayId !== profile.gatewayId || proof.nonce !== body.nonce
          || proof.requestId !== body.requestId || !(proof.expiresAt > Date.now() + this.clockOffsetMs) || proof.expiresAt > Date.now() + this.clockOffsetMs + 60000
          || !proof.tokens || !proof.tokens.accessToken || proof.tokens.refreshToken !== attempt.nextRefreshToken
          || !(proof.tokens.accessTokenExpiresAt > Date.now() + this.clockOffsetMs) || !(proof.tokens.refreshTokenExpiresAt > Date.now() + this.clockOffsetMs)) throw new Error('GATEWAY_IDENTITY_MISMATCH');
        this.assertGeneration(generation);
        await this.store.write(refreshKey, proof.tokens.refreshToken);
        await this.store.remove(attemptKey);
        this.assertGeneration(generation);
        if (proof.requestProofVersion !== 1) throw new Error('GATEWAY_IDENTITY_MISMATCH');
        this.bindRequestProof(proof.tokens.accessToken, profile, origin);
        this.tokens = proof.tokens;
        profile.activeRouteId = route.id;
        return this.tokens.accessToken;
      } catch (error) {
        this.assertGeneration(generation);
        if (error instanceof XopcHttpError && [401, 403].includes(error.status)) throw new Error('DEVICE_AUTH_DENIED');
      }
    }
    throw new Error('NO_VERIFIED_ROUTE');
  }

  private activeRouteUrl(): string {
    const profile = this.profile;
    if (!profile) throw new Error('NOT_PAIRED');
    const route = profile.routes.find((item: XopcRoute): boolean => item.id === profile.activeRouteId) ?? profile.routes[0];
    return route.url;
  }

  activeOrigin(): string {
    const profile = this.profile;
    if (!profile) throw new Error('NOT_PAIRED');
    const route = profile.routes.find((item): boolean => item.id === profile.activeRouteId) ?? profile.routes[0];
    if (!route.p2pLink) return route.url;
    const proxy = xopcLinkTransport.peerProxy(route.p2pLink.endpointId);
    if (!proxy) throw new Error('XOPC_LINK_NOT_STARTED');
    return proxy.localBaseUrl;
  }

  async transferAuth(): Promise<XopcTransferAuth> {
    const generation = this.generation;
    const token = await this.accessToken();
    this.assertGeneration(generation);
    const profile = this.profile;
    if (!profile) throw new Error('NOT_PAIRED');
    const routes = profile.routes.slice().sort((left: XopcRoute, right: XopcRoute): number =>
      (left.id === profile.activeRouteId ? -1 : 0) - (right.id === profile.activeRouteId ? -1 : 0));
    let lastError: Error = new Error('NO_VERIFIED_ROUTE');
    for (const route of routes) {
      try {
        const origin = await this.resolveRoute(route);
        await this.verifyRoute(profile, origin);
        this.assertGeneration(generation);
        this.bindRequestProof(token, profile, origin);
        profile.activeRouteId = route.id;
        return { origin, token };
      } catch (error) {
        this.assertGeneration(generation);
        lastError = error as Error;
        if (error instanceof XopcHttpError && error.status < 500) throw lastError;
      }
    }
    throw lastError;
  }

  async request(path: string, method: string = 'GET', body: string = '', idempotencyKey: string = ''): Promise<string> {
    const generation = this.generation;
    let token = await this.accessToken();
    this.assertGeneration(generation);
    const profile = this.profile;
    if (!profile) throw new Error('NOT_PAIRED');
    const routes = profile.routes.slice().sort((left, right): number =>
      (left.id === profile.activeRouteId ? -1 : 0) - (right.id === profile.activeRouteId ? -1 : 0));
    let lastError: Error = new Error('NO_VERIFIED_ROUTE');
    for (const route of routes) {
      let sent = false;
      try {
        const origin = await this.resolveRoute(route);
        await this.verifyRoute(profile, origin);
        this.assertGeneration(generation);
        this.bindRequestProof(token, profile, origin);
        let result: string;
        sent = true;
        try { result = await this.transport.request(origin, path, method, body, token, idempotencyKey); }
        catch (error) {
          this.assertGeneration(generation);
          if (!(error instanceof XopcHttpError) || error.status !== 401) throw error as Error;
          this.tokens = undefined; token = await this.accessToken();
          this.assertGeneration(generation);
          const retryOrigin = await this.resolveRoute(route);
          await this.verifyRoute(profile, retryOrigin);
          this.assertGeneration(generation);
          this.bindRequestProof(token, profile, retryOrigin);
          result = await this.transport.request(retryOrigin, path, method, body, token, idempotencyKey);
        }
        this.assertGeneration(generation);
        profile.activeRouteId = route.id;
        return result;
      } catch (error) {
        this.assertGeneration(generation);
        lastError = error as Error;
        // Never replay an ambiguous mutation on another route once sent; pre-send route failures may fall back.
        if ((sent && method !== 'GET') || (error instanceof XopcHttpError && error.status < 500)) throw lastError;
      }
    }
    throw lastError;
  }

  async disconnect(): Promise<void> {
    this.generation++;
    if (this.pairingTask) { try { await this.pairingTask; } catch (_) {} }
    if (this.refreshTask) { try { await this.refreshTask; } catch (_) { /* In-flight auth is superseded. */ } }
    if (this.p2pKeyTask) { try { await this.p2pKeyTask; } catch (_) {} }
    this.tokens = undefined; this.profile = undefined; this.verifiedUntil.clear();
    await xopcLinkTransport.close();
    for (const profile of this.profiles.list()) {
      await chatHistoryCache.remove(profile.gatewayId);
      await chatModelCache.remove(profile.gatewayId);
      await chatSessionCache.remove(profile.gatewayId);
      await this.profiles.remove(profile.gatewayId);
    }
    await this.store.remove('profile'); await this.store.remove('refresh'); await this.store.remove('refresh-attempt');
    await this.store.remove('pairing'); await this.store.remove('xopc-link-key'); await this.crypto.clearKey();
  }
}

export const gatewaySession: XopcGatewaySession = new XopcGatewaySession();
