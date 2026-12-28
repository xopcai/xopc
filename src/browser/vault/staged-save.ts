import type { BrowserVaultEntryMeta, BrowserVaultPolicy, BrowserVaultService } from './browser-vault.js';

const STAGED_VAULT_TTL_MS = 60 * 60 * 1000;

export interface StagedVaultCredential {
  conversationId: string;
  assistanceId: string;
  origin: string;
  username: string;
  password: string;
  label?: string;
  totpSecret?: string;
  policy?: BrowserVaultPolicy;
  actorKind: string;
  actorLabel?: string;
  stagedAtMs: number;
}

export type StagedVaultFollowUpOutcome = 'accepted' | 'rejected' | 'abandoned';

export interface StagedVaultSettlementResult {
  saved: number;
  discarded: number;
  savedEntry?: BrowserVaultEntryMeta;
}

/**
 * Holds user-entered credentials in memory until the follow-up browser turn confirms
 * the target site did not reject them, preventing wrong passwords from polluting Vault.
 */
export class StagedVaultSaveStore {
  private readonly entries = new Map<string, StagedVaultCredential>();

  stage(entry: Omit<StagedVaultCredential, 'stagedAtMs'>, nowMs = Date.now()): void {
    this.pruneExpired(nowMs);
    this.entries.set(entry.conversationId, { ...entry, stagedAtMs: nowMs });
  }

  has(conversationId: string, nowMs = Date.now()): boolean {
    this.pruneExpired(nowMs);
    return this.entries.has(conversationId);
  }

  settle(
    conversationId: string,
    outcome: StagedVaultFollowUpOutcome,
    vault: BrowserVaultService,
    nowMs = Date.now(),
  ): StagedVaultSettlementResult {
    this.pruneExpired(nowMs);
    const staged = this.entries.get(conversationId);
    if (!staged) return { saved: 0, discarded: 0 };
    this.entries.delete(conversationId);

    if (outcome !== 'accepted') {
      return { saved: 0, discarded: 1 };
    }

    const trimmedTotp = staged.totpSecret?.trim();
    const existing = vault.list(staged.origin).find((item) => item.username === staged.username);
    const stored = existing
      ? vault.update(existing.id, {
          password: staged.password,
          ...(staged.label !== undefined ? { label: staged.label } : {}),
          ...(trimmedTotp ? { totpSecret: trimmedTotp } : {}),
          ...(staged.policy !== undefined ? { policy: staged.policy } : {}),
        })
      : vault.create({
          origin: staged.origin,
          label: staged.label,
          username: staged.username,
          password: staged.password,
          ...(trimmedTotp ? { totpSecret: trimmedTotp } : {}),
          policy: staged.policy,
        });

    vault.recordAudit({
      action: existing ? 'update' : 'takeover_save',
      origin: stored.origin,
      credentialId: stored.id,
      conversationId,
      actorKind: staged.actorKind,
      actorLabel: staged.actorLabel,
      outcome: 'ok',
      detail: `staged_verified policy=${stored.policy}`,
    });
    return { saved: 1, discarded: 0, savedEntry: stored };
  }

  clear(conversationId?: string): void {
    if (conversationId) {
      this.entries.delete(conversationId);
    } else {
      this.entries.clear();
    }
  }

  private pruneExpired(nowMs: number): void {
    for (const [key, item] of this.entries.entries()) {
      if (nowMs - item.stagedAtMs >= STAGED_VAULT_TTL_MS) {
        this.entries.delete(key);
      }
    }
  }
}

export const stagedVaultSaves = new StagedVaultSaveStore();
