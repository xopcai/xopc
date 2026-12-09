import { randomUUID, sign } from 'node:crypto';
import { dialog, type BrowserWindow } from 'electron';
import {
  EMBEDDED_BROWSER_LAUNCH_HEADER,
  EMBEDDED_BROWSER_LEASE_HEARTBEAT_MS,
  EMBEDDED_BROWSER_MAX_RUN_TTL_MS,
  EMBEDDED_BROWSER_PENDING_TTL_MS,
  embeddedBrowserGrantSigningPayload,
  embeddedBrowserLeaseSigningPayload,
  embeddedBrowserResumeSigningPayload,
  embeddedBrowserRevokeSigningPayload,
  embeddedBrowserTakeoverSigningPayload,
  type EmbeddedBrowserGrantMode,
} from '@xopcai/browser-control-contract/embedded';
import type { EndpointTurnClaim } from '@xopcai/endpoint-tools-protocol';

import { getElectronShellLanguage } from '../ipc/system-settings-ipc.js';
import type { DesktopGatewayTarget } from '../gateway/desktop-transport.js';
import { localGatewayOrigin } from '../gateway/local-connection.js';
import type {
  EmbeddedBrowserControlBridge,
  EmbeddedBrowserService,
  EmbeddedTabGrantRecord,
} from './browser-host.js';
import type {
  EmbeddedBrowserAvailability,
  EmbeddedBrowserGrantResult,
} from './types.js';

export interface DesktopEmbeddedBrowserSessionInfo {
  gatewayId: string;
  principalId: string;
  privateKey: string;
  claim: EndpointTurnClaim;
  connectionInstanceId: string;
  supported: boolean;
}

export interface DesktopEmbeddedBrowserBridgeDeps {
  embeddedBrowser: EmbeddedBrowserService;
  window: () => BrowserWindow | null;
  connection: () => (DesktopGatewayTarget | { port: number; token: string }) | undefined;
  launchSecret: () => string | undefined;
  session: () => DesktopEmbeddedBrowserSessionInfo | undefined;
  signal: AbortSignal;
}

function signPayload(privateKey: string, payload: string): string {
  return sign('sha256', Buffer.from(payload), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
}

export class DesktopEmbeddedBrowserControlBridge implements EmbeddedBrowserControlBridge {
  private readonly leaseTimers = new Map<string, ReturnType<typeof setInterval>>();

  constructor(private readonly deps: DesktopEmbeddedBrowserBridgeDeps) {}

  private resolveBaseAndToken(): { base: string; token: string; isLocal: boolean } | null {
    const conn = this.deps.connection();
    if (!conn) return null;
    const isLocal = !('scope' in conn) || conn.scope === 'local';
    const base = 'origin' in conn ? conn.origin : localGatewayOrigin(conn);
    return { base, token: conn.token, isLocal };
  }

  private async gatewayJson(
    method: 'POST' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<{ ok: boolean; status: number; data: Record<string, unknown> | null }> {
    const target = this.resolveBaseAndToken();
    const secret = this.deps.launchSecret();
    if (!target || !secret) {
      return { ok: false, status: 503, data: { error: { code: 'UNAVAILABLE', message: 'Local embedded Gateway is unavailable.' } } };
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${target.token}`,
      [EMBEDDED_BROWSER_LAUNCH_HEADER]: secret,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    };
    const response = await fetch(target.base + path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.any([this.deps.signal, AbortSignal.timeout(10_000)]),
    });
    const data = await response.json().catch(() => null) as Record<string, unknown> | null;
    return { ok: response.ok, status: response.status, data };
  }

  async availability(): Promise<EmbeddedBrowserAvailability> {
    const target = this.resolveBaseAndToken();
    if (!target) {
      return { available: false, reason: 'disconnected', detail: 'Gateway is not connected.' };
    }
    if (!target.isLocal) {
      return { available: false, reason: 'remote_gateway', detail: 'Embedded tab control is currently available only with the local embedded Gateway.' };
    }
    if (!this.deps.launchSecret()) {
      return {
        available: false,
        reason: 'reused_gateway',
        detail: 'Connected to an external local Gateway. Restart into desktop embedded Gateway mode to use embedded tab control.',
      };
    }
    const sess = this.deps.session();
    if (!sess) {
      return { available: false, reason: 'disconnected', detail: 'Desktop endpoint is reconnecting to Gateway.' };
    }
    if (!sess.supported) {
      return { available: false, reason: 'unsupported_gateway', detail: 'Current Gateway version does not support embedded tab control.' };
    }
    return { available: true };
  }

  private async fetchConversationTranscriptId(conversationId: string): Promise<string | null> {
    const target = this.resolveBaseAndToken();
    if (!target) return null;
    const response = await fetch(`${target.base}/api/sessions/${encodeURIComponent(conversationId)}`, {
      headers: { Authorization: `Bearer ${target.token}` },
      redirect: 'error',
      signal: AbortSignal.any([this.deps.signal, AbortSignal.timeout(8_000)]),
    });
    if (!response.ok) return null;
    const body = await response.json().catch(() => null) as {
      transcriptId?: string;
      session?: { transcriptId?: string };
      payload?: { transcriptId?: string; session?: { transcriptId?: string } };
    } | null;
    return (
      body?.transcriptId
      ?? body?.session?.transcriptId
      ?? body?.payload?.transcriptId
      ?? body?.payload?.session?.transcriptId
      ?? null
    );
  }

  private async confirmNativeGrant(
    win: BrowserWindow,
    origin: string,
    mode: EmbeddedBrowserGrantMode,
    isResume: boolean,
  ): Promise<boolean> {
    const zh = getElectronShellLanguage().startsWith('zh');
    const modeLabel = mode === 'read'
      ? (zh ? '只读观察与滚动' : 'Read-only observe & scroll')
      : (zh ? '允许页面操作（高风险提交仍需人工确认）' : 'Allow page actions (high-impact submits still require you)');
    const title = zh
      ? (isResume ? '继续交给 Agent 操作当前标签' : '授权 Agent 使用右侧标签')
      : (isResume ? 'Continue embedded tab control' : 'Allow Agent on right-hand tab');
    const message = zh
      ? `允许当前对话的 Agent 在本轮任务中访问「${origin}」？`
      : `Allow the current conversation Agent to access “${origin}” for this turn?`;
    const detail = zh
      ? `权限模式：${modeLabel}\n绑定范围：仅当前标签页、当前站点与本轮任务。Agent 将看到完成任务所需的可见页面内容；你可以随时点击「我来操作」或「停止授权」接管。`
      : `Mode: ${modeLabel}\nScope: this tab, exact origin, and this turn only. The Agent will see required visible page contents; you can take over or revoke access at any time.`;
    const answer = await dialog.showMessageBox(win, {
      type: 'question',
      title,
      message,
      detail,
      buttons: zh ? ['取消', isResume ? '继续授权' : '允许本轮访问'] : ['Cancel', isResume ? 'Resume access' : 'Allow for this turn'],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
      signal: this.deps.signal,
    });
    return answer.response === 1;
  }

  private startLeaseHeartbeat(grantId: string): void {
    this.stopLeaseHeartbeat(grantId);
    const timer = setInterval(() => {
      void this.renewLease(grantId);
    }, EMBEDDED_BROWSER_LEASE_HEARTBEAT_MS);
    timer.unref?.();
    this.leaseTimers.set(grantId, timer);
  }

  stopLeaseHeartbeat(grantId: string): void {
    const existing = this.leaseTimers.get(grantId);
    if (existing) {
      clearInterval(existing);
      this.leaseTimers.delete(grantId);
    }
  }

  stopAllLeases(): void {
    for (const grantId of [...this.leaseTimers.keys()]) {
      this.stopLeaseHeartbeat(grantId);
    }
  }

  private async renewLease(grantId: string): Promise<void> {
    const host = this.deps.embeddedBrowser.getActiveHost();
    const grant = host?.getGrantById(grantId);
    const sess = this.deps.session();
    if (!grant || !sess || !['pending', 'active'].includes(grant.status)) {
      this.stopLeaseHeartbeat(grantId);
      return;
    }
    const signedAt = Date.now();
    const payload = embeddedBrowserLeaseSigningPayload({
      grantId: grant.grantId,
      gatewayId: sess.gatewayId,
      principalId: sess.principalId,
      endpointId: sess.claim.endpointId,
      connectionInstanceId: sess.connectionInstanceId,
      epoch: grant.epoch,
      signedAt,
    });
    const signature = signPayload(sess.privateKey, payload);
    const res = await this.gatewayJson('POST', `/api/browser/embedded/grants/${encodeURIComponent(grant.grantId)}/lease`, {
      origin: sess.claim,
      epoch: grant.epoch,
      signedAt,
      signature,
    }).catch(() => ({ ok: false, status: 0, data: null }));
    if (res.ok) {
      host?.touchGrantLease(grantId);
    } else if (res.status === 404 || res.status === 409 || res.status === 410) {
      this.stopLeaseHeartbeat(grantId);
      host?.revokeGrantForTab(grant.tabId, 'gateway_grant_ended');
    }
  }

  private async issueSignedGrant(input: {
    tabId: string;
    conversationId: string;
    mode: EmbeddedBrowserGrantMode;
    isResume: boolean;
  }): Promise<EmbeddedBrowserGrantResult> {
    const avail = await this.availability();
    if (!avail.available) {
      return { ok: false, code: avail.reason ?? 'UNAVAILABLE', message: avail.detail ?? 'Embedded browser control is unavailable.' };
    }
    const win = this.deps.window();
    const host = this.deps.embeddedBrowser.getActiveHost();
    const sessBefore = this.deps.session();
    const secretBefore = this.deps.launchSecret();
    if (!win || win.isDestroyed() || !host || !sessBefore || !secretBefore) {
      return { ok: false, code: 'UNAVAILABLE', message: 'Main application window or embedded browser host is unavailable.' };
    }

    const before = host.inspectTabForGrant(input.tabId);
    if (!before) {
      return { ok: false, code: 'INVALID_TAB', message: 'Open an HTTP/HTTPS webpage in the right-hand browser before handing it to the Agent.' };
    }
    if (!before.visible) {
      return { ok: false, code: 'TAB_NOT_VISIBLE', message: 'Keep the target right-hand browser tab visible to authorize Agent access.' };
    }

    const transcriptId = await this.fetchConversationTranscriptId(input.conversationId);
    if (!transcriptId) {
      return { ok: false, code: 'CONVERSATION_NOT_FOUND', message: 'Conversation must exist on Gateway before granting embedded browser access.' };
    }

    const confirmed = await this.confirmNativeGrant(win, before.origin, input.mode, input.isResume);
    if (!confirmed) {
      return { ok: false, code: 'CANCELLED', message: 'Authorization was cancelled.', cancelled: true };
    }

    // Re-validate tab, origin, document generation, window, session, and launch credential AFTER confirmation.
    const after = host.inspectTabForGrant(input.tabId);
    const sessAfter = this.deps.session();
    const secretAfter = this.deps.launchSecret();
    if (
      !after
      || !after.visible
      || after.origin !== before.origin
      || after.documentGeneration !== before.documentGeneration
      || !sessAfter
      || sessAfter.connectionInstanceId !== sessBefore.connectionInstanceId
      || sessAfter.gatewayId !== sessBefore.gatewayId
      || secretAfter !== secretBefore
    ) {
      return { ok: false, code: 'TARGET_CHANGED', message: 'The page, window, or Gateway connection changed during confirmation. Try again.' };
    }

    const now = Date.now();
    const grantId = randomUUID();
    const expiresAt = now + EMBEDDED_BROWSER_PENDING_TTL_MS;
    const maxExpiresAt = now + EMBEDDED_BROWSER_MAX_RUN_TTL_MS;
    const grantPayload = {
      grantId,
      gatewayId: sessAfter.gatewayId,
      principalId: sessAfter.principalId,
      endpointId: sessAfter.claim.endpointId,
      connectionInstanceId: sessAfter.connectionInstanceId,
      conversationId: input.conversationId,
      transcriptId,
      tabId: after.tabId,
      documentGeneration: after.documentGeneration,
      origin: after.origin,
      mode: input.mode,
      epoch: 1,
      issuedAt: now,
      expiresAt,
      maxExpiresAt,
    };
    const signature = signPayload(sessAfter.privateKey, embeddedBrowserGrantSigningPayload(grantPayload));

    const res = await this.gatewayJson('POST', '/api/browser/embedded/grants', {
      origin: sessAfter.claim,
      grant: grantPayload,
      signature,
    });
    if (!res.ok) {
      const errObj = (res.data?.error ?? {}) as { code?: string; message?: string };
      return {
        ok: false,
        code: errObj.code ?? `HTTP_${res.status}`,
        message: errObj.message ?? `Gateway rejected embedded browser grant (${res.status}).`,
      };
    }

    host.registerLocalGrant({
      grantId,
      tabId: after.tabId,
      conversationId: input.conversationId,
      transcriptId,
      origin: after.origin,
      mode: input.mode,
      documentGeneration: after.documentGeneration,
      issuedAt: now,
      expiresAt,
      maxExpiresAt,
    });
    this.startLeaseHeartbeat(grantId);
    return {
      ok: true,
      grantId,
      tabId: after.tabId,
      origin: after.origin,
      mode: input.mode,
      conversationId: input.conversationId,
      expiresAt,
    };
  }

  requestGrant(input: { tabId: string; conversationId: string; mode: EmbeddedBrowserGrantMode }): Promise<EmbeddedBrowserGrantResult> {
    return this.issueSignedGrant({ ...input, isResume: false });
  }

  async takeover(input: { tabId: string; reason?: string }): Promise<{ ok: boolean; waitId?: string; error?: string }> {
    const host = this.deps.embeddedBrowser.getActiveHost();
    if (!host) return { ok: false, error: 'Embedded browser host is unavailable.' };
    const reason = input.reason?.trim() || '用户接管了右侧浏览器标签。';
    const paused = host.pauseGrantForTab(input.tabId, reason);
    if (!paused) return { ok: true };
    this.stopLeaseHeartbeat(paused.grantId);

    const sess = this.deps.session();
    if (!sess) return { ok: true };
    const signedAt = Date.now();
    const signature = signPayload(
      sess.privateKey,
      embeddedBrowserTakeoverSigningPayload({
        conversationId: paused.conversationId,
        grantId: paused.grantId,
        gatewayId: sess.gatewayId,
        principalId: sess.principalId,
        endpointId: sess.claim.endpointId,
        connectionInstanceId: sess.connectionInstanceId,
        epoch: paused.epoch,
        reason,
        signedAt,
      }),
    );
    const res = await this.gatewayJson('POST', `/api/browser/embedded/assistance/${encodeURIComponent(paused.conversationId)}/takeover`, {
      origin: sess.claim,
      grantId: paused.grantId,
      epoch: paused.epoch,
      reason,
      signedAt,
      signature,
    }).catch(() => ({ ok: false, status: 0, data: null }));
    if (!res.ok) {
      const error = (res.data?.error as { message?: string } | undefined)?.message
        ?? 'Local tab was paused, but notifying the Gateway failed. Retry or stop the task.';
      return { ok: false, error };
    }
    const waitId = (res.data?.payload as { waitId?: string } | undefined)?.waitId;
    if (waitId) {
      host.markGrantNeedsUser(input.tabId, waitId, reason);
    }
    return { ok: true, ...(waitId ? { waitId } : {}) };
  }

  async resume(input: {
    tabId: string;
    conversationId: string;
    waitId?: string;
    mode?: EmbeddedBrowserGrantMode;
  }): Promise<EmbeddedBrowserGrantResult> {
    const host = this.deps.embeddedBrowser.getActiveHost();
    const existing = host?.getTabGrant(input.tabId);
    const waitId = input.waitId ?? existing?.assistanceWaitId;
    const mode = input.mode ?? existing?.mode ?? 'act';
    const granted = await this.issueSignedGrant({
      tabId: input.tabId,
      conversationId: input.conversationId,
      mode,
      isResume: true,
    });
    if (!granted.ok) return granted;

    if (waitId) {
      const sess = this.deps.session();
      if (!sess) {
        await this.stopGrant({ tabId: input.tabId, reason: 'resume_session_lost' });
        return { ok: false, code: 'UNAVAILABLE', message: 'Desktop endpoint disconnected during resume.' };
      }
      const signedAt = Date.now();
      const signature = signPayload(
        sess.privateKey,
        embeddedBrowserResumeSigningPayload({
          conversationId: input.conversationId,
          waitId,
          grantId: granted.grantId,
          gatewayId: sess.gatewayId,
          principalId: sess.principalId,
          endpointId: sess.claim.endpointId,
          connectionInstanceId: sess.connectionInstanceId,
          signedAt,
        }),
      );
      const res = await this.gatewayJson('POST', `/api/browser/embedded/assistance/${encodeURIComponent(input.conversationId)}/resume`, {
        origin: sess.claim,
        waitId,
        grantId: granted.grantId,
        signedAt,
        signature,
      });
      if (!res.ok) {
        await this.stopGrant({ tabId: input.tabId, reason: 'resume_rejected' });
        const errObj = (res.data?.error ?? {}) as { code?: string; message?: string };
        return {
          ok: false,
          code: errObj.code ?? `HTTP_${res.status}`,
          message: errObj.message ?? 'Failed to resume embedded browser assistance.',
        };
      }
    }
    return granted;
  }

  async stopGrant(input: { tabId: string; reason?: string }): Promise<{ ok: boolean }> {
    const host = this.deps.embeddedBrowser.getActiveHost();
    const reason = input.reason?.trim() || 'user_stop';
    const revoked = host?.revokeGrantForTab(input.tabId, reason);
    if (revoked) {
      this.stopLeaseHeartbeat(revoked.grantId);
      await this.notifyGatewayRevoke(revoked, reason);
    }
    return { ok: true };
  }

  async approveCrossOrigin(input: {
    tabId: string;
    allowNavigate: boolean;
    reauthorize?: boolean;
  }): Promise<{ ok: boolean; grantId?: string; error?: string }> {
    const host = this.deps.embeddedBrowser.getActiveHost();
    const grant = host?.getTabGrant(input.tabId);
    if (!host || !grant || grant.status !== 'cross_origin_blocked' || !grant.blockedUrl) {
      return { ok: false, error: 'No pending cross-origin navigation prompt.' };
    }
    const targetUrl = grant.blockedUrl;
    const conversationId = grant.conversationId;
    const mode = grant.mode;
    if (!input.allowNavigate) {
      host.pauseGrantForTab(input.tabId, 'cross_origin_declined');
      return { ok: true };
    }
    await this.stopGrant({ tabId: input.tabId, reason: 'cross_origin_switched' });
    host.navigate(input.tabId, targetUrl);
    if (!input.reauthorize) return { ok: true };
    const next = await this.requestGrant({ tabId: input.tabId, conversationId, mode });
    return next.ok ? { ok: true, grantId: next.grantId } : { ok: false, error: next.message };
  }

  async notifyGatewayRevoke(grant: EmbeddedTabGrantRecord, reason: string): Promise<void> {
    this.stopLeaseHeartbeat(grant.grantId);
    const sess = this.deps.session();
    if (!sess) return;
    const signedAt = Date.now();
    const signature = signPayload(
      sess.privateKey,
      embeddedBrowserRevokeSigningPayload({
        grantId: grant.grantId,
        gatewayId: sess.gatewayId,
        principalId: sess.principalId,
        endpointId: sess.claim.endpointId,
        connectionInstanceId: sess.connectionInstanceId,
        epoch: grant.epoch,
        reason,
        signedAt,
      }),
    );
    await this.gatewayJson('DELETE', `/api/browser/embedded/grants/${encodeURIComponent(grant.grantId)}`, {
      origin: sess.claim,
      epoch: grant.epoch,
      reason,
      signedAt,
      signature,
    }).catch(() => {});
  }
}
