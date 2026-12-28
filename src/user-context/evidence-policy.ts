import type { DatabaseSync } from 'node:sqlite';

import { getConversationRouting } from '../routing/session-key.js';
import { isOwnerIdentity } from './identity-bindings.js';
import { getUnderstandingConsent } from './sources/consent-repository.js';

export type SourceIntegrityResult = 'ok' | 'source_revoked' | 'source_changed';
export type ConsentReceiptCheckResult = 'ok' | 'source_revoked' | 'agent_not_allowed';

/** Verify that a conversation is an owner-owned direct session. */
export function isOwnerDirectConversation(conversationId: string): boolean {
  const routing = getConversationRouting(conversationId);
  return Boolean(routing && routing.peerKind === 'direct' && isOwnerIdentity(routing));
}

/** Verify that a linked source item still exists, is not deleted, and matches the recorded hash. */
export function verifySourceItemIntegrity(
  db: DatabaseSync,
  sourceItemId: string,
  linkedHash: string | null,
): SourceIntegrityResult {
  const source = db
    .prepare('SELECT content_hash, deleted_at FROM knowledge_source_items WHERE item_id = ?')
    .get(sourceItemId) as { content_hash: string; deleted_at: string | number | null } | undefined;
  if (!source || source.deleted_at) return 'source_revoked';
  if (linkedHash && linkedHash !== source.content_hash) return 'source_changed';
  return 'ok';
}

/** Verify that a consent receipt and its parent source grant are active and authorize the requested use. */
export function verifyActiveConsentReceipt(
  db: DatabaseSync,
  receiptId: string,
  requirements: {
    purpose?: string;
    domain?: string;
    agentId?: string;
  } = {},
): ConsentReceiptCheckResult {
  const consent = getUnderstandingConsent(receiptId);
  if (!consent || consent.revokedAt !== undefined) return 'source_revoked';
  if (requirements.purpose && !consent.purposes.includes(requirements.purpose)) return 'source_revoked';
  if (requirements.domain && !consent.allowedDomains.includes(requirements.domain)) return 'source_revoked';
  const grant = db
    .prepare('SELECT status FROM understanding_source_grants WHERE grant_id = ?')
    .get(consent.grantId) as { status: string } | undefined;
  if (grant?.status !== 'active') return 'source_revoked';
  if (requirements.agentId && consent.allowedAgentIds && !consent.allowedAgentIds.includes(requirements.agentId)) {
    return 'agent_not_allowed';
  }
  return 'ok';
}
