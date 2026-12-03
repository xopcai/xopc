import { timingSafeEqual } from 'node:crypto';
import {
  EMBEDDED_BROWSER_LAUNCH_ENV,
  EMBEDDED_BROWSER_LEASE_TIMEOUT_MS,
  EMBEDDED_BROWSER_MAX_RUN_TTL_MS,
  type EmbeddedBrowserGrantMode,
  type EmbeddedBrowserGrantPayload,
  type EmbeddedBrowserGrantStatus,
} from '@xopcai/browser-control-contract/embedded';

export interface GatewayEmbeddedBrowserGrant extends EmbeddedBrowserGrantPayload {
  status: EmbeddedBrowserGrantStatus;
  lastLeaseAt: number;
  reservedClientMessageId?: string;
  runId?: string;
  revokedReason?: string;
}

export class EmbeddedBrowserGrantError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 401 | 403 | 404 | 409 | 410 = 409,
  ) {
    super(message);
    this.name = 'EmbeddedBrowserGrantError';
  }
}

function safeSecretEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * In-memory Gateway mirror of Electron-signed embedded browser tab grants.
 * Grants are intentionally never persisted across Gateway restarts.
 */
export class EmbeddedBrowserGrantRegistry {
  private readonly grants = new Map<string, GatewayEmbeddedBrowserGrant>();
  private readonly byClientMessage = new Map<string, string>();
  private readonly byRunId = new Map<string, string>();

  constructor(private readonly getExpectedLaunchSecret: () => string | undefined = () => process.env[EMBEDDED_BROWSER_LAUNCH_ENV]) {}

  verifyLaunchSecret(provided: string | undefined): boolean {
    const expected = this.getExpectedLaunchSecret()?.trim();
    if (!expected || !provided) return false;
    return safeSecretEqual(expected, provided.trim());
  }

  createGrant(payload: EmbeddedBrowserGrantPayload): GatewayEmbeddedBrowserGrant {
    this.sweepExpired();
    const now = Date.now();
    if (payload.expiresAt <= now || payload.maxExpiresAt <= now) {
      throw new EmbeddedBrowserGrantError('GRANT_EXPIRED', 'Embedded browser grant is already expired.', 400);
    }
    const maxAllowed = now + EMBEDDED_BROWSER_MAX_RUN_TTL_MS + 30_000;
    const record: GatewayEmbeddedBrowserGrant = {
      ...payload,
      maxExpiresAt: Math.min(payload.maxExpiresAt, maxAllowed),
      status: 'pending',
      lastLeaseAt: now,
    };
    this.grants.set(record.grantId, record);
    return { ...record };
  }

  get(grantId: string): GatewayEmbeddedBrowserGrant | undefined {
    const grant = this.grants.get(grantId);
    if (!grant) return undefined;
    this.refreshExpiry(grant);
    return { ...grant };
  }

  reserveForClientMessage(params: {
    grantId: string;
    conversationId: string;
    transcriptId?: string;
    endpointId?: string;
    clientMessageId: string;
  }): GatewayEmbeddedBrowserGrant {
    this.sweepExpired();
    const grant = this.grants.get(params.grantId);
    if (!grant) {
      throw new EmbeddedBrowserGrantError('BROWSER_GRANT_INVALID', 'Embedded browser authorization was not found or expired. Re-authorize the right-hand tab.', 409);
    }
    this.refreshExpiry(grant);
    if (grant.status !== 'pending' && !(grant.status === 'active' && grant.reservedClientMessageId === params.clientMessageId)) {
      throw new EmbeddedBrowserGrantError('BROWSER_GRANT_INVALID', `Embedded browser authorization is no longer usable (${grant.status}).`, 409);
    }
    if (grant.conversationId !== params.conversationId) {
      throw new EmbeddedBrowserGrantError('BROWSER_GRANT_MISMATCH', 'Embedded browser authorization belongs to a different conversation.', 403);
    }
    if (params.transcriptId && grant.transcriptId !== params.transcriptId) {
      throw new EmbeddedBrowserGrantError('BROWSER_GRANT_MISMATCH', 'Conversation was reset after authorization. Re-authorize the tab.', 409);
    }
    if (params.endpointId && grant.endpointId !== params.endpointId) {
      throw new EmbeddedBrowserGrantError('BROWSER_GRANT_MISMATCH', 'Input must originate from the same desktop connection that authorized the tab.', 403);
    }
    if (grant.reservedClientMessageId && grant.reservedClientMessageId !== params.clientMessageId) {
      throw new EmbeddedBrowserGrantError('BROWSER_GRANT_USED', 'This embedded browser authorization is already reserved by another message.', 409);
    }
    grant.reservedClientMessageId = params.clientMessageId;
    this.byClientMessage.set(`${params.conversationId}:${params.clientMessageId}`, grant.grantId);
    return { ...grant };
  }

  bindToRun(params: {
    conversationId: string;
    clientMessageId: string;
    runId: string;
  }): GatewayEmbeddedBrowserGrant | undefined {
    this.sweepExpired();
    const grantId = this.byClientMessage.get(`${params.conversationId}:${params.clientMessageId}`);
    if (!grantId) return undefined;
    const grant = this.grants.get(grantId);
    if (!grant) return undefined;
    this.refreshExpiry(grant);
    if (grant.status !== 'pending' && !(grant.status === 'active' && grant.runId === params.runId)) {
      throw new EmbeddedBrowserGrantError('BROWSER_GRANT_EXPIRED', 'Embedded browser authorization expired or was revoked before execution started.', 409);
    }
    if (grant.runId && grant.runId !== params.runId) {
      throw new EmbeddedBrowserGrantError('BROWSER_GRANT_USED', 'Embedded browser authorization was already bound to another run.', 409);
    }
    const now = Date.now();
    grant.status = 'active';
    grant.runId = params.runId;
    grant.lastLeaseAt = now;
    grant.expiresAt = Math.min(grant.maxExpiresAt, now + EMBEDDED_BROWSER_MAX_RUN_TTL_MS);
    this.byRunId.set(params.runId, grant.grantId);
    return { ...grant };
  }

  hasReservedClientMessage(conversationId: string, clientMessageId: string): boolean {
    return this.byClientMessage.has(`${conversationId}:${clientMessageId}`);
  }

  getActiveForRun(conversationId: string, runId: string): GatewayEmbeddedBrowserGrant | undefined {
    const grantId = this.byRunId.get(runId);
    if (!grantId) return undefined;
    const grant = this.grants.get(grantId);
    if (!grant || grant.conversationId !== conversationId) return undefined;
    this.refreshExpiry(grant);
    if (grant.status !== 'active') return undefined;
    return { ...grant };
  }

  getActiveForConversation(conversationId: string): GatewayEmbeddedBrowserGrant | undefined {
    for (const grant of this.grants.values()) {
      if (grant.conversationId !== conversationId) continue;
      this.refreshExpiry(grant);
      if (grant.status === 'active') return { ...grant };
    }
    return undefined;
  }

  renewLease(grantId: string, epoch: number): GatewayEmbeddedBrowserGrant {
    const grant = this.grants.get(grantId);
    if (!grant) throw new EmbeddedBrowserGrantError('NOT_FOUND', 'Grant not found.', 404);
    this.refreshExpiry(grant);
    if (!['pending', 'active'].includes(grant.status)) {
      throw new EmbeddedBrowserGrantError('GRANT_ENDED', `Grant is ${grant.status}.`, 410);
    }
    if (grant.epoch !== epoch) {
      throw new EmbeddedBrowserGrantError('EPOCH_MISMATCH', 'Grant epoch changed.', 409);
    }
    grant.lastLeaseAt = Date.now();
    return { ...grant };
  }

  pauseGrant(grantId: string, epoch: number, reason: string): GatewayEmbeddedBrowserGrant | undefined {
    const grant = this.grants.get(grantId);
    if (!grant) return undefined;
    grant.epoch = Math.max(grant.epoch + 1, epoch);
    grant.status = 'paused';
    grant.revokedReason = reason;
    return { ...grant };
  }

  revokeGrant(grantId: string, reason: string, epoch?: number): GatewayEmbeddedBrowserGrant | undefined {
    const grant = this.grants.get(grantId);
    if (!grant) return undefined;
    grant.epoch = Math.max(grant.epoch + 1, epoch ?? grant.epoch + 1);
    grant.status = 'revoked';
    grant.revokedReason = reason;
    if (grant.runId) this.byRunId.delete(grant.runId);
    if (grant.reservedClientMessageId) {
      this.byClientMessage.delete(`${grant.conversationId}:${grant.reservedClientMessageId}`);
    }
    return { ...grant };
  }

  releaseForRun(runId: string, reason = 'run_settled'): void {
    const grantId = this.byRunId.get(runId);
    if (!grantId) return;
    this.byRunId.delete(runId);
    const grant = this.grants.get(grantId);
    if (grant && ['pending', 'active'].includes(grant.status)) {
      grant.status = 'revoked';
      grant.epoch += 1;
      grant.revokedReason = reason;
    }
  }

  revokeForEndpoint(endpointId: string, reason = 'endpoint_disconnected'): void {
    for (const grant of this.grants.values()) {
      if (grant.endpointId === endpointId && ['pending', 'active'].includes(grant.status)) {
        this.revokeGrant(grant.grantId, reason);
      }
    }
  }

  revokeForConversation(conversationId: string, reason = 'conversation_reset'): void {
    for (const grant of this.grants.values()) {
      if (grant.conversationId === conversationId && ['pending', 'active'].includes(grant.status)) {
        this.revokeGrant(grant.grantId, reason);
      }
    }
  }

  private refreshExpiry(grant: GatewayEmbeddedBrowserGrant): void {
    if (!['pending', 'active'].includes(grant.status)) return;
    const now = Date.now();
    const leaseTimedOut = grant.status === 'active' && (now - grant.lastLeaseAt > EMBEDDED_BROWSER_LEASE_TIMEOUT_MS);
    if (now > grant.expiresAt || now > grant.maxExpiresAt || leaseTimedOut) {
      grant.status = 'expired';
      grant.revokedReason = leaseTimedOut ? 'lease_timeout' : 'grant_expired';
      if (grant.runId) this.byRunId.delete(grant.runId);
    }
  }

  private sweepExpired(): void {
    const now = Date.now();
    for (const [id, grant] of this.grants) {
      this.refreshExpiry(grant);
      if (['revoked', 'expired'].includes(grant.status) && now - grant.issuedAt > EMBEDDED_BROWSER_MAX_RUN_TTL_MS * 2) {
        this.grants.delete(id);
      }
    }
  }
}

export type EmbeddedBrowserGrantModeType = EmbeddedBrowserGrantMode;
