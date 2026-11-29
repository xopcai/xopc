import type { Config } from '../../../config/schema.js';
import {
  isExplicitStopFollowUp,
  parseLocalCheckTime,
} from '../../../personal-agent/proactivity/follow-up-request.js';
import { getOneShotFollowUpDto } from '../../../personal-agent/proactivity/one-shot-follow-up.js';
import {
  enqueueWakeup,
  getAttention,
  listAttention,
  patchAttention,
  strategyState,
} from '../../../personal-agent/proactivity/repository.js';
import {
  createOrReuseMatter,
  patchMatter,
} from '../../../proactive-hub/matters.js';
import {
  NEGATED_FOLLOW_UP_RE,
  type PersonalAttentionInput,
  type PersonalAttentionToolDeps,
} from './schema.js';
import { matchByUtterance, resolveTargetMatter } from './target-resolver.js';

export function isMatterPayloadInput(input: PersonalAttentionInput): boolean {
  return Boolean(
    input.title
    || input.goal
    || input.notifyWhen
    || input.doneCriteria
    || input.deadlineLocal
    || input.checkIntervalMinutes !== undefined
    || input.urls?.length
    || input.eventSources?.length
    || input.searchQueries?.length,
  );
}

export function handleFollowMatter(params: {
  ownerId: string;
  conversationId: string;
  config: Config;
  input: PersonalAttentionInput;
  sourceText: string;
  timezone: string;
  deps: PersonalAttentionToolDeps;
}) {
  const { ownerId, conversationId, config, input, sourceText, timezone, deps } = params;
  if (!sourceText.trim() || NEGATED_FOLLOW_UP_RE.test(sourceText)) {
    throw new Error('An explicit follow-up instruction from the user is required');
  }
  const title = input.title?.trim() || input.subject?.trim();
  const goal = input.goal?.trim() || input.summary?.trim() || sourceText.slice(0, 400);
  const notifyWhen = input.notifyWhen?.trim() || goal.slice(0, 300);
  if (!title) {
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          saved: false,
          status: 'clarification_needed',
          reason: 'missing_matter_title',
          message: '请给出简短明确的事项标题以便持续跟进。',
        }),
      }],
      details: {},
    };
  }
  try {
    const deadlineAt = input.deadlineLocal ? parseLocalCheckTime(input.deadlineLocal, timezone) : null;
    const created = createOrReuseMatter({
      ownerId,
      conversationId,
      title,
      goal,
      notifyWhen,
      doneCriteria: input.doneCriteria,
      deliveryPreference: input.deliveryPreference ?? 'auto',
      deadlineAt,
      checkIntervalMs: input.checkIntervalMinutes !== undefined ? input.checkIntervalMinutes * 60_000 : undefined,
      projectId: input.projectId,
      taskId: input.taskId,
      urls: input.urls,
      eventSources: input.eventSources,
      searchQueries: input.searchQueries,
      blocklist: config.tools?.web?.blocklist,
    });
    if (created.outcome === 'created') {
      deps.onMatterMutated?.({ matterId: created.matter.id, kind: 'created' });
    }
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          saved: true,
          outcome: created.outcome,
          matterId: created.matter.id,
          title: created.matter.title,
          goal: created.matter.goal,
          notifyWhen: created.matter.notifyWhen,
          doneCriteria: created.matter.doneCriteria,
          status: created.matter.status,
          deadlineAt: created.matter.deadlineAt,
          checkIntervalMinutes: Math.round(created.matter.checkIntervalMs / 60_000),
          bindings: created.matter.bindings,
          revision: created.matter.revision,
          note: 'Follow-up matter is active. The Gateway will periodically investigate bound sources (read-only), update the matter timeline silently when nothing changed, and contact you with concrete findings or drafts when action is needed.',
        }),
      }],
      details: { matter: created.matter },
    };
  } catch (error) {
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          saved: false,
          status: 'invalid_matter',
          message: error instanceof Error ? error.message : String(error),
        }),
      }],
      details: {},
    };
  }
}

export function handleUpdateMatter(params: {
  ownerId: string;
  config: Config;
  input: PersonalAttentionInput;
  sourceText: string;
  timezone: string;
  deps: PersonalAttentionToolDeps;
}) {
  const { ownerId, config, input, sourceText, timezone, deps } = params;
  const resolved = resolveTargetMatter(ownerId, input.id, sourceText);
  if (resolved.ambiguous) {
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          saved: false,
          status: 'clarification_needed',
          reason: 'ambiguous_matter',
          candidates: resolved.ambiguous.map(m => ({ matterId: m.id, title: m.title, status: m.status })),
          message: '存在多个正在跟进的事项，请只问一句确认要调整哪一件。',
        }),
      }],
      details: {},
    };
  }
  if (!resolved.matter) {
    return {
      content: [{ type: 'text' as const, text: JSON.stringify({ saved: false, status: 'not_found', message: '未找到对应的跟进事项。' }) }],
      details: {},
    };
  }
  const deadlineAt = input.deadlineLocal ? parseLocalCheckTime(input.deadlineLocal, timezone) : undefined;
  const { matter } = patchMatter(ownerId, resolved.matter.id, {
    title: input.title,
    goal: input.goal,
    notifyWhen: input.notifyWhen,
    doneCriteria: input.doneCriteria,
    status: input.matterStatus,
    deliveryPreference: input.deliveryPreference,
    deadlineAt,
    checkIntervalMs: input.checkIntervalMinutes !== undefined ? input.checkIntervalMinutes * 60_000 : undefined,
    userNote: input.userNote,
    addUrls: input.urls,
    addEventSources: input.eventSources,
    addSearchQueries: input.searchQueries,
    blocklist: config.tools?.web?.blocklist,
  });
  deps.onMatterMutated?.({ matterId: matter.id, kind: matter.status === 'resolved' ? 'resolved' : 'updated' });
  return {
    content: [{
      type: 'text' as const,
      text: JSON.stringify({
        saved: true,
        matterId: matter.id,
        title: matter.title,
        status: matter.status,
        lastSummary: matter.lastSummary,
        bindings: matter.bindings,
        revision: matter.revision,
      }),
    }],
    details: { matter },
  };
}

export async function handleUnifiedCheck(params: {
  ownerId: string;
  conversationId: string;
  input: PersonalAttentionInput;
  sourceText: string;
  deps: PersonalAttentionToolDeps;
}) {
  const { ownerId, conversationId, input, sourceText, deps } = params;

  // 1. Direct ID lookup across one-shot, recurring AttentionThread, or FollowUpMatter
  if (input.id) {
    const oneShot = getOneShotFollowUpDto(input.id, ownerId, { canReadTask: deps.canReadTask });
    if (oneShot) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            checked: true,
            followUpMode: 'one_shot',
            followUp: oneShot,
          }),
        }],
        details: { followUp: oneShot },
      };
    }
    const recurring = getAttention(input.id, ownerId);
    if (recurring && recurring.conversation_id === conversationId) {
      const now = Date.now();
      const refreshed = recurring.status === 'active'
        ? patchAttention(ownerId, recurring.id, recurring.revision, { status: 'active', nextCheckAt: now }, now)
        : recurring;
      if (refreshed.status === 'active') {
        enqueueWakeup(refreshed, 'follow_up', `manual-check:${now}`, now);
      }
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            checked: true,
            followUpMode: 'recurring',
            id: refreshed.id,
            subject: refreshed.subject,
            status: refreshed.status,
            nextCheckAt: refreshed.next_check_at,
            strategy: strategyState(refreshed.id),
          }),
        }],
        details: {},
      };
    }
  }

  // 2. FollowUpMatter lookup (by id or utterance)
  const resolved = resolveTargetMatter(ownerId, input.id, sourceText);
  if (resolved.ambiguous) {
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          checked: false,
          status: 'clarification_needed',
          reason: 'ambiguous_matter',
          candidates: resolved.ambiguous.map(m => ({ matterId: m.id, title: m.title, status: m.status })),
          message: '存在多个正在跟进的事项，请确认要立刻检查哪一件。',
        }),
      }],
      details: {},
    };
  }
  if (resolved.matter) {
    const investigator = deps.getMatterInvestigator?.();
    const checked = investigator
      ? await investigator.checkNow(resolved.matter.id, ownerId)
      : resolved.matter;
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          checked: Boolean(investigator),
          matterId: checked.id,
          title: checked.title,
          status: checked.status,
          lastSummary: checked.lastSummary,
          lastCheckedAt: checked.lastCheckedAt,
          nextCheckAt: checked.nextCheckAt,
          lastError: checked.lastError,
          recentProgress: checked.progressLog.slice(0, 4),
        }),
      }],
      details: { matter: checked },
    };
  }

  // 3. Fallback utterance lookup across active one-shot / recurring attention threads
  if (!input.id) {
    const activeThreads = listAttention(conversationId).filter(
      thread => thread.kind !== 'interest' && thread.status === 'active',
    );
    if (activeThreads.length > 0) {
      const narrowed = activeThreads.length === 1
        ? activeThreads
        : matchByUtterance(activeThreads, sourceText, t => `${t.subject} ${t.summary}`);
      if (narrowed.length === 1) {
        const hit = narrowed[0]!;
        if (hit.follow_up_mode === 'one_shot') {
          const dto = getOneShotFollowUpDto(hit.id, ownerId, { canReadTask: deps.canReadTask });
          return {
            content: [{ type: 'text' as const, text: JSON.stringify({ checked: true, followUpMode: 'one_shot', followUp: dto }) }],
            details: { followUp: dto },
          };
        }
        const now = Date.now();
        const refreshed = patchAttention(ownerId, hit.id, hit.revision, { status: 'active', nextCheckAt: now }, now);
        enqueueWakeup(refreshed, 'follow_up', `manual-check:${now}`, now);
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              checked: true,
              followUpMode: 'recurring',
              id: refreshed.id,
              subject: refreshed.subject,
              status: refreshed.status,
              nextCheckAt: refreshed.next_check_at,
            }),
          }],
          details: {},
        };
      }
    }
  }

  return {
    content: [{ type: 'text' as const, text: JSON.stringify({ checked: false, status: 'not_found', message: '未找到对应的跟进事项。' }) }],
    details: {},
  };
}

export function handleStopMatterById(params: {
  ownerId: string;
  input: PersonalAttentionInput;
  sourceText: string;
  deps: PersonalAttentionToolDeps;
}) {
  const { ownerId, input, sourceText, deps } = params;
  if (!isExplicitStopFollowUp(sourceText) && !/搞定|完成|解决|结束|报上了|已确认|done|resolved|finished|completed/iu.test(sourceText)) {
    throw new Error('An explicit completion or stop instruction from the user is required');
  }
  const resolved = resolveTargetMatter(ownerId, input.id, sourceText);
  if (resolved.ambiguous) {
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          resolved: false,
          status: 'clarification_needed',
          reason: 'ambiguous_matter',
          candidates: resolved.ambiguous.map(m => ({ matterId: m.id, title: m.title })),
          message: '存在多个正在跟进的事项，请确认要结束哪一件。',
        }),
      }],
      details: {},
    };
  }
  if (!resolved.matter) {
    return {
      content: [{ type: 'text' as const, text: JSON.stringify({ resolved: false, status: 'not_found', message: '当前没有匹配的活动跟进事项。' }) }],
      details: {},
    };
  }
  const { matter } = patchMatter(ownerId, resolved.matter.id, {
    status: 'resolved',
    userNote: input.userNote,
  });
  deps.onMatterMutated?.({ matterId: matter.id, kind: 'resolved' });
  return {
    content: [{
      type: 'text' as const,
      text: JSON.stringify({
        resolved: true,
        matterId: matter.id,
        title: matter.title,
        status: matter.status,
        message: `已结束跟进「${matter.title}」，并停止名下所有监控来源。`,
      }),
    }],
    details: { matter },
  };
}
