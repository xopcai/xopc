import {
  EndpointToolHostController,
  readBrowserEnvironment,
  EndpointToolRegistry,
  type EndpointToolApprovalRequest,
  type EndpointToolDefinition,
  type EndpointToolFile,
  type EndpointToolUploadGrant,
} from '@xopcai/endpoint-tools-client';
import {
  endpointHelloSigningPayload,
  endpointToolContentSchema,
  type EndpointAvailability,
  type EndpointHelloPayload,
  type EndpointKind,
  type EndpointToolContent,
} from '@xopcai/endpoint-tools-protocol';
import type { RealtimeEndpointBinding } from '@xopcai/realtime-client';

import {
  attachGatewayRealtimeEndpoint,
  getGatewayTransportState,
  retryGatewayRealtime,
  sendGatewayEndpointHeartbeat,
  sendGatewayEndpointMessage,
} from '@/features/gateway/gateway-realtime';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';
import {
  getEndpointId,
  getOrCreateEndpointIdentity,
  rotateEndpointIdentity,
  signEndpointPayload,
} from './identity';
import {
  cancelAllEndpointConfirmations,
  requestEndpointConfirmation,
  settleEndpointConfirmation,
} from './confirmation-store';
import {
  clearEndpointTurnClaim,
  publishEndpointTurnClaim,
  registerEndpointTurnClaimRecovery,
} from './turn-claim';

const RECONNECT_DELAY_MS = 2_000;
const MAX_RECONNECT_DELAY_MS = 30_000;
const MAX_AUTH_RECOVERY_ATTEMPTS = 2;

function availability(): EndpointAvailability {
  return document.visibilityState === 'visible' && document.hasFocus()
    ? 'foreground'
    : 'background';
}

export interface EndpointToolHostConfig {
  kind: Extract<EndpointKind, 'web' | 'desktop'>;
  platform: string;
  displayName: string;
  appVersion: string;
  definitions: readonly EndpointToolDefinition[];
  confirmReenrollment(): Promise<boolean>;
}

function capabilityGrantKey(request: EndpointToolApprovalRequest, scope?: string): string | undefined {
  const { name, effect, requiredPermissions } = request.descriptor;
  if (scope) return `xopc.device-capability.${JSON.stringify([scope, name, effect, [...requiredPermissions].sort()])}`;
}

async function authorizeEndpointCapability(request: EndpointToolApprovalRequest, scope?: string): Promise<boolean> {
  if (request.signal.aborted) return false;
  const key = capabilityGrantKey(request, scope);
  const onAbort = () => settleEndpointConfirmation(request.invocationId, false);
  request.signal.addEventListener('abort', onAbort, { once: true });
  try {
    const allowed = await requestEndpointConfirmation({
      invocationId: request.invocationId,
      title: request.descriptor.title,
      remember: Boolean(key),
      deadlineAt: request.deadlineAt,
    });
    if (!allowed || request.signal.aborted) return false;
    if (key) window.localStorage.setItem(key, 'allowed');
    return true;
  } finally {
    request.signal.removeEventListener('abort', onAbort);
  }
}

export class EndpointToolHost {
  private reconnectTimer?: number;
  private connectPromise?: Promise<void>;
  private detachRealtime?: () => void;
  private unregisterRecovery?: () => void;
  private stopped = false;
  private registrationBlocked = false;
  private reconnectFailures = 0;
  private authRecoveryAttempts = 0;
  private endpointId?: string;
  private capabilityScope?: string;
  private supportsDeviceState = false;
  private supportsLocationTasks = false;
  private turnToken?: string;
  private readonly registry: EndpointToolRegistry;
  private readonly controller: EndpointToolHostController;

  constructor(private readonly config: EndpointToolHostConfig) {
    this.registry = new EndpointToolRegistry(config.definitions);
    this.controller = new EndpointToolHostController({
      registry: this.registry,
      getAvailability: availability,
      hasCapabilityGrant: request => {
        const key = capabilityGrantKey(request, this.capabilityScope);
        return Boolean(key && window.localStorage.getItem(key) === 'allowed');
      },
      confirm: request => authorizeEndpointCapability(request, this.capabilityScope),
      uploadFile: (grant, file) => this.uploadFile(grant, file),
      createMessageId: () => crypto.randomUUID(),
    });
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.registrationBlocked = false;
    this.reconnectFailures = 0;
    this.authRecoveryAttempts = 0;
    this.unregisterRecovery?.();
    this.unregisterRecovery = registerEndpointTurnClaimRecovery({
      recover: () => this.recoverConnection(),
      isWaking: () => useGatewayStore.getState().cloudWaking,
    });
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    window.addEventListener('languagechange', this.onVisibilityChange);
    window.addEventListener('focus', this.onVisibilityChange);
    window.addEventListener('blur', this.onVisibilityChange);
    window.addEventListener('gateway-authenticated', this.onTokenSaved);
    await this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.unregisterRecovery?.();
    this.unregisterRecovery = undefined;
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    window.removeEventListener('languagechange', this.onVisibilityChange);
    window.removeEventListener('focus', this.onVisibilityChange);
    window.removeEventListener('blur', this.onVisibilityChange);
    window.removeEventListener('gateway-authenticated', this.onTokenSaved);
    window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.detachRealtime?.();
    this.detachRealtime = undefined;
    this.controller.disconnect();
    clearEndpointTurnClaim(this.turnToken);
    this.turnToken = undefined;
    this.endpointId = undefined;
    this.capabilityScope = undefined;
    this.reconnectFailures = 0;
    this.authRecoveryAttempts = 0;
    cancelAllEndpointConfirmations();
  }

  recoverConnection(): void {
    if (this.stopped) return;
    if (!this.detachRealtime) {
      if (!this.registrationBlocked) {
        window.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = undefined;
        void this.connect();
      }
      return;
    }
    const transport = getGatewayTransportState();
    if (!transport || transport.phase === 'connecting') return;
    if (
      (transport.phase === 'blocked' && transport.blockedReason === 'authentication')
      || (transport.phase === 'connected' && !this.turnToken)
    ) {
      this.authRecoveryAttempts = 0;
      this.detachRealtime();
      this.detachRealtime = undefined;
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
      void this.connect();
      return;
    }
    if (
      transport.phase === 'backoff'
      || transport.phase === 'offline'
      || transport.phase === 'available'
      || transport.phase === 'blocked'
    ) {
      retryGatewayRealtime();
    }
  }

  private readonly onTokenSaved = () => {
    this.registrationBlocked = false;
    this.reconnectFailures = 0;
    this.authRecoveryAttempts = 0;
    void this.connect();
  };


  private readonly onVisibilityChange = () => {
    sendGatewayEndpointHeartbeat();
  };

  private connect(allowIdentityRotation = true): Promise<void> {
    if (this.connectPromise) return this.connectPromise;
    const pending = this.connectOnce(allowIdentityRotation).finally(() => {
      if (this.connectPromise === pending) this.connectPromise = undefined;
    });
    this.connectPromise = pending;
    return pending;
  }

  private async connectOnce(allowIdentityRotation: boolean): Promise<void> {
    if (this.stopped || this.registrationBlocked) return;
    window.clearTimeout(this.reconnectTimer);
    try {
      const [compatibility, identity] = await Promise.all([
        apiFetch(apiUrl('/api/endpoint-tools/compatibility')),
        getOrCreateEndpointIdentity(this.config.kind),
      ]);
      const compatibilityBody = await compatibility.json().catch(() => null);
      const gatewayId = compatibility.ok ? compatibilityBody?.payload?.gatewayId : undefined;
      this.supportsLocationTasks = compatibility.ok && compatibilityBody?.payload?.deviceLocationTasksV1 === true;
      this.supportsDeviceState = compatibility.ok && compatibilityBody?.payload?.deviceStateToolsV1 === true;
      if (this.stopped) return;
      const registration = await apiFetch(apiUrl('/api/endpoint-tools/principals'), {
        method: 'POST',
        body: JSON.stringify({
          principalId: identity.principalId,
          displayName: this.config.displayName,
          kind: this.config.kind,
          platform: this.config.platform,
          publicKey: identity.publicKey,
        }),
      });
      if (!registration.ok) {
        const body = await registration.json().catch(() => null) as {
          error?: { code?: string };
        } | null;
        if (body?.error?.code === 'PRINCIPAL_REVOKED') {
          if (!allowIdentityRotation) {
            this.registrationBlocked = true;
            return;
          }
          const confirmed = await this.config.confirmReenrollment();
          if (this.stopped) return;
          if (!confirmed) {
            this.registrationBlocked = true;
            return;
          }
          await rotateEndpointIdentity(this.config.kind);
          if (!this.stopped) await this.connectOnce(false);
          return;
        }
        if (registration.status === 402) {
          console.warn('[endpoint-tools] Endpoint registration deferred due to insufficient credits');
          return;
        }
        if (registration.status === 401 || registration.status === 408 || registration.status === 429) {
          throw new Error(`Endpoint registration temporarily failed: ${registration.status}`);
        }
        if (registration.status >= 400 && registration.status < 500) {
          console.warn('[endpoint-tools] Endpoint registration rejected:', registration.status, body?.error?.code);
          this.registrationBlocked = true;
          return;
        }
        throw new Error(`Endpoint registration failed: ${registration.status}`);
      }
      if (this.stopped) return;
      this.reconnectFailures = 0;

      const binding: RealtimeEndpointBinding = {
        createHello: () => this.createHello(identity),
        getEnvironment: readBrowserEnvironment,
        getHeartbeat: () => {
          const state = availability();
          return this.config.kind === 'desktop' ? { availability: state, contextAvailability: state } : { availability: state };
        },
        onReady: ({ endpointId, turnToken }) => {
          this.authRecoveryAttempts = 0;
          this.capabilityScope = typeof gatewayId === 'string' && gatewayId
            ? `${gatewayId}.${identity.principalId}` : undefined;
          this.endpointId = endpointId;
          this.turnToken = turnToken;
          publishEndpointTurnClaim(endpointId, turnToken);
          this.controller.connect(sendGatewayEndpointMessage);
        },
        onMessage: (message) => {
          void this.controller.handleMessage(message);
        },
        onDisconnected: () => {
          this.controller.disconnect();
          clearEndpointTurnClaim(this.turnToken);
          this.turnToken = undefined;
          this.capabilityScope = undefined;
          cancelAllEndpointConfirmations();
        },
        onAuthenticationFailed: (reason) => {
          console.warn('[endpoint-tools] Endpoint authentication failed on realtime socket:', reason);
          if (this.stopped || this.authRecoveryAttempts >= MAX_AUTH_RECOVERY_ATTEMPTS) return;
          this.authRecoveryAttempts += 1;
          queueMicrotask(() => {
            if (this.stopped) return;
            this.detachRealtime?.();
            this.detachRealtime = undefined;
            void this.connect();
          });
        },
      };
      this.detachRealtime?.();
      this.detachRealtime = attachGatewayRealtimeEndpoint(binding);
      const transport = getGatewayTransportState();
      if (transport?.phase === 'blocked' && transport.blockedReason === 'authentication') {
        retryGatewayRealtime();
      }
    } catch (error) {
      console.warn('[endpoint-tools] Endpoint connection setup failed, scheduling reconnect:', error);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== undefined) return;
    const delay = Math.min(MAX_RECONNECT_DELAY_MS, RECONNECT_DELAY_MS * 2 ** this.reconnectFailures);
    this.reconnectFailures += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.connect();
    }, delay);
  }

  private async createHello(
    identity: Awaited<ReturnType<typeof getOrCreateEndpointIdentity>>,
  ): Promise<EndpointHelloPayload> {
    const endpointId = getEndpointId(identity.principalId);
    this.endpointId = endpointId;
    const unsigned: EndpointHelloPayload = {
      principalId: identity.principalId,
      endpointId,
      connectionInstanceId: crypto.randomUUID(),
      displayName: this.config.displayName,
      kind: this.config.kind,
      platform: this.config.platform,
      appVersion: this.config.appVersion,
      availability: availability(),
      nonce: crypto.randomUUID(),
      signedAt: Date.now(),
      signature: 'pending',
      tools: this.registry.descriptors().filter(tool => tool.name.endsWith('.device.get_location') ? this.supportsLocationTasks : this.supportsDeviceState || !tool.name.includes('.device.get_')),
    };
    const signature = await signEndpointPayload(identity.privateKey, endpointHelloSigningPayload(unsigned));
    return { ...unsigned, signature };
  }

  private async uploadFile(
    grant: EndpointToolUploadGrant,
    file: EndpointToolFile,
  ): Promise<Extract<EndpointToolContent, { type: 'file' }>> {
    if (!grant || !this.endpointId) throw new Error('Endpoint file upload grant is unavailable');
    if (
      !file.name
      || file.name.length > 255
      || !file.mimeType
      || file.mimeType.length > 255
      || file.bytes.byteLength > grant.maxBytes
      || grant.expiresAt <= Date.now()
    ) {
      throw new TypeError('Endpoint file is invalid');
    }
    const url = new URL(apiUrl(grant.path), window.location.href);
    url.searchParams.set('name', file.name);
    const body = file.bytes.buffer.slice(
      file.bytes.byteOffset,
      file.bytes.byteOffset + file.bytes.byteLength,
    ) as ArrayBuffer;
    const response = await apiFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': file.mimeType,
        'x-endpoint-id': this.endpointId,
        'x-endpoint-upload-token': grant.token,
      },
      body,
    });
    const json = await response.json().catch(() => null) as { payload?: unknown; error?: { message?: string } } | null;
    if (!response.ok) throw new Error(json?.error?.message ?? `Endpoint file upload failed: ${response.status}`);
    const parsed = endpointToolContentSchema.safeParse(json?.payload);
    if (!parsed.success || parsed.data.type !== 'file') {
      throw new Error('Endpoint file upload returned an invalid response');
    }
    return parsed.data;
  }

}
