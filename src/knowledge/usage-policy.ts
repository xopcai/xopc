import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import {
  isOwnerDirectConversation,
  verifyActiveConsentReceipt,
  verifySourceItemIntegrity,
} from '../user-context/evidence-policy.js';
import type { KnowledgeItem, KnowledgeReadPolicy, KnowledgeVisibilityContext } from './domain.js';

export type KnowledgeExclusion = 'principal' | 'scope' | 'source_not_allowed' | 'expired'
  | 'conflicted' | 'sensitive' | 'evidence_missing' | 'source_revoked' | 'source_changed' | 'agent_not_allowed';

export function knowledgeContentSources(item: KnowledgeItem): Array<'memory' | 'local_import' | 'connector'> {
  if (item.source.kind === 'product_import') return ['local_import'];
  if (typeof item.source.sourceInstanceId === 'string' && item.source.sourceInstanceId.startsWith('local-folder:')) {
    return item.recordClass === 'memory' ? ['memory', 'local_import'] : ['local_import'];
  }
  if (item.recordClass === 'source_index' || item.source.sourceInstanceId || item.source.sourceRunId
    || item.source.consentReceiptId) return item.recordClass === 'memory' ? ['memory', 'connector'] : ['connector'];
  return ['memory'];
}

/** Source reliability affects how knowledge is described, never execution authority. */
export function knowledgeExclusion(item: KnowledgeItem, context: KnowledgeVisibilityContext,
  policy?: KnowledgeReadPolicy, asOf = Date.now()): KnowledgeExclusion | undefined {
  if (item.principalId !== 'local-owner') return 'principal';
  const visible = item.scope.type === 'global' || item.scope.id === ({ agent: context.agentId,
    workspace: context.workspaceId, project: context.projectId, session: context.conversationId,
  } as Record<string, string | undefined>)[item.scope.type];
  if (!visible || (policy && !policy.scopes.includes(item.scope.type))) return 'scope';
  if (policy && !knowledgeContentSources(item).every(source => policy.contentSources.includes(source))) return 'source_not_allowed';
  if (item.status !== 'active' || (item.validFrom !== undefined && item.validFrom > asOf)
    || (item.validTo !== undefined && item.validTo < asOf) || (item.expiresAt !== undefined && item.expiresAt < asOf)
    || (item.reviewAt !== undefined && item.reviewAt <= asOf)) return 'expired';
  if (item.verification === 'conflicted' || item.verification === 'tentative') return 'conflicted';
  if (item.sensitivity === 'secret' || item.sensitivity === 'regulated') return 'sensitive';
  if (item.originClass !== 'owner' && item.sourceConversationId && !isOwnerDirectConversation(item.sourceConversationId)) {
    return 'source_revoked';
  }
  const db = getSqliteDatabase();
  const links = db.prepare(`SELECT e.*, l.content_hash AS linked_hash, l.consent_receipt_id
    FROM knowledge_evidence_links l JOIN context_evidence e ON e.evidence_id = l.evidence_id
    WHERE l.knowledge_id = ?`).all(item.id) as Array<{
    source_type: string; source_item_id: string | null; source_instance_id: string | null;
    content_hash: string | null; linked_hash: string | null; consent_receipt_id: string | null;
    conversation_id: string | null;
  }>;
  if (item.originClass === 'untrusted' && !links.length) return 'evidence_missing';
  for (const link of links) {
    if (link.conversation_id && !isOwnerDirectConversation(link.conversation_id)) return 'source_revoked';
    if (link.linked_hash && link.linked_hash !== link.content_hash) return 'source_changed';
    if (link.source_item_id) {
      const integrity = verifySourceItemIntegrity(db, link.source_item_id, link.linked_hash);
      if (integrity !== 'ok') return integrity;
    }
    if (link.source_type === 'connector') {
      if (!link.consent_receipt_id) return 'evidence_missing';
      const consentCheck = verifyActiveConsentReceipt(db, link.consent_receipt_id, {
        purpose: 'work_assistance',
        agentId: context.agentId,
      });
      if (consentCheck !== 'ok') return consentCheck;
    }
  }
  return undefined;
}

export function canUseKnowledge(item: KnowledgeItem, context: KnowledgeVisibilityContext,
  policy?: KnowledgeReadPolicy, asOf = Date.now()): boolean {
  return knowledgeExclusion(item, context, policy, asOf) === undefined;
}
