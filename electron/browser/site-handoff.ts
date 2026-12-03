import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http, { type Server } from 'node:http';
import type { SiteSessionHandoffProvider, SiteSessionHandoffState } from '@xopcai/browser-control-contract/embedded';

const HANDOFF_TTL_MS = 3 * 60_000;

interface ActiveHandoffTransaction {
  state: SiteSessionHandoffState;
  provider: SiteSessionHandoffProvider;
  nonce: string;
  codeVerifier: string;
  originalUrl: string;
  pendingRedeemUrl?: string;
  pendingAccount?: string;
  server?: Server;
  closeCallback?: () => void;
  timer?: ReturnType<typeof setTimeout>;
}

export interface SiteSessionHandoffHostDeps {
  openExternalUrl: (url: string) => Promise<void>;
  navigateTab: (tabId: string, url: string) => Promise<void>;
  getTabUrl: (tabId: string) => string | undefined;
  getExistingAccountHint?: (tabId: string) => Promise<string | undefined>;
  verifyLandedAccount?: (tabId: string, expectedOrigin: string, expectedAccount?: string) => Promise<{ ok: boolean; verifiedAccount?: string }>;
  pauseTabControl: (tabId: string, reason: string) => void;
  onStateChanged: (tabId: string, state: SiteSessionHandoffState | undefined) => void;
  /** Optional override for loopback callback binding in sandboxed unit tests. */
  createCallbackEndpoint?: (onCallbackUrl: (rawUrl: string) => Promise<{ status: number; title: string; body: string }>) => Promise<{ callbackUrl: string; close: () => void }>;
}

function sha256Base64Url(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

function fillTemplate(template: string, params: Record<string, string>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key: string) =>
    key === 'origin' ? (params[key] ?? '') : encodeURIComponent(params[key] ?? ''),
  );
}

/**
 * Phase 2 · Manages short-lived, one-time external-browser-to-embedded-tab
 * session handoff transactions for first-party, partnered, and enterprise IdP sites.
 *
 * Security invariants:
 * - Tokens/nonces never enter chat history, Agent context, or Gateway broadcasts.
 * - Final landing URL is strictly restricted to the provider's allowlisted origins.
 * - Active Agent grants on the tab are paused before handoff begins.
 * - Account switch conflicts require explicit user confirmation before redeeming.
 */
export class SiteSessionHandoffManager {
  private readonly providers = new Map<string, SiteSessionHandoffProvider>();
  private readonly transactionsByTab = new Map<string, ActiveHandoffTransaction>();

  constructor(private readonly deps: SiteSessionHandoffHostDeps, initialProviders: SiteSessionHandoffProvider[] = []) {
    for (const provider of initialProviders) {
      this.registerProvider(provider);
    }
  }

  registerProvider(provider: SiteSessionHandoffProvider): void {
    const normalizedOrigins = provider.origins.map((origin) => new URL(origin).origin);
    this.providers.set(provider.id, { ...provider, origins: normalizedOrigins });
  }

  unregisterProvider(providerId: string): void {
    this.providers.delete(providerId);
  }

  matchProviderForUrl(rawUrl: string | undefined): SiteSessionHandoffProvider | undefined {
    if (!rawUrl) return undefined;
    let origin: string;
    try {
      origin = new URL(rawUrl).origin;
    } catch {
      return undefined;
    }
    for (const provider of this.providers.values()) {
      if (provider.origins.includes(origin)) return provider;
    }
    return undefined;
  }

  getState(tabId: string): SiteSessionHandoffState | undefined {
    const active = this.transactionsByTab.get(tabId);
    return active ? { ...active.state } : undefined;
  }

  async start(tabId: string): Promise<SiteSessionHandoffState> {
    const currentUrl = this.deps.getTabUrl(tabId);
    const provider = this.matchProviderForUrl(currentUrl);
    if (!currentUrl || !provider) {
      throw new Error('This site does not have an enabled session handoff integration.');
    }
    const origin = new URL(currentUrl).origin;
    this.cancel(tabId, 'superseded');
    this.deps.pauseTabControl(tabId, 'session_handoff_started');

    const transactionId = randomUUID();
    const nonce = randomBytes(24).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = sha256Base64Url(codeVerifier);
    const now = Date.now();
    const state: SiteSessionHandoffState = {
      transactionId,
      providerId: provider.id,
      tabId,
      origin,
      status: 'pending_external_confirm',
      startedAt: now,
      expiresAt: now + HANDOFF_TTL_MS,
    };

    const tx: ActiveHandoffTransaction = {
      state,
      provider,
      nonce,
      codeVerifier,
      originalUrl: currentUrl,
    };

    const callbackUrl = await this.startLoopbackCallbackServer(tx);
    tx.timer = setTimeout(() => {
      if (this.transactionsByTab.get(tabId) !== tx) return;
      this.cleanupServer(tx);
      tx.state.status = 'expired';
      tx.state.error = 'Session handoff timed out. Your current page was left unchanged.';
      this.deps.onStateChanged(tabId, { ...tx.state });
    }, HANDOFF_TTL_MS);
    tx.timer.unref?.();

    this.transactionsByTab.set(tabId, tx);
    this.deps.onStateChanged(tabId, { ...tx.state });

    const externalUrl = fillTemplate(provider.startUrlTemplate, {
      origin,
      transactionId,
      nonce,
      codeChallenge,
      callbackUrl,
      returnUrl: currentUrl,
    });
    const parsedExternal = new URL(externalUrl);
    if (!['http:', 'https:'].includes(parsedExternal.protocol)) {
      this.cancel(tabId, 'invalid_provider_url');
      throw new Error('Invalid external handoff URL.');
    }
    await this.deps.openExternalUrl(parsedExternal.href);
    return { ...tx.state };
  }

  private async handleCallbackUrl(tx: ActiveHandoffTransaction, rawUrl: string): Promise<{ status: number; title: string; body: string }> {
    const url = new URL(rawUrl, 'http://127.0.0.1');
    if (url.pathname !== '/handoff/callback') {
      return { status: 404, title: 'Not found', body: 'Invalid handoff callback path.' };
    }
    const receivedTx = url.searchParams.get('transactionId') ?? url.searchParams.get('state') ?? '';
    const receivedNonce = url.searchParams.get('nonce') ?? '';
    const errorParam = url.searchParams.get('error');
    if (receivedTx !== tx.state.transactionId || (receivedNonce && receivedNonce !== tx.nonce)) {
      return { status: 400, title: 'Invalid transaction', body: 'This handoff request is invalid or expired.' };
    }
    if (errorParam) {
      this.cleanupServer(tx);
      tx.state.status = errorParam === 'access_denied' || errorParam === 'cancelled' ? 'cancelled' : 'failed';
      tx.state.error = errorParam === 'access_denied' || errorParam === 'cancelled'
        ? 'Login handoff was cancelled in the external browser.'
        : `Site declined session handoff (${errorParam}).`;
      this.deps.onStateChanged(tx.state.tabId, { ...tx.state });
      return { status: 200, title: 'Cancelled', body: 'You can return to xopc.' };
    }
    const token = url.searchParams.get('token') ?? url.searchParams.get('code') ?? '';
    const account = url.searchParams.get('account') ?? undefined;
    if (!token) {
      return { status: 400, title: 'Missing handoff token', body: 'The site did not supply a handoff token.' };
    }
    await this.handleExternalConfirmation(tx, token, account);
    return { status: 200, title: 'Confirmed', body: 'Return to xopc — establishing your session in the right-hand browser.' };
  }

  private async startLoopbackCallbackServer(tx: ActiveHandoffTransaction): Promise<string> {
    if (this.deps.createCallbackEndpoint) {
      const endpoint = await this.deps.createCallbackEndpoint((rawUrl) => this.handleCallbackUrl(tx, rawUrl));
      tx.closeCallback = endpoint.close;
      return endpoint.callbackUrl;
    }
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const sendHtml = (status: number, title: string, body: string) => {
          res.writeHead(status, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="font-family:system-ui;padding:32px;text-align:center"><h2>${title}</h2><p>${body}</p></body></html>`);
        };
        void this.handleCallbackUrl(tx, req.url ?? '/')
          .then((result) => sendHtml(result.status, result.title, result.body))
          .catch(() => sendHtml(500, 'Handoff failed', 'Return to xopc and try again.'));
      });

      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        tx.server = server;
        const addr = server.address() as { port: number };
        resolve(`http://127.0.0.1:${addr.port}/handoff/callback`);
      });
    });
  }

  private async handleExternalConfirmation(
    tx: ActiveHandoffTransaction,
    token: string,
    account?: string,
  ): Promise<void> {
    if (this.transactionsByTab.get(tx.state.tabId) !== tx) return;
    if (tx.state.status !== 'pending_external_confirm') return;
    if (Date.now() > tx.state.expiresAt) {
      this.cleanupServer(tx);
      tx.state.status = 'expired';
      tx.state.error = 'Session handoff expired before completion.';
      this.deps.onStateChanged(tx.state.tabId, { ...tx.state });
      return;
    }

    this.cleanupServer(tx);
    const redeemUrl = fillTemplate(tx.provider.redeemUrlTemplate, {
      origin: tx.state.origin,
      token,
      transactionId: tx.state.transactionId,
      codeVerifier: tx.codeVerifier,
      returnUrl: tx.originalUrl,
    });

    let parsedRedeem: URL;
    try {
      parsedRedeem = new URL(redeemUrl);
    } catch {
      tx.state.status = 'failed';
      tx.state.error = 'Invalid redeem URL returned by provider.';
      this.deps.onStateChanged(tx.state.tabId, { ...tx.state });
      return;
    }
    if (!tx.provider.origins.includes(parsedRedeem.origin)) {
      tx.state.status = 'failed';
      tx.state.error = `Blocked handoff landing on unauthorized origin ${parsedRedeem.origin}.`;
      this.deps.onStateChanged(tx.state.tabId, { ...tx.state });
      return;
    }

    const existingAccount = await this.deps.getExistingAccountHint?.(tx.state.tabId).catch(() => undefined);
    if (existingAccount && account && existingAccount.toLowerCase() !== account.toLowerCase()) {
      tx.pendingRedeemUrl = parsedRedeem.href;
      tx.pendingAccount = account;
      tx.state.status = 'conflict';
      tx.state.accountHint = account;
      tx.state.error = `Tab is currently signed in as ${existingAccount}. Confirm switching to ${account}?`;
      this.deps.onStateChanged(tx.state.tabId, { ...tx.state });
      return;
    }

    await this.redeemOnTab(tx, parsedRedeem.href, account);
  }

  async confirmAccountSwitch(tabId: string, transactionId: string, allow: boolean): Promise<SiteSessionHandoffState> {
    const tx = this.transactionsByTab.get(tabId);
    if (!tx || tx.state.transactionId !== transactionId || tx.state.status !== 'conflict') {
      throw new Error('No pending account conflict to confirm.');
    }
    if (!allow || !tx.pendingRedeemUrl) {
      tx.pendingRedeemUrl = undefined;
      tx.state.status = 'cancelled';
      tx.state.error = 'Kept the existing logged-in account.';
      this.deps.onStateChanged(tabId, { ...tx.state });
      return { ...tx.state };
    }
    this.deps.pauseTabControl(tabId, 'account_switch_confirmed');
    const url = tx.pendingRedeemUrl;
    const account = tx.pendingAccount;
    tx.pendingRedeemUrl = undefined;
    await this.redeemOnTab(tx, url, account);
    return { ...tx.state };
  }

  private async redeemOnTab(
    tx: ActiveHandoffTransaction,
    redeemUrl: string,
    expectedAccount?: string,
  ): Promise<void> {
    tx.state.status = 'verifying';
    tx.state.accountHint = expectedAccount;
    tx.state.error = undefined;
    this.deps.onStateChanged(tx.state.tabId, { ...tx.state });

    try {
      await this.deps.navigateTab(tx.state.tabId, redeemUrl);
      const verification = this.deps.verifyLandedAccount
        ? await this.deps.verifyLandedAccount(tx.state.tabId, tx.state.origin, expectedAccount)
        : { ok: true, verifiedAccount: expectedAccount };
      if (!verification.ok) {
        tx.state.status = 'failed';
        tx.state.error = 'Site did not confirm a signed-in session in the right-hand tab. Please complete verification or sign in directly.';
      } else {
        tx.state.status = 'completed';
        tx.state.verifiedAccount = verification.verifiedAccount ?? expectedAccount;
      }
    } catch (error) {
      tx.state.status = 'failed';
      tx.state.error = error instanceof Error ? error.message : 'Session handoff failed.';
    }
    clearTimeout(tx.timer);
    this.deps.onStateChanged(tx.state.tabId, { ...tx.state });
  }

  cancel(tabId: string, reason = 'cancelled'): void {
    const tx = this.transactionsByTab.get(tabId);
    if (!tx) return;
    clearTimeout(tx.timer);
    this.cleanupServer(tx);
    this.transactionsByTab.delete(tabId);
    if (['pending_external_confirm', 'conflict', 'verifying'].includes(tx.state.status)) {
      tx.state.status = 'cancelled';
      tx.state.error = reason === 'superseded' ? undefined : 'Session handoff cancelled.';
      this.deps.onStateChanged(tabId, { ...tx.state });
    }
  }

  dispose(): void {
    for (const tabId of [...this.transactionsByTab.keys()]) {
      this.cancel(tabId, 'disposed');
    }
  }

  private cleanupServer(tx: ActiveHandoffTransaction): void {
    tx.closeCallback?.();
    tx.closeCallback = undefined;
    if (!tx.server) return;
    try {
      tx.server.close();
    } catch {
      /* ignore */
    }
    tx.server = undefined;
  }
}
