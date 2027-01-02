import { registerCloudConnectionAuth, registerRequestProof, unregisterCloudConnectionAuth } from './requestProof';
import { mergeClientMetadataHeaders } from '../common/appInfo';
import {
  CLOUD_CLIENT_KIND,
  cloudProfileGatewayId,
  cloudRuntimeStatus,
  DEFAULT_CLOUD_ORIGIN,
  isCloudInviteRequiredError,
  isCloudProfile,
  isCloudWakingError,
  isInsufficientCreditsError,
  XopcCloudAuthClient,
  XopcCloudAuthError,
  XopcCloudBootstrap,
  XopcCloudCompanionDevice,
  XopcCloudTokens,
} from './cloudAuth';
import { isNonGatewayAuth401, secureOrigin } from '../common/protocol';
import { XopcDeviceCrypto } from './deviceCrypto';
import { chatHistoryCache } from './chatHistoryCache';
import { chatModelCache } from './chatModelCache';
import { chatSessionCache } from './chatSessionCache';
import { newSessionPreferences } from './newSessionPreferences';
import { XopcSecureStore } from './secureStore';
import { XopcTransport, XopcHttpError } from './transport';
import { XopcTransferAuth } from '../model/files';
import { XopcGatewayProfiles, gatewayCredentialKey } from './gatewayProfiles';
import { formatMobilePairingInvitation, formatMobilePairingInvitationV5, makeP2pRoute, pairingProof, readMobilePairingInvitation, validateRoutes } from '../common/protocol';
import { xopcLinkTransport } from './xopcLinkNative';
import { XopcLinkPathSnapshot, XopcLinkStartResult } from './xopcLinkTransport';
import { P2P_STABILITY_PROBE_INTERVAL_MS, xopcNetBridge } from './xopcNetBridge';
import {
  XopcInvitation, XopcP2pLinkInvitation, XopcDevice, XopcPairingBody, XopcPairingJournal, XopcPairingResponse, XopcProfile, XopcGatewayProbe,
  XopcSignedEnvelope, XopcProbeBody, XopcProbeProof, XopcRefreshAttempt, XopcRefreshBody, XopcRoute,
  XopcRefreshProof, XopcNonceBody, XopcIdentityProof, XopcTokens, XopcNetworkEnvironment
} from '../model/gateway';

export const HAPPY_EYEBALLS_FALLBACK_DELAY_MS: number = 1800;
export const HAPPY_EYEBALLS_WIFI_DELAY_MS: number = 1500;
export const HAPPY_EYEBALLS_CELLULAR_DELAY_MS: number = 700;
const RECOVERY_FALLBACK_DELAY_MS: number = 350;
const PROACTIVE_ROUTE_SWITCH_COOLDOWN_MS: number = 10000;
const P2P_BOOTSTRAP_UNAVAILABLE_COOLDOWN_MS: number = 6 * 3600 * 1000;
const P2P_BOOTSTRAP_TRANSIENT_COOLDOWN_MS: number = 15 * 60 * 1000;
export const CLOUD_WAKE_BACKOFF_MS: number[] = [600, 1000, 1500, 2000, 2500, 3000, 3000, 3500, 4000, 4000];

// Refresh tokens rotate one-shot; any two sessions of the same Gateway (active + isolated probe/activation
// candidates) must never present the same token concurrently, or the Gateway revokes the device.
const refreshLocks: Map<string, Promise<void>> = new Map<string, Promise<void>>();
const probeTasks: Map<string, Promise<XopcGatewayProbe>> = new Map<string, Promise<XopcGatewayProbe>>();

async function withRefreshLock<T>(gatewayId: string, job: () => Promise<T>): Promise<T> {
  const previous = refreshLocks.get(gatewayId) ?? Promise.resolve();
  let release: () => void = (): void => {};
  const gate = new Promise<void>((resolve: () => void): void => { release = resolve; });
  const tail = previous.then((): Promise<void> => gate);
  refreshLocks.set(gatewayId, tail);
  try {
    await previous;
    return await job();
  } finally {
    release();
    if (refreshLocks.get(gatewayId) === tail) refreshLocks.delete(gatewayId);
  }
}

interface XopcStatusPayload { status: string; version?: string; }
interface XopcRefreshCandidate { route: XopcRoute; origin: string; tokens: XopcTokens; }
interface XopcRequestCandidate { route: XopcRoute; origin: string; result: string; }
interface XopcSendState { sent: boolean; }
interface XopcP2pBootstrapReply {
  ok?: boolean;
  available?: boolean;
  signedPayload?: string;
  signature?: string;
}
interface XopcP2pBootstrapPayload {
  purpose?: string;
  gatewayId?: string;
  deviceId?: string;
  gatewayEndpointId?: string;
  relayUrls?: string[];
  discoveryUrl?: string | null;
  directAddrs?: string[];
  issuedAt?: number;
}

function raceStaggered<T>(
  primary: (isCancelled: () => boolean) => Promise<T>,
  fallback: (isCancelled: () => boolean) => Promise<T>,
  delayMs: number,
  isFatal: (error: Error) => boolean
): Promise<T> {
  return new Promise<T>((resolve: (value: T) => void, reject: (reason: Error) => void): void => {
    let settled = false;
    let fallbackStarted = false;
    let primaryFailed = false;
    let fallbackFailed = false;
    let lastError: Error = new Error('NO_VERIFIED_ROUTE');
    let timer: number = -1;

    const isCancelled = (): boolean => settled;

    const clearTimer = (): void => {
      if (timer !== -1) {
        clearTimeout(timer);
        timer = -1;
      }
    };

    const finishResolve = (value: T): void => {
      if (settled) return;
      settled = true;
      clearTimer();
      resolve(value);
    };

    const finishReject = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimer();
      reject(error);
    };

    const startFallback = (): void => {
      if (settled || fallbackStarted) return;
      fallbackStarted = true;
      clearTimer();
      fallback(isCancelled).then((value: T): void => {
        finishResolve(value);
      }).catch((error: Error): void => {
        if (settled) return;
        if (isFatal(error)) {
          finishReject(error);
          return;
        }
        fallbackFailed = true;
        lastError = error;
        if (primaryFailed) {
          finishReject(lastError);
        }
      });
    };

    timer = setTimeout((): void => {
      timer = -1;
      startFallback();
    }, delayMs);

    primary(isCancelled).then((value: T): void => {
      finishResolve(value);
    }).catch((error: Error): void => {
      if (settled) return;
      if (isFatal(error)) {
        finishReject(error);
        return;
      }
      primaryFailed = true;
      lastError = error;
      if (!fallbackStarted) {
        startFallback();
      } else if (fallbackFailed) {
        finishReject(lastError);
      }
    });
  });
}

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
  private networkEnvironment: XopcNetworkEnvironment = 'other';
  private lastProactiveEvaluationMs: number = 0;
  private lastCloudPrewarmAtMs: number = 0;
  private lastP2pBootstrapAttemptMs: Map<string, number> = new Map<string, number>();
  private lastP2pBootstrapUnavailableMs: Map<string, number> = new Map<string, number>();
  private evaluatingBestRoute: boolean = false;
  readonly cloudAuth: XopcCloudAuthClient;
  private cloudWakeDelaysMs: number[];

  updateNetworkEnvironment(environment: XopcNetworkEnvironment): void {
    this.networkEnvironment = environment;
  }

  currentNetworkEnvironment(): XopcNetworkEnvironment {
    return this.networkEnvironment;
  }

  private effectiveHappyEyeballsDelayMs(): number {
    if (this.networkEnvironment === 'cellular') return HAPPY_EYEBALLS_CELLULAR_DELAY_MS;
    if (this.networkEnvironment === 'wifi') return HAPPY_EYEBALLS_WIFI_DELAY_MS;
    return HAPPY_EYEBALLS_WIFI_DELAY_MS;
  }

  private orderRoutesForAutoSelection(profile: XopcProfile): XopcRoute[] {
    if (!profile.pinnedRoute) {
      const p2p = profile.routes.find((item: XopcRoute): boolean => item.kind === 'p2p' || item.p2pLink !== undefined);
      if (p2p) {
        return [p2p, ...profile.routes.filter((item: XopcRoute): boolean => item.id !== p2p.id)];
      }
    }
    return profile.routes.slice().sort((left: XopcRoute, right: XopcRoute): number =>
      (left.id === profile.activeRouteId ? -1 : 0) - (right.id === profile.activeRouteId ? -1 : 0));
  }

  async evaluateBestRoute(environment: XopcNetworkEnvironment = this.networkEnvironment, forceFailover: boolean = false): Promise<boolean> {
    this.networkEnvironment = environment;
    if (environment === 'offline' || this.changing || this.switching || this.pairingTask || this.evaluatingBestRoute) {
      return false;
    }
    const current = this.profile;
    if (!current || current.routes.length < 2) return false;
    if (!forceFailover) {
      if (current.pinnedRoute) return false;
      const now = Date.now();
      if (now - this.lastProactiveEvaluationMs < PROACTIVE_ROUTE_SWITCH_COOLDOWN_MS) return false;
      this.lastProactiveEvaluationMs = now;
    }
    this.evaluatingBestRoute = true;
    const generation = this.generation;
    const previousRouteId = current.activeRouteId;
    try {
      const p2pRoute = current.routes.find((item: XopcRoute): boolean => item.kind === 'p2p' || item.p2pLink !== undefined);
      if (!forceFailover && p2pRoute && p2pRoute.p2pLink) {
        const token = await this.accessToken();
        this.assertGeneration(generation);
        if (previousRouteId === p2pRoute.id) {
          // Currently on P2P: stay on P2P if healthy; otherwise fall through to Happy Eyeballs failover.
          try {
            const origin = await this.resolveRoute(p2pRoute);
            await this.verifyRoute(current, origin);
            this.bindRequestProof(token, current, origin);
            await this.transport.request(origin, '/api/health', 'GET', '', token);
            return false;
          } catch (_) {
            xopcNetBridge.recordP2pFallback();
            // Fall through to failover below.
          }
        } else {
          // Respect anti-flapping cooldown before probing P2P again.
          if (xopcNetBridge.p2pFlapCooldownRemainingMs() > 0) return false;
          // Stability-gated make-before-break evaluation: require 2 consecutive clean P2P probes
          // separated by the stability interval (overlapping with cellular hole-punch observation)
          // and verify steady P2P RTT is competitive with the active HTTPS route before promoting.
          try {
            const probe1Start = Date.now();
            const origin1 = await this.resolveRoute(p2pRoute);
            await this.verifyRoute(current, origin1);
            this.bindRequestProof(token, current, origin1);
            await this.transport.request(origin1, '/api/health', 'GET', '', token);
            const rtt1 = Math.max(1, Date.now() - probe1Start);
            xopcNetBridge.recordRouteOutcome(p2pRoute.id, rtt1, false);

            const isDirectKind = (snap: XopcLinkPathSnapshot | null): boolean =>
              snap !== null && (
                snap.selectedKind === 'direct_lan'
                || snap.selectedKind === 'direct_ipv6'
                || snap.selectedKind === 'direct_ipv4'
              );
            const observeStart = Date.now();
            let snap = await xopcLinkTransport.peerPath(p2pRoute.p2pLink.endpointId);
            let isDirect = isDirectKind(snap);
            if (environment !== 'wifi' && !isDirect) {
              const windowMs = xopcNetBridge.p2pObservationWindowMs(environment);
              const deadline = observeStart + windowMs;
              while (!isDirect && Date.now() < deadline) {
                await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 400); });
                this.assertGeneration(generation);
                snap = await xopcLinkTransport.peerPath(p2pRoute.p2pLink.endpointId);
                isDirect = isDirectKind(snap);
              }
            }
            if (environment !== 'wifi' && !isDirect) {
              return false;
            }
            const remainingStabilityMs = P2P_STABILITY_PROBE_INTERVAL_MS - (Date.now() - observeStart);
            if (remainingStabilityMs > 0) {
              await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, remainingStabilityMs); });
              this.assertGeneration(generation);
            }

            const probe2Start = Date.now();
            const origin2 = await this.resolveRoute(p2pRoute);
            await this.verifyRoute(current, origin2);
            this.bindRequestProof(token, current, origin2);
            await this.transport.request(origin2, '/api/health', 'GET', '', token);
            const rtt2 = Math.max(1, Date.now() - probe2Start);
            xopcNetBridge.recordRouteOutcome(p2pRoute.id, rtt2, false);

            const finalSnap = await xopcLinkTransport.peerPath(p2pRoute.p2pLink.endpointId) ?? snap;
            const decision = xopcNetBridge.evaluateP2pUpgradeGate(
              p2pRoute.id,
              finalSnap?.selectedKind,
              [rtt1, rtt2],
              environment,
              previousRouteId,
            );
            if (decision.allowed) {
              const updated = await this.profiles.setActiveRoute(current.gatewayId, p2pRoute.id, false);
              if (generation === this.generation) this.profile = updated;
              return true;
            }
            return false;
          } catch (_) {
            xopcNetBridge.recordRouteOutcome(p2pRoute.id, undefined, true);
            return false;
          }
        }
      }

      await this.recoverRoute(environment);
      this.assertGeneration(generation);
      return this.profile?.activeRouteId !== previousRouteId;
    } catch (_) {
      return false;
    } finally {
      this.evaluatingBestRoute = false;
    }
  }

  async recoverRoute(environment: XopcNetworkEnvironment): Promise<string> {
    const winner = await this.recoverRouteWithCandidate(environment, RECOVERY_FALLBACK_DELAY_MS);
    return winner.result;
  }

  async recoverRouteWithCandidate(
    environment: XopcNetworkEnvironment,
    fallbackDelayMs?: number,
  ): Promise<XopcRequestCandidate> {
    this.networkEnvironment = environment;
    const generation = this.generation;
    const previousRouteId = this.profile?.activeRouteId;
    const p2pRoute = this.profile?.routes.find((item: XopcRoute): boolean => item.kind === 'p2p' || item.p2pLink !== undefined);
    let effectiveDelay = fallbackDelayMs;
    if (effectiveDelay === undefined && p2pRoute?.p2pLink) {
      const p2pWarm = xopcLinkTransport.isPeerWarm(p2pRoute.p2pLink.endpointId);
      effectiveDelay = xopcNetBridge.realtimeStaggerMs(p2pRoute.id, p2pWarm, false);
    }
    const winner = await this.requestWithOrigin('/api/health', 'GET', '', '', undefined, effectiveDelay);
    this.assertGeneration(generation);
    const current = this.profile;
    if (current && current.activeRouteId === winner.route.id && previousRouteId !== winner.route.id) {
      const updated = await this.profiles.setActiveRoute(current.gatewayId, winner.route.id, false);
      this.assertGeneration(generation);
      if (this.profile === current && current.activeRouteId === winner.route.id) this.profile = updated;
    }
    return winner;
  }

  async requestOnRoute(
    route: XopcRoute,
    path: string,
    method: string,
    body: string,
    idempotencyKey: string = '',
    extraHeaders?: Record<string, string>,
  ): Promise<XopcRequestCandidate> {
    const generation = this.generation;
    const token = await this.accessToken();
    this.assertGeneration(generation);
    const profile = this.profile;
    if (!profile) throw new Error('NOT_PAIRED');
    const sendState: XopcSendState = { sent: false };
    const winner = await this.attemptRequestRoute(
      profile, route, path, method, body, token, idempotencyKey, generation, sendState, (): boolean => false, extraHeaders
    );
    this.assertGeneration(generation);
    return winner;
  }

  constructor(store: XopcSecureStore = new XopcSecureStore(), crypto: XopcDeviceCrypto = new XopcDeviceCrypto(),
    transport: XopcTransport = new XopcTransport(),
    cloudAuth: XopcCloudAuthClient = new XopcCloudAuthClient(),
    cloudWakeDelaysMs: number[] = CLOUD_WAKE_BACKOFF_MS) {
    this.store = store; this.crypto = crypto; this.transport = transport;
    this.cloudAuth = cloudAuth;
    this.cloudWakeDelaysMs = cloudWakeDelaysMs;
    this.profiles = new XopcGatewayProfiles(store);
  }

  private cloudOriginFor(profile: XopcProfile): string {
    const active = profile.routes.find((route: XopcRoute): boolean => route.id === profile.activeRouteId) ?? profile.routes[0];
    return secureOrigin(active?.url ?? DEFAULT_CLOUD_ORIGIN);
  }

  private withCloudHeaders(_profile: XopcProfile, extraHeaders?: Record<string, string>): Record<string, string> {
    return mergeClientMetadataHeaders(extraHeaders);
  }

  private async executeCloudAwareRequest(
    profile: XopcProfile,
    generation: number,
    call: () => Promise<string>,
  ): Promise<string> {
    if (!isCloudProfile(profile)) return call();
    let attempt = 0;
    while (true) {
      try {
        const res = await call();
        cloudRuntimeStatus.clearWaking();
        cloudRuntimeStatus.clearInsufficientCredits();
        return res;
      } catch (error) {
        this.assertGeneration(generation);
        if (error instanceof XopcHttpError) {
          if (isInsufficientCreditsError(error.status, error.body)) {
            cloudRuntimeStatus.markInsufficientCredits();
            throw error;
          }
          if (isCloudInviteRequiredError(error.status, error.body)) {
            cloudRuntimeStatus.markInviteRequired(error.body.toLowerCase().includes('access_revoked'));
            throw error;
          }
          if (isCloudWakingError(error.status, error.body) && attempt < this.cloudWakeDelaysMs.length) {
            cloudRuntimeStatus.markWaking();
            const delayMs = this.cloudWakeDelaysMs[attempt++];
            if (delayMs > 0) {
              await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, delayMs); });
            }
            this.assertGeneration(generation);
            continue;
          }
        }
        throw error as Error;
      }
    }
  }

  async startCloudSocialSignIn(
    provider: string,
    origin: string = DEFAULT_CLOUD_ORIGIN,
  ): Promise<string> {
    const state = await this.crypto.nonce(24);
    const codeVerifier = await this.crypto.nonce(32);
    const req = this.cloudAuth.createSocialSignInRequest(provider, state, codeVerifier, undefined, origin);
    const pending = JSON.stringify({
      provider: req.provider,
      state: req.state,
      codeVerifier: req.codeVerifier,
      redirectUri: req.redirectUri,
      origin: secureOrigin(origin),
      createdAtMs: Date.now(),
    });
    await this.store.write('cloud.pending_social_oauth', pending);
    return req.authorizeUrl;
  }

  async completeCloudSocialSignIn(
    providerHint: string,
    callbackUri: string,
    deviceName: string = 'HarmonyOS',
  ): Promise<XopcCloudTokens> {
    const raw = await this.store.read('cloud.pending_social_oauth');
    await this.store.remove('cloud.pending_social_oauth');
    let pending: Record<string, Object> | undefined;
    if (raw) {
      try { pending = JSON.parse(raw) as Record<string, Object>; } catch (_) { pending = undefined; }
    }
    const createdAt = typeof pending?.['createdAtMs'] === 'number' ? (pending['createdAtMs'] as number) : 0;
    const isFresh = createdAt > 0 && Date.now() - createdAt <= 10 * 60 * 1000;
    const storedProvider = isFresh && typeof pending?.['provider'] === 'string' ? (pending['provider'] as string).trim() : '';
    const expectedState = isFresh && typeof pending?.['state'] === 'string' ? (pending['state'] as string).trim() : '';
    if (!isFresh || !storedProvider || !expectedState) {
      throw new XopcCloudAuthError(400, 'STATE_EXPIRED', 'OAuth sign-in session expired or missing');
    }
    const provider = storedProvider;
    const codeVerifier = typeof pending?.['codeVerifier'] === 'string' ? (pending['codeVerifier'] as string) : undefined;
    const redirectUri = typeof pending?.['redirectUri'] === 'string' ? (pending['redirectUri'] as string) : undefined;
    const origin = typeof pending?.['origin'] === 'string' ? (pending['origin'] as string) : DEFAULT_CLOUD_ORIGIN;
    return this.cloudAuth.completeSocialSignIn(
      provider,
      callbackUri,
      deviceName,
      origin,
      expectedState,
      codeVerifier,
      redirectUri,
    );
  }

  async activateCloudSession(
    tokens: XopcCloudTokens,
    email: string,
    origin: string = DEFAULT_CLOUD_ORIGIN,
    displayName?: string,
  ): Promise<XopcProfile> {
    if (this.changing || this.switching || this.pairingTask) throw new Error('GATEWAY_OPERATION_BUSY');
    this.changing = true;
    const generation = ++this.generation;
    try {
      if (this.refreshTask) { try { await this.refreshTask; } catch (_) {} }
      this.assertGeneration(generation);
      const normalizedOrigin = secureOrigin(origin);
      const gatewayId = cloudProfileGatewayId(normalizedOrigin);
      const normalizedEmail = email.trim().toLowerCase();
      const name = (displayName ?? tokens.displayName ?? '').trim() || 'XOPC Cloud';
      const route: XopcRoute = { id: 'cloud', kind: 'cloud', url: normalizedOrigin };
      const profile: XopcProfile = {
        gatewayId,
        name,
        gatewayPublicKey: '',
        deviceId: 'cloud-harmony',
        routes: [route],
        activeRouteId: route.id,
        kind: 'cloud',
        cloudEmail: normalizedEmail,
      };
      await this.store.write(gatewayCredentialKey(gatewayId, 'access'), tokens.accessToken);
      await this.store.write(gatewayCredentialKey(gatewayId, 'access-exp'), tokens.accessTokenExpiresAt.toString());
      await this.store.write(gatewayCredentialKey(gatewayId, 'refresh'), tokens.refreshToken);
      await this.profiles.save(profile);
      this.assertGeneration(generation);
      this.profile = profile;
      this.tokens = {
        accessToken: tokens.accessToken,
        accessTokenExpiresAt: tokens.accessTokenExpiresAt,
        refreshToken: tokens.refreshToken,
        refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
      };
      this.verifiedUntil.clear();
      registerCloudConnectionAuth(normalizedOrigin, tokens.accessToken);
      cloudRuntimeStatus.reset();
      cloudRuntimeStatus.setIdentity(normalizedEmail, (displayName ?? tokens.displayName ?? '').trim());
      if (tokens.bootstrap) {
        // Server already computed bootstrap and fired async prewarm when eligible.
        cloudRuntimeStatus.updateBootstrap(tokens.bootstrap);
      } else {
        let accessAllowed = true;
        try {
          const boot = await this.cloudAuth.bootstrap(tokens.accessToken, normalizedOrigin);
          cloudRuntimeStatus.updateBootstrap(boot);
          accessAllowed = boot.accessAllowed !== false;
        } catch (_) {
          // Non-fatal: keep going if bootstrap temporarily fails
        }
        if (accessAllowed) {
          void this.cloudAuth.prewarm(tokens.accessToken, normalizedOrigin);
        }
      }
      return profile;
    } finally {
      this.changing = false;
    }
  }

  private storedCloudProfile(): XopcProfile | undefined {
    if (this.profile && isCloudProfile(this.profile)) return this.profile;
    return this.profiles.list().find((item: XopcProfile): boolean => isCloudProfile(item));
  }

  private async cloudBearerFor(
    target: XopcProfile,
    forceRefresh: boolean = false,
    failedBearer: string = ''
  ): Promise<string> {
    const isActive = this.profile?.gatewayId === target.gatewayId;
    if (isActive) {
      if (forceRefresh) {
        await withRefreshLock(target.gatewayId, async (): Promise<void> => {
          const accessKey = gatewayCredentialKey(target.gatewayId, 'access');
          const storedAccess = await this.store.read(accessKey);
          if (!failedBearer || this.tokens?.accessToken === failedBearer) {
            this.tokens = undefined;
          }
          if (!failedBearer || storedAccess === failedBearer) {
            await this.store.remove(accessKey);
            await this.store.remove(gatewayCredentialKey(target.gatewayId, 'access-exp'));
          }
        });
      }
      return this.accessToken();
    }
    const origin = this.cloudOriginFor(target);
    const accessKey = gatewayCredentialKey(target.gatewayId, 'access');
    const accessExpKey = gatewayCredentialKey(target.gatewayId, 'access-exp');
    if (!forceRefresh) {
      const savedAccess = await this.store.read(accessKey);
      const savedExp = Number(await this.store.read(accessExpKey) ?? '0');
      if (savedAccess && (savedExp === 0 || savedExp > Date.now() + 60000)) {
        return savedAccess;
      }
    }
    return withRefreshLock(target.gatewayId, async (): Promise<string> => {
      const savedAccess = await this.store.read(accessKey);
      const savedExp = Number(await this.store.read(accessExpKey) ?? '0');
      const freshEnough = !!savedAccess && (savedExp === 0 || savedExp > Date.now() + 30000);
      if (freshEnough && (!forceRefresh || (failedBearer !== '' && savedAccess !== failedBearer))) {
        return savedAccess;
      }
      const refreshKey = gatewayCredentialKey(target.gatewayId, 'refresh');
      const savedRefresh = await this.store.read(refreshKey);
      if (!savedRefresh) throw new Error('DEVICE_CREDENTIALS_MISSING');
      try {
        const refreshed = await this.cloudAuth.refresh(savedRefresh, origin);
        await this.store.write(accessKey, refreshed.accessToken);
        await this.store.write(accessExpKey, refreshed.accessTokenExpiresAt.toString());
        await this.store.write(refreshKey, refreshed.refreshToken);
        return refreshed.accessToken;
      } catch (error) {
        if (error instanceof XopcCloudAuthError && [401, 403].includes(error.status)) {
          throw new Error('DEVICE_AUTH_DENIED');
        }
        throw error as Error;
      }
    });
  }

  private async withStoredCloudBearer<T>(target: XopcProfile, run: (origin: string, bearer: string) => Promise<T>): Promise<T> {
    const origin = this.cloudOriginFor(target);
    const bearer = await this.cloudBearerFor(target, false);
    try {
      return await run(origin, bearer);
    } catch (error) {
      if (!(error instanceof XopcCloudAuthError) || error.status !== 401) throw error as Error;
      const refreshed = await this.cloudBearerFor(target, true, bearer);
      try {
        return await run(origin, refreshed);
      } catch (retryError) {
        if (retryError instanceof XopcCloudAuthError && [401, 403].includes(retryError.status)) {
          throw new Error('DEVICE_AUTH_DENIED');
        }
        throw retryError as Error;
      }
    }
  }

  async refreshCloudBootstrap(): Promise<XopcCloudBootstrap | null> {
    const target = this.storedCloudProfile();
    if (!target) return null;
    const boot = await this.withStoredCloudBearer(target, async (origin: string, bearer: string): Promise<XopcCloudBootstrap> => {
      return await this.cloudAuth.bootstrap(bearer, origin);
    });
    cloudRuntimeStatus.updateBootstrap(boot);
    return boot;
  }

  async fetchCloudCompanionDevices(): Promise<XopcCloudCompanionDevice[]> {
    const target = this.storedCloudProfile();
    if (!target) return [];
    return await this.withStoredCloudBearer(target, async (origin: string, bearer: string): Promise<XopcCloudCompanionDevice[]> => {
      return await this.cloudAuth.fetchCompanionDevices(bearer, origin);
    });
  }

  async setCloudCompanionPaused(deviceId: string, paused: boolean): Promise<void> {
    const target = this.storedCloudProfile();
    if (!target) throw new Error('NOT_CLOUD_PROFILE');
    await this.withStoredCloudBearer(target, async (origin: string, bearer: string): Promise<void> => {
      await this.cloudAuth.setCompanionPaused(bearer, deviceId, paused, origin);
    });
  }

  isCloudInviteRequired(): boolean {
    return isCloudProfile(this.profile) && cloudRuntimeStatus.inviteRequired;
  }

  async redeemCloudInvite(code: string): Promise<XopcCloudBootstrap | null> {
    const target = this.storedCloudProfile();
    if (!target) throw new Error('NOT_CLOUD_PROFILE');
    await this.withStoredCloudBearer(target, async (origin: string, bearer: string): Promise<void> => {
      await this.cloudAuth.redeemInviteCode(bearer, code, origin);
    });
    cloudRuntimeStatus.clearInviteRequired();
    const boot = await this.refreshCloudBootstrap();
    if (boot?.accessAllowed !== false && this.profile?.gatewayId === target.gatewayId) {
      await this.cloudAuth.prewarm(await this.cloudBearerFor(target, false), this.cloudOriginFor(target));
    }
    return boot;
  }

  async joinCloudWaitlist(note: string = ''): Promise<XopcCloudBootstrap | null> {
    const target = this.storedCloudProfile();
    if (!target) throw new Error('NOT_CLOUD_PROFILE');
    await this.withStoredCloudBearer(target, async (origin: string, bearer: string): Promise<void> => {
      await this.cloudAuth.joinWaitlist(bearer, note, origin);
    });
    return this.refreshCloudBootstrap();
  }

  async deleteCloudAccount(gatewayId: string): Promise<void> {
    const target = this.profiles.list().find((item: XopcProfile): boolean => item.gatewayId === gatewayId);
    if (!target) throw new Error('NOT_PAIRED');
    if (!isCloudProfile(target)) throw new Error('NOT_CLOUD_PROFILE');
    await this.withStoredCloudBearer(target, async (origin: string, bearer: string): Promise<void> => {
      await this.cloudAuth.deleteAccount(bearer, origin);
    });
    await this.removeProfile(gatewayId, true);
  }

  setForeground(value: boolean): void { this.foreground = value; }
  isForeground(): boolean { return this.foreground; }

  async restore(progress: (code: string) => void = (_code: string): void => {}): Promise<XopcProfile | undefined> {
    const generation = this.generation;
    await this.profiles.restore();
    this.assertGeneration(generation);
    this.profile = this.profiles.active();
    if (this.profile && isCloudProfile(this.profile)) {
      const savedAccess = await this.store.read(gatewayCredentialKey(this.profile.gatewayId, 'access'));
      const savedExp = Number(await this.store.read(gatewayCredentialKey(this.profile.gatewayId, 'access-exp')) ?? '0');
      const savedRefresh = await this.store.read(gatewayCredentialKey(this.profile.gatewayId, 'refresh')) ?? '';
      if (savedAccess && savedExp > Date.now() + 30000) {
        this.tokens = {
          accessToken: savedAccess,
          accessTokenExpiresAt: savedExp,
          refreshToken: savedRefresh,
          refreshTokenExpiresAt: savedExp + 86400000,
        };
        registerCloudConnectionAuth(this.cloudOriginFor(this.profile), savedAccess);
      }
      if (this.profile.cloudEmail) {
        const restoredName = this.profile.name && this.profile.name !== 'XOPC Cloud'
          ? this.profile.name
          : cloudRuntimeStatus.displayName;
        cloudRuntimeStatus.setIdentity(this.profile.cloudEmail, restoredName);
      }
      void this.prewarmCloudIfNeeded();
    } else if (this.profile) {
      void this.prewarmP2pIfAvailable();
    }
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
  isCloudSession(): boolean { return isCloudProfile(this.profile); }

  /**
   * Fires a non-blocking Cloud Cell prewarm (`/api/cloud/prewarm?wait=false`) when the active
   * profile is Cloud, throttled to once every 8 seconds.
   */
  async prewarmCloudIfNeeded(): Promise<void> {
    const active = this.profile;
    if (!active || !isCloudProfile(active)) return;
    const now = Date.now();
    if (now - this.lastCloudPrewarmAtMs < 8000) return;
    this.lastCloudPrewarmAtMs = now;
    try {
      const bearer = await this.accessToken();
      if (bearer) {
        await this.cloudAuth.prewarm(this.cloudOriginFor(active), bearer);
      }
    } catch (_) {
      /* best effort */
    }
  }

  /** Warms the embedded Iroh runtime and loopback proxy in background for the active self-hosted profile. */
  async prewarmP2pIfAvailable(): Promise<void> {
    const active = this.profile;
    if (!active || isCloudProfile(active) || !xopcLinkTransport.isNativeAvailable()) return;
    const p2pRoute = active.routes.find((item: XopcRoute): boolean => item.p2pLink !== undefined);
    if (!p2pRoute?.p2pLink) return;
    try {
      await this.resolveRoute(p2pRoute);
    } catch (_) {
      /* best effort */
    }
  }

  /**
   * Silent P2P upgrade & LAN directAddrs sync for already-paired self-hosted gateways.
   * Registers this device's Iroh EndpointId via `POST /api/p2p-link/peers/register`, verifies
   * the signed `p2p-link-bootstrap-v1` payload, and persists the upgraded P2P route.
   */
  async bootstrapP2pIfNeeded(force: boolean = false): Promise<boolean> {
    const current = this.profile;
    if (!current || isCloudProfile(current) || !xopcLinkTransport.isNativeAvailable()) return false;
    const now = Date.now();
    if (!force) {
      const unavailableAt = this.lastP2pBootstrapUnavailableMs.get(current.gatewayId) ?? 0;
      if (unavailableAt > 0 && now - unavailableAt < P2P_BOOTSTRAP_UNAVAILABLE_COOLDOWN_MS) return false;
      const attemptedAt = this.lastP2pBootstrapAttemptMs.get(current.gatewayId) ?? 0;
      if (attemptedAt > 0 && now - attemptedAt < P2P_BOOTSTRAP_TRANSIENT_COOLDOWN_MS) return false;
    }
    this.lastP2pBootstrapAttemptMs.set(current.gatewayId, now);
    const generation = this.generation;
    const existingLink = current.routes.find((item: XopcRoute): boolean => item.p2pLink !== undefined)?.p2pLink;
    let clientEndpointId = '';
    try {
      if (existingLink) {
        clientEndpointId = (await this.startP2p(existingLink)).clientEndpointId;
      } else {
        const keyHex = await this.loadOrCreateP2pKey();
        clientEndpointId = (await xopcLinkTransport.start(keyHex)).clientEndpointId;
      }
    } catch (_) {
      return false;
    }
    if (generation !== this.generation) return false;

    let raw = '';
    try {
      raw = await this.request('/api/p2p-link/peers/register', 'POST', JSON.stringify({ endpointId: clientEndpointId }));
    } catch (_) {
      return false;
    }
    if (generation !== this.generation) return false;

    let reply: XopcP2pBootstrapReply;
    try {
      reply = JSON.parse(raw) as XopcP2pBootstrapReply;
    } catch (_) {
      return false;
    }
    if (!reply.ok) return false;
    if (!reply.available) {
      this.lastP2pBootstrapUnavailableMs.set(current.gatewayId, Date.now());
      return false;
    }
    if (!reply.signedPayload || !reply.signature) return false;

    let payload: XopcP2pBootstrapPayload;
    try {
      const verified = await this.crypto.verify(current.gatewayPublicKey, {
        signedPayload: reply.signedPayload,
        signature: reply.signature,
      });
      payload = JSON.parse(verified) as XopcP2pBootstrapPayload;
    } catch (_) {
      return false;
    }
    if (generation !== this.generation) return false;

    const gatewayEndpointId = typeof payload.gatewayEndpointId === 'string' ? payload.gatewayEndpointId.trim().toLowerCase() : '';
    const issuedAt = typeof payload.issuedAt === 'number' ? payload.issuedAt : 0;
    const relayUrl = Array.isArray(payload.relayUrls) && typeof payload.relayUrls[0] === 'string' ? payload.relayUrls[0].trim() : '';
    if (payload.purpose !== 'p2p-link-bootstrap-v1'
      || payload.gatewayId !== current.gatewayId
      || payload.deviceId !== current.deviceId
      || !new RegExp('^[0-9a-f]{64}$').test(gatewayEndpointId)
      || !relayUrl
      || Math.abs(Date.now() + this.clockOffsetMs - issuedAt) > 300000) {
      return false;
    }

    const nextLink: XopcP2pLinkInvitation = {
      endpointId: gatewayEndpointId,
      relayUrl,
    };
    if (typeof payload.discoveryUrl === 'string' && payload.discoveryUrl.trim()) {
      nextLink.discoveryUrl = payload.discoveryUrl.trim();
    }
    if (Array.isArray(payload.directAddrs) && payload.directAddrs.length > 0) {
      nextLink.directAddrs = payload.directAddrs;
    }
    let p2pRoute: XopcRoute;
    try {
      p2pRoute = makeP2pRoute(nextLink);
    } catch (_) {
      return false;
    }
    if (existingLink && existingLink.endpointId !== nextLink.endpointId) {
      xopcLinkTransport.invalidatePeerProxy(existingLink.endpointId);
    }
    const nextRoutes: XopcRoute[] = [
      p2pRoute,
      ...current.routes.filter((item: XopcRoute): boolean => item.kind !== 'p2p' && item.p2pLink === undefined),
    ];
    try {
      const updated = await this.profiles.updateRoutes(current.gatewayId, nextRoutes);
      if (generation !== this.generation) return false;
      this.profile = updated;
      this.lastP2pBootstrapUnavailableMs.delete(current.gatewayId);
      void this.prewarmP2pIfAvailable();
      return true;
    } catch (_) {
      return false;
    }
  }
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

  probeProfile(gatewayId: string): Promise<XopcGatewayProbe> {
    const inFlight = probeTasks.get(gatewayId);
    if (inFlight) return inFlight;
    const task = this.probeProfileOnce(gatewayId);
    probeTasks.set(gatewayId, task);
    const clear = (): void => { if (probeTasks.get(gatewayId) === task) probeTasks.delete(gatewayId); };
    task.then(clear, clear);
    return task;
  }

  private async probeProfileOnce(gatewayId: string): Promise<XopcGatewayProbe> {
    const target = this.profiles.list().find((item: XopcProfile): boolean => item.gatewayId === gatewayId);
    if (!target) throw new Error('NOT_PAIRED');
    const session = this.profile?.gatewayId === gatewayId
      ? this
      : new XopcGatewaySession(this.store, this.crypto, this.transport, this.cloudAuth, this.cloudWakeDelaysMs);
    if (session !== this) session.profile = {
      gatewayId: target.gatewayId, name: target.name, gatewayPublicKey: target.gatewayPublicKey,
      deviceId: target.deviceId, routes: target.routes.slice(), activeRouteId: target.activeRouteId,
      kind: target.kind, cloudEmail: target.cloudEmail
    };
    const started = Date.now();
    if (isCloudProfile(target)) {
      const origin = session.cloudOriginFor(target);
      const boot = await session.refreshCloudBootstrap();
      if (boot) cloudRuntimeStatus.updateBootstrap(boot);
      return {
        gatewayId, status: 'ok', latencyMs: Math.max(0, Date.now() - started),
        routeUrl: origin, checkedAt: Date.now(), version: 'cloud'
      };
    }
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
      const candidate = new XopcGatewaySession(this.store, this.crypto, this.transport, this.cloudAuth, this.cloudWakeDelaysMs);
      candidate.profile = {
        gatewayId: target.gatewayId, name: target.name, gatewayPublicKey: target.gatewayPublicKey,
        deviceId: target.deviceId, routes: target.routes.slice(), activeRouteId: target.activeRouteId,
        kind: target.kind, cloudEmail: target.cloudEmail
      };
      if (isCloudProfile(target)) {
        await candidate.refreshCloudBootstrap();
        if (candidate.tokens?.accessToken) {
          void this.cloudAuth.prewarm(candidate.tokens.accessToken, candidate.cloudOriginFor(target));
        }
      } else {
        await candidate.request('/api/status');
      }
      if (this.refreshTask) { try { await this.refreshTask; } catch (_) {} }
      this.changing = true; ++this.generation;
      await this.profiles.activate(gatewayId);
      this.profile = candidate.profile; this.tokens = candidate.tokens; this.clockOffsetMs = candidate.clockOffsetMs; this.verifiedUntil.clear();
      if (!isCloudProfile(target)) {
        void this.prewarmP2pIfAvailable();
      }
      if (isCloudProfile(target) && candidate.tokens?.accessToken) {
        registerCloudConnectionAuth(candidate.cloudOriginFor(target), candidate.tokens.accessToken);
      } else if (!isCloudProfile(target)) {
        cloudRuntimeStatus.clearTransientSessionState();
      }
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
      let payload: XopcStatusPayload | undefined;
      for (let proxyAttempt = 0; proxyAttempt < 2; proxyAttempt++) {
        let origin = '';
        try {
          origin = await this.resolveRoute(route);
          await this.verifyRoute(current, origin);
          this.bindRequestProof(token, current, origin);
          const raw = await this.transport.request(origin, '/api/status', 'GET', '', token);
          payload = JSON.parse(raw) as XopcStatusPayload;
          break;
        } catch (error) {
          this.assertGeneration(generation);
          const err = error as Error;
          if (proxyAttempt === 0 && origin && this.isLoopbackConnectError(err) && this.invalidateDeadP2pProxy(current, route, origin)) {
            continue;
          }
          throw err;
        }
      }
      if (!payload || typeof payload.status !== 'string' || !payload.status.trim()) throw new Error('INVALID_GATEWAY_STATUS');
      this.assertGeneration(generation);
      this.changing = true;
      const selected = await this.profiles.setActiveRoute(gatewayId, routeId, route.kind !== 'p2p' && !route.p2pLink);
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

  async removeProfile(gatewayId: string, skipCloudLogout: boolean = false): Promise<void> {
    if (this.changing || this.switching || this.pairingTask) throw new Error('GATEWAY_OPERATION_BUSY');
    this.changing = true; ++this.generation;
    try {
      if (this.refreshTask) { try { await this.refreshTask; } catch (_) {} }
      const removed = this.profiles.list().find((item: XopcProfile): boolean => item.gatewayId === gatewayId);
      const active = this.profile?.gatewayId === gatewayId;
      if (removed && isCloudProfile(removed)) {
        const origin = this.cloudOriginFor(removed);
        const access = await this.store.read(gatewayCredentialKey(gatewayId, 'access'));
        const refresh = await this.store.read(gatewayCredentialKey(gatewayId, 'refresh'));
        unregisterCloudConnectionAuth(origin);
        if (!skipCloudLogout) {
          void this.cloudAuth.logout(access ?? undefined, refresh ?? undefined, origin);
        }
        cloudRuntimeStatus.reset();
      }
      await chatHistoryCache.remove(gatewayId);
      await chatModelCache.remove(gatewayId);
      await chatSessionCache.remove(gatewayId);
      await newSessionPreferences.remove(gatewayId);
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
    cloudRuntimeStatus.clearTransientSessionState();
    this.refreshTask = this.refresh();
    try { await this.refreshTask; } finally { this.refreshTask = undefined; }
    this.assertGeneration(generation);
    return profile;
  }

  private async probeSingleOrigin(invitation: XopcInvitation, pairingId: string, body: XopcProbeBody, routeUrl: string): Promise<string> {
    const origin = await this.resolvePairingOrigin(invitation, routeUrl);
    const envelope = JSON.parse(await this.transport.request(origin, '/api/device-pairing/probe', 'POST', JSON.stringify(body))) as XopcSignedEnvelope;
    const proof = JSON.parse(await this.crypto.verify(invitation.gatewayPublicKey, envelope)) as XopcProbeProof;
    if (proof.gatewayId !== invitation.gatewayId || proof.pairingId !== pairingId || !Number.isFinite(proof.issuedAt)
      || Math.abs(Date.now() - proof.issuedAt) > 300000) throw new Error('GATEWAY_IDENTITY_MISMATCH');
    return routeUrl;
  }

  private async probe(invitation: XopcInvitation): Promise<string> {
    const pairingId = invitation.pairingToken.slice(10).split('_')[0];
    const body: XopcProbeBody = { pairingId };
    const origins = invitation.origins.slice();
    const isFatalProbeError = (error: Error): boolean =>
      error.message === 'GATEWAY_IDENTITY_MISMATCH'
      || (error instanceof XopcHttpError && error.status < 500 && ![404, 408, 425, 429].includes(error.status));

    if (invitation.p2pLink && origins.length > 0) {
      const p2pUrl = makeP2pRoute(invitation.p2pLink).url;
      const firstHttps = origins[0];
      try {
        return await raceStaggered<string>(
          (_isCancelled: () => boolean): Promise<string> => this.probeSingleOrigin(invitation, pairingId, body, p2pUrl),
          (_isCancelled: () => boolean): Promise<string> => this.probeSingleOrigin(invitation, pairingId, body, firstHttps),
          this.effectiveHappyEyeballsDelayMs(),
          isFatalProbeError
        );
      } catch (error) {
        const err = error as Error;
        if (isFatalProbeError(err)) throw err;
      }
      for (let i = 1; i < origins.length; i++) {
        try {
          return await this.probeSingleOrigin(invitation, pairingId, body, origins[i]);
        } catch (error) {
          if (isFatalProbeError(error as Error)) throw error as Error;
        }
      }
      throw new Error('NO_VERIFIED_ROUTE');
    }

    if (invitation.p2pLink) origins.unshift(makeP2pRoute(invitation.p2pLink).url);
    for (const routeUrl of origins) {
      try {
        return await this.probeSingleOrigin(invitation, pairingId, body, routeUrl);
      } catch (error) { if (isFatalProbeError(error as Error)) throw error as Error; }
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
    if (isCloudProfile(profile)) {
      registerCloudConnectionAuth(origin, token);
      return;
    }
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
    if (isCloudProfile(profile)) return;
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

  private isLoopbackConnectError(error: Error): boolean {
    return error.message === 'NETWORK_UNREACHABLE';
  }

  private invalidateDeadP2pProxy(profile: XopcProfile, route: XopcRoute, origin: string): boolean {
    if (!route.p2pLink) return false;
    this.verifiedUntil.delete(profile.gatewayId + ':' + origin);
    return xopcLinkTransport.invalidatePeerProxy(route.p2pLink.endpointId);
  }

  private findHappyEyeballsFallbackIndex(routes: XopcRoute[]): number {
    if (routes.length < 2) return -1;
    const primary = routes[0];
    if (primary.kind !== 'p2p' && !primary.p2pLink) return -1;
    return routes.findIndex((route: XopcRoute, index: number): boolean => index > 0 && route.kind !== 'p2p' && !route.p2pLink);
  }

  private activeP2pRoute(): XopcRoute | undefined {
    const profile = this.profile;
    if (!profile) return undefined;
    const active = profile.routes.find((item: XopcRoute): boolean => item.id === profile.activeRouteId) ?? profile.routes[0];
    return active?.p2pLink ? active : undefined;
  }

  async activeP2pPathSnapshot(): Promise<XopcLinkPathSnapshot | null> {
    const route = this.activeP2pRoute();
    if (!route?.p2pLink || !xopcLinkTransport.hasActiveRuntime()) return null;
    try {
      return await xopcLinkTransport.peerPath(route.p2pLink.endpointId);
    } catch (_) {
      return null;
    }
  }

  async reprobeP2pNetwork(): Promise<XopcLinkPathSnapshot | null> {
    const profile = this.profile;
    if (!profile) return null;
    const route = this.activeP2pRoute() ?? profile.routes.find((item: XopcRoute): boolean => item.p2pLink !== undefined);
    if (!route?.p2pLink) return null;
    if (!xopcLinkTransport.hasActiveRuntime()) {
      if (!xopcLinkTransport.isNativeAvailable()) return null;
      try {
        await this.resolveRoute(route);
      } catch (_) {
        return null;
      }
    }
    try {
      await xopcLinkTransport.notifyNetworkChanged();
      return await xopcLinkTransport.peerPath(route.p2pLink.endpointId);
    } catch (_) {
      return null;
    }
  }

  private async attemptRefreshRoute(
    profile: XopcProfile,
    route: XopcRoute,
    attempt: XopcRefreshAttempt,
    generation: number,
    isCancelled: () => boolean = (): boolean => false
  ): Promise<XopcRefreshCandidate> {
    for (let proxyAttempt = 0; proxyAttempt < 2; proxyAttempt++) {
      let origin = '';
      try {
        origin = await this.resolveRoute(route);
        this.assertGeneration(generation);
        if (isCancelled()) throw new Error('OPERATION_CANCELLED');
        await this.verifyRoute(profile, origin);
        this.assertGeneration(generation);
        if (isCancelled()) throw new Error('OPERATION_CANCELLED');
        const body: XopcRefreshBody = {
          refreshToken: attempt.refreshToken, nextRefreshToken: attempt.nextRefreshToken, requestId: attempt.requestId,
          timestamp: Date.now() + this.clockOffsetMs, nonce: await this.crypto.nonce(), signature: '', requestProofVersion: 1
        };
        body.signature = await this.crypto.sign('xopc-device-refresh-v2\n' + attempt.refreshToken.slice(8).split('_')[0] + '\n'
          + body.timestamp + '\n' + body.nonce + '\n' + attempt.requestId + '\n' + attempt.nextRefreshToken + '\nrequest-proof:1');
        this.assertGeneration(generation);
        if (isCancelled()) throw new Error('OPERATION_CANCELLED');
        const envelope = JSON.parse(await this.transport.request(origin, '/api/device-auth/refresh', 'POST', JSON.stringify(body))) as XopcSignedEnvelope;
        const proof = JSON.parse(await this.crypto.verify(profile.gatewayPublicKey, envelope)) as XopcRefreshProof;
        if (proof.purpose !== 'device-refresh-v3' || proof.gatewayId !== profile.gatewayId || proof.nonce !== body.nonce
          || proof.requestId !== body.requestId || !(proof.expiresAt > Date.now() + this.clockOffsetMs) || proof.expiresAt > Date.now() + this.clockOffsetMs + 60000
          || !proof.tokens || !proof.tokens.accessToken || proof.tokens.refreshToken !== attempt.nextRefreshToken
          || !(proof.tokens.accessTokenExpiresAt > Date.now() + this.clockOffsetMs) || !(proof.tokens.refreshTokenExpiresAt > Date.now() + this.clockOffsetMs)
          || proof.requestProofVersion !== 1) throw new Error('GATEWAY_IDENTITY_MISMATCH');
        this.assertGeneration(generation);
        if (isCancelled()) throw new Error('OPERATION_CANCELLED');
        return { route, origin, tokens: proof.tokens };
      } catch (error) {
        this.assertGeneration(generation);
        const err = error as Error;
        if (error instanceof XopcHttpError && [401, 403].includes(error.status)) throw new Error('DEVICE_AUTH_DENIED');
        if (proxyAttempt === 0 && origin && this.isLoopbackConnectError(err) && this.invalidateDeadP2pProxy(profile, route, origin)) {
          continue;
        }
        throw err;
      }
    }
    throw new Error('NO_VERIFIED_ROUTE');
  }

  private async refresh(): Promise<string> {
    const profile = this.profile;
    if (!profile) throw new Error('NOT_PAIRED');
    return withRefreshLock(profile.gatewayId, (): Promise<string> => this.refreshExclusive());
  }

  private async refreshExclusive(): Promise<string> {
    const profile = this.profile;
    const generation = this.generation;
    if (!profile) throw new Error('NOT_PAIRED');
    if (isCloudProfile(profile)) {
      const origin = this.cloudOriginFor(profile);
      const savedAccess = await this.store.read(gatewayCredentialKey(profile.gatewayId, 'access'));
      const savedExp = Number(await this.store.read(gatewayCredentialKey(profile.gatewayId, 'access-exp')) ?? '0');
      const refreshKey = gatewayCredentialKey(profile.gatewayId, 'refresh');
      const savedRefresh = await this.store.read(refreshKey);
      if (savedAccess && savedExp > Date.now() + 30000) {
        this.tokens = {
          accessToken: savedAccess,
          accessTokenExpiresAt: savedExp,
          refreshToken: savedRefresh ?? '',
          refreshTokenExpiresAt: savedExp + 86400000,
        };
        registerCloudConnectionAuth(origin, savedAccess);
        return savedAccess;
      }
      if (!savedRefresh) throw new Error('DEVICE_CREDENTIALS_MISSING');
      try {
        const refreshed = await this.cloudAuth.refresh(savedRefresh, origin);
        this.assertGeneration(generation);
        await this.store.write(gatewayCredentialKey(profile.gatewayId, 'access'), refreshed.accessToken);
        await this.store.write(gatewayCredentialKey(profile.gatewayId, 'access-exp'), refreshed.accessTokenExpiresAt.toString());
        await this.store.write(refreshKey, refreshed.refreshToken);
        this.assertGeneration(generation);
        this.tokens = {
          accessToken: refreshed.accessToken,
          accessTokenExpiresAt: refreshed.accessTokenExpiresAt,
          refreshToken: refreshed.refreshToken,
          refreshTokenExpiresAt: refreshed.refreshTokenExpiresAt,
        };
        registerCloudConnectionAuth(origin, refreshed.accessToken);
        return refreshed.accessToken;
      } catch (error) {
        if (error instanceof XopcCloudAuthError && [401, 403].includes(error.status)) {
          throw new Error('DEVICE_AUTH_DENIED');
        }
        throw error as Error;
      }
    }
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
    const routes = this.orderRoutesForAutoSelection(profile);

    const isFatalRefreshError = (error: Error): boolean =>
      error.message === 'OPERATION_CANCELLED' || error.message === 'DEVICE_AUTH_DENIED';

    let winner: XopcRefreshCandidate | undefined;
    const fallbackIndex = this.findHappyEyeballsFallbackIndex(routes);
    const remainingRoutes: XopcRoute[] = [];
    if (fallbackIndex !== -1) {
      const primaryRoute = routes[0];
      const fallbackRoute = routes[fallbackIndex];
      for (let i = 1; i < routes.length; i++) {
        if (i !== fallbackIndex) remainingRoutes.push(routes[i]);
      }
      try {
        winner = await raceStaggered<XopcRefreshCandidate>(
          (isCancelled: () => boolean): Promise<XopcRefreshCandidate> =>
            this.attemptRefreshRoute(profile, primaryRoute, attempt, generation, isCancelled),
          (isCancelled: () => boolean): Promise<XopcRefreshCandidate> =>
            this.attemptRefreshRoute(profile, fallbackRoute, attempt, generation, isCancelled),
          this.effectiveHappyEyeballsDelayMs(),
          isFatalRefreshError
        );
      } catch (error) {
        this.assertGeneration(generation);
        const err = error as Error;
        if (isFatalRefreshError(err)) throw err;
      }
    } else {
      for (let i = 0; i < routes.length; i++) remainingRoutes.push(routes[i]);
    }

    if (!winner) {
      for (const route of remainingRoutes) {
        try {
          winner = await this.attemptRefreshRoute(profile, route, attempt, generation);
          break;
        } catch (error) {
          this.assertGeneration(generation);
          const err = error as Error;
          if (isFatalRefreshError(err)) throw err;
        }
      }
    }

    if (!winner) throw new Error('NO_VERIFIED_ROUTE');
    this.assertGeneration(generation);
    await this.store.write(refreshKey, winner.tokens.refreshToken);
    await this.store.remove(attemptKey);
    this.assertGeneration(generation);
    this.bindRequestProof(winner.tokens.accessToken, profile, winner.origin);
    this.tokens = winner.tokens;
    profile.activeRouteId = winner.route.id;
    return this.tokens.accessToken;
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
    const p2pRoute = profile.routes.find((item: XopcRoute): boolean => item.kind === 'p2p' || item.p2pLink !== undefined);
    const p2pCircuitOpen = p2pRoute !== undefined && xopcNetBridge.isRouteCircuitOpen(p2pRoute.id);
    const routes = p2pCircuitOpen
      ? [
          ...profile.routes.filter((item: XopcRoute): boolean => item.id !== p2pRoute.id),
          p2pRoute,
        ]
      : (!profile.pinnedRoute && p2pRoute)
        ? this.orderRoutesForAutoSelection(profile)
        : profile.routes.slice().sort((left: XopcRoute, right: XopcRoute): number =>
            (left.id === profile.activeRouteId ? -1 : 0) - (right.id === profile.activeRouteId ? -1 : 0));
    let lastError: Error = new Error('NO_VERIFIED_ROUTE');
    for (const route of routes) {
      for (let proxyAttempt = 0; proxyAttempt < 2; proxyAttempt++) {
        let origin = '';
        try {
          origin = await this.resolveRoute(route);
          await this.verifyRoute(profile, origin);
          this.assertGeneration(generation);
          this.bindRequestProof(token, profile, origin);
          profile.activeRouteId = route.id;
          return { origin, token };
        } catch (error) {
          this.assertGeneration(generation);
          const err = error as Error;
          if (proxyAttempt === 0 && origin && this.isLoopbackConnectError(err) && this.invalidateDeadP2pProxy(profile, route, origin)) {
            continue;
          }
          lastError = err;
          if (error instanceof XopcHttpError && error.status < 500) throw lastError;
          break;
        }
      }
    }
    throw lastError;
  }

  private async attemptRequestRoute(
    profile: XopcProfile,
    route: XopcRoute,
    path: string,
    method: string,
    body: string,
    initialToken: string,
    idempotencyKey: string,
    generation: number,
    sendState: XopcSendState,
    isCancelled: () => boolean = (): boolean => false,
    extraHeaders?: Record<string, string>
  ): Promise<XopcRequestCandidate> {
    let token = initialToken;
    for (let proxyAttempt = 0; proxyAttempt < 2; proxyAttempt++) {
      let origin = '';
      sendState.sent = false;
      try {
        origin = await this.resolveRoute(route);
        this.assertGeneration(generation);
        if (isCancelled()) throw new Error('OPERATION_CANCELLED');
        await this.verifyRoute(profile, origin);
        this.assertGeneration(generation);
        if (isCancelled()) throw new Error('OPERATION_CANCELLED');
        this.bindRequestProof(token, profile, origin);
        const reqHeaders = this.withCloudHeaders(profile, extraHeaders);
        let result: string;
        const attemptStartedAt = Date.now();
        sendState.sent = true;
        result = await this.executeCloudAwareRequest(profile, generation, async (): Promise<string> => {
          try {
            return await this.transport.request(origin, path, method, body, token, idempotencyKey, reqHeaders);
          } catch (error) {
            this.assertGeneration(generation);
            if (!(error instanceof XopcHttpError) || error.status !== 401 || isNonGatewayAuth401(error.status, error.body)) {
              throw error as Error;
            }
            this.tokens = undefined;
            if (isCloudProfile(profile)) {
              await this.store.remove(gatewayCredentialKey(profile.gatewayId, 'access'));
              await this.store.remove(gatewayCredentialKey(profile.gatewayId, 'access-exp'));
            }
            token = await this.accessToken();
            this.assertGeneration(generation);
            if (isCancelled()) throw new Error('OPERATION_CANCELLED');
            const retryOrigin = await this.resolveRoute(route);
            await this.verifyRoute(profile, retryOrigin);
            this.assertGeneration(generation);
            if (isCancelled()) throw new Error('OPERATION_CANCELLED');
            this.bindRequestProof(token, profile, retryOrigin);
            origin = retryOrigin;
            return await this.transport.request(origin, path, method, body, token, idempotencyKey, reqHeaders);
          }
        });
        this.assertGeneration(generation);
        if (isCancelled()) throw new Error('OPERATION_CANCELLED');
        const elapsedMs = Math.max(1, Date.now() - attemptStartedAt);
        xopcNetBridge.recordRouteOutcome(route.id, elapsedMs, false);
        const p2pPath = route.p2pLink && xopcLinkTransport.hasActiveRuntime()
          ? (await xopcLinkTransport.peerPath(route.p2pLink.endpointId).catch((): null => null))?.selectedKind
          : undefined;
        xopcNetBridge.recordTraffic(route.kind, p2pPath, body.length + result.length);
        return { route, origin, result };
      } catch (error) {
        this.assertGeneration(generation);
        const err = error as Error;
        if (origin && route.p2pLink && this.isLoopbackConnectError(err)) {
          const invalidated = this.invalidateDeadP2pProxy(profile, route, origin);
          if (proxyAttempt === 0 && invalidated && (!sendState.sent || method === 'GET')) {
            continue;
          }
        }
        if (!(error instanceof XopcHttpError) && err.message !== 'OPERATION_CANCELLED' && this.networkEnvironment !== 'offline') {
          xopcNetBridge.recordRouteOutcome(route.id, undefined, true);
        }
        throw err;
      }
    }
    throw new Error('NO_VERIFIED_ROUTE');
  }

  async request(path: string, method: string = 'GET', body: string = '', idempotencyKey: string = '',
    extraHeaders?: Record<string, string>): Promise<string> {
    const response = await this.requestWithOrigin(path, method, body, idempotencyKey, extraHeaders);
    return response.result;
  }

  async requestWithOrigin(path: string, method: string, body: string, idempotencyKey: string = '',
    extraHeaders?: Record<string, string>, fallbackDelayMs?: number): Promise<XopcRequestCandidate> {
    const generation = this.generation;
    const token = await this.accessToken();
    this.assertGeneration(generation);
    const profile = this.profile;
    if (!profile) throw new Error('NOT_PAIRED');
    const p2pCandidate = profile.routes.find((item: XopcRoute): boolean => item.kind === 'p2p' || item.p2pLink !== undefined);
    const p2pCircuitOpen = p2pCandidate !== undefined && xopcNetBridge.isRouteCircuitOpen(p2pCandidate.id);
    const routes = p2pCircuitOpen
      ? [
          ...profile.routes.filter((item: XopcRoute): boolean => item.id !== p2pCandidate.id),
          p2pCandidate,
        ]
      : method === 'GET'
        ? this.orderRoutesForAutoSelection(profile)
        : profile.routes.slice().sort((left: XopcRoute, right: XopcRoute): number =>
            (left.id === profile.activeRouteId ? -1 : 0) - (right.id === profile.activeRouteId ? -1 : 0));
    let lastError: Error = new Error('NO_VERIFIED_ROUTE');
    const remainingRoutes: XopcRoute[] = [];

    if (method === 'GET') {
      const fallbackIndex = this.findHappyEyeballsFallbackIndex(routes);
      if (fallbackIndex !== -1) {
        const primaryRoute = routes[0];
        const fallbackRoute = routes[fallbackIndex];
        for (let i = 1; i < routes.length; i++) {
          if (i !== fallbackIndex) remainingRoutes.push(routes[i]);
        }
        const isFatalGetError = (error: Error): boolean =>
          error.message === 'OPERATION_CANCELLED' || (error instanceof XopcHttpError && error.status < 500);
        try {
          const winner = await raceStaggered<XopcRequestCandidate>(
            (isCancelled: () => boolean): Promise<XopcRequestCandidate> =>
              this.attemptRequestRoute(profile, primaryRoute, path, method, body, token, idempotencyKey, generation, { sent: false }, isCancelled, extraHeaders),
            (isCancelled: () => boolean): Promise<XopcRequestCandidate> =>
              this.attemptRequestRoute(profile, fallbackRoute, path, method, body, token, idempotencyKey, generation, { sent: false }, isCancelled, extraHeaders),
            fallbackDelayMs ?? this.effectiveHappyEyeballsDelayMs(),
            isFatalGetError
          );
          this.assertGeneration(generation);
          profile.activeRouteId = winner.route.id;
          return winner;
        } catch (error) {
          this.assertGeneration(generation);
          lastError = error as Error;
          if (isFatalGetError(lastError)) throw lastError;
        }
      } else {
        for (let i = 0; i < routes.length; i++) remainingRoutes.push(routes[i]);
      }
    } else {
      for (let i = 0; i < routes.length; i++) remainingRoutes.push(routes[i]);
    }

    for (const route of remainingRoutes) {
      const sendState: XopcSendState = { sent: false };
      try {
        const winner = await this.attemptRequestRoute(profile, route, path, method, body, token, idempotencyKey, generation, sendState, (): boolean => false, extraHeaders);
        this.assertGeneration(generation);
        profile.activeRouteId = winner.route.id;
        return winner;
      } catch (error) {
        this.assertGeneration(generation);
        lastError = error as Error;
        // JSON upload chunks can repeat the same offset on another verified route.
        const retryChunk = method === 'POST' && /^\/api\/files\/spaces\/[^/]+\/upload$/.test(path) &&
          (lastError.message === 'NETWORK_TIMEOUT' || lastError.message === 'NETWORK_UNREACHABLE' ||
          (error instanceof XopcHttpError && error.status >= 500));
        if (!retryChunk && ((sendState.sent && method !== 'GET') ||
          (error instanceof XopcHttpError && error.status < 500))) throw lastError;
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
