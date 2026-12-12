import { saveProactiveItem } from './repository.js';
import type { ProactiveItem } from './types.js';

export interface MeetingNoteTodoItem {
  text: string;
  deadline?: string;
  done?: boolean;
  owner?: 'self' | 'other' | string;
}

export interface MeetingFollowUpInput {
  ownerId: string;
  agentId: string;
  noteId: string;
  title: string;
  summary: string;
  extractedTodos?: readonly MeetingNoteTodoItem[];
  projectId?: string;
  updatedAt: number;
  locale?: 'zh' | 'en';
  now?: number;
}

const WAITING_ON_OTHERS_RE = /(?:等待|等|催|确认对方|待.*回复|waiting\s+(?:for|on)|follow\s+up\s+with|pending\s+from)/iu;

function classifyTodos(todos: readonly MeetingNoteTodoItem[]): {
  myCommitments: MeetingNoteTodoItem[];
  waitingOnOthers: MeetingNoteTodoItem[];
} {
  const myCommitments: MeetingNoteTodoItem[] = [];
  const waitingOnOthers: MeetingNoteTodoItem[] = [];
  for (const todo of todos) {
    if (todo.done) continue;
    const text = todo.text.trim();
    if (!text) continue;
    if (todo.owner === 'other' || WAITING_ON_OTHERS_RE.test(text)) {
      waitingOnOthers.push(todo);
    } else {
      myCommitments.push(todo);
    }
  }
  return { myCommitments, waitingOnOthers };
}

/**
 * Post-meeting / voice-note follow-up extractor (Granola-inspired, zero auto-writes).
 * Converts a completed meeting summary & extracted todos into a single review-ready
 * ProactiveItem (`prepared_draft`) separating my commitments vs waiting-on-others follow-ups.
 */
export function buildMeetingFollowUpProactiveItem(input: MeetingFollowUpInput): ProactiveItem | null {
  const now = input.now ?? Date.now();
  const locale = input.locale ?? (/[\u4e00-\u9fff]/u.test(`${input.title} ${input.summary}`) ? 'zh' : 'en');
  const zh = locale === 'zh';
  const { myCommitments, waitingOnOthers } = classifyTodos(input.extractedTodos ?? []);

  if (myCommitments.length === 0 && waitingOnOthers.length === 0) {
    return null;
  }

  const totalActions = myCommitments.length + waitingOnOthers.length;
  const draftSections: string[] = [];
  if (myCommitments.length > 0) {
    draftSections.push(
      zh ? '### 我的待办承诺（可转为任务）' : '### My commitments (can convert to tasks)',
      ...myCommitments.slice(0, 6).map((t) => `- [ ] ${t.text}${t.deadline ? ` (${t.deadline})` : ''}`),
    );
  }
  if (waitingOnOthers.length > 0) {
    draftSections.push(
      zh ? '### 等待他人反馈（可设为持续跟进）' : '### Waiting on others (can track as follow-ups)',
      ...waitingOnOthers.slice(0, 4).map((t) => `- [ ] ${t.text}${t.deadline ? ` (${t.deadline})` : ''}`),
    );
  }

  const preparedDraft = [
    `# ${input.title}`,
    '',
    input.summary.trim().slice(0, 600),
    '',
    ...draftSections,
  ].join('\n');

  const verifiedFacts = [
    ...(input.summary.trim() ? [input.summary.trim().slice(0, 260)] : []),
    ...myCommitments.slice(0, 3).map((t) => (zh ? `待办承诺：${t.text}` : `Commitment: ${t.text}`)),
    ...waitingOnOthers.slice(0, 2).map((t) => (zh ? `待对方反馈：${t.text}` : `Waiting on other: ${t.text}`)),
  ];

  const ctaLabel = zh ? '核实会后行动项' : 'Review meeting actions';
  const discussPrompt = zh
    ? `基于会议笔记「${input.title}」整理的 ${totalActions} 项会后行动项，帮我确认：\n1. 哪些需要立即创建为任务并设优先级；\n2. 哪些等待他人反馈的事项需要交给 Ada 持续盯着；\n3. 是否需要起草一封会后同步/跟进消息。\n请先列出确认清单，不要直接对外发送。\n\n${draftSections.join('\n')}`
    : `Review the ${totalActions} follow-up items extracted from meeting note "${input.title}". Help me confirm:\n1. Which commitments should become prioritized tasks;\n2. Which waiting-on-others items Ada should track;\n3. Whether a short follow-up message draft is needed.\nConfirm first—do not send external messages automatically.\n\n${draftSections.join('\n')}`;

  return saveProactiveItem({
    ownerId: input.ownerId,
    agentId: input.agentId,
    coalesceKey: `meeting-followup:${input.noteId}`,
    sourceEventIds: [`note:${input.noteId}:${input.updatedAt}`],
    tier: 'tier_a_inbox',
    category: 'prepared_draft',
    title: zh
      ? `会议「${input.title}」整理出 ${totalActions} 项跟进`
      : `${totalActions} follow-up actions from "${input.title}"`,
    summary: zh
      ? `已拆分 ${myCommitments.length} 项待办承诺与 ${waitingOnOthers.length} 项待对方反馈，草稿已就绪待你确认。`
      : `Separated ${myCommitments.length} commitments and ${waitingOnOthers.length} waiting-on-others items into a review-ready draft.`,
    provenance: {
      source: 'local:meeting_note',
      eventType: 'note.meeting.organized',
      trust: 'system',
      coalescedCount: 1,
      ...(input.projectId ? { matchedProjectId: input.projectId } : {}),
      reason: zh ? '会议记录整理完成后自动提取行动项草稿' : 'Extracted follow-up actions from organized meeting note',
      evidenceRefs: [`note:${input.noteId}`],
      score: {
        actionability: 3,
        urgency: 2,
        novelty: 2,
        preparedness: 2,
        disruptionPenalty: 0,
        netScore: 9,
      },
    },
    preparedPayload: {
      verifiedFacts,
      evidenceRefs: [`note:${input.noteId}`],
      preparedDraft,
      ctaLabel,
      discussPrompt,
      proposedAction: {
        kind: 'approve_draft',
        safetyMode: 'ask_before_apply',
        label: zh ? '确认并转入执行' : 'Approve follow-up plan',
      },
    },
    proposedAction: {
      kind: 'approve_draft',
      safetyMode: 'ask_before_apply',
      label: zh ? '确认并转入执行' : 'Approve follow-up plan',
    },
    state: 'ready',
    idempotencyKey: `meeting-followup:${input.ownerId}:${input.noteId}:${input.updatedAt}`,
    validUntil: now + 48 * 3_600_000,
    now,
  });
}
