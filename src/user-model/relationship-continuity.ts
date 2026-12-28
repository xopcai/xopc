import { getMemoryFileStore, type MemoryReceipt } from '../memory-store/index.js';

export interface RelationshipFollowUpRequest {
  subject: string;
  validFrom?: number;
}

export interface RelationshipFollowUpRecord {
  subject: string;
  validFrom?: number;
  sourceRef: string;
  receipt: MemoryReceipt;
}

const CHINESE_FOLLOW_UP_PATTERN = /^(?:请|记得|麻烦|帮我)?\s*(?:明天|下周|之后|到时候)?\s*(?:提醒我|问问我|跟进一下|跟进)(?:关于)?[：:，,\s]*(.+)$/;
const ENGLISH_FOLLOW_UP_PATTERN = /^(?:please\s+)?(?:remember to\s+)?(?:(?:tomorrow|next week|later)\s+)?(?:follow up with me|check in with me|ask me)(?: about)?[,\s:]+(.+)$/i;

function normalizeFollowUpSubject(value: string | undefined): string | null {
  const subject = value?.trim();
  if (!subject || subject.length > 240) return null;
  if (/^(?:的|地|得|以及|并且|和|与|、|，|。|；|：)/.test(subject)) return null;
  return subject;
}

export function extractExplicitRelationshipFollowUp(
  message: string,
  nowMs = Date.now(),
): RelationshipFollowUpRequest | null {
  const text = message.trim();
  const match = text.match(CHINESE_FOLLOW_UP_PATTERN) ?? text.match(ENGLISH_FOLLOW_UP_PATTERN);
  const subject = normalizeFollowUpSubject(match?.[1]);
  if (!subject) return null;
  const delayMs = /明天|tomorrow/i.test(text)
    ? 86_400_000
    : /下周|next week/i.test(text) ? 7 * 86_400_000 : 0;
  return { subject, ...(delayMs ? { validFrom: nowMs + delayMs } : {}) };
}

export async function recordExplicitRelationshipFollowUp(input: {
  conversationId: string;
  message: string;
  nowMs?: number;
}): Promise<RelationshipFollowUpRecord | null> {
  const now = input.nowMs ?? Date.now();
  const request = extractExplicitRelationshipFollowUp(input.message, now);
  if (!request) return null;
  const sourceRef = `xopc://chat/${input.conversationId}`;
  const validFromTag = request.validFrom
    ? ` (after ${new Date(request.validFrom).toISOString().slice(0, 10)})`
    : '';
  const receipt = await getMemoryFileStore().patchTarget(
    'topic:follow-ups',
    {
      action: 'add',
      section: 'Follow-ups',
      content: `${request.subject}${validFromTag}`,
      date: new Date(now).toISOString().slice(0, 10),
      origin: 'explicit',
      sourceRef,
    },
    {
      actor: 'user',
      reason: 'explicit relationship follow-up',
      conversationId: input.conversationId,
      skipSuppressionCheck: true,
    },
  );
  return {
    subject: request.subject,
    ...(request.validFrom ? { validFrom: request.validFrom } : {}),
    sourceRef,
    receipt,
  };
}
