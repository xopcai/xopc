import type { NavigateFunction } from 'react-router-dom';

import type { ComposerContextRef } from '@/features/chat/composer/composer.types';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import { buildComposerDraftSeed } from '@/features/chat/session/composer-handoff-params';

export interface AssistantCreationHandoff {
  text: string;
  skill?: string;
  autoSend?: boolean;
  caretOffset?: number;
  contextRefs?: ComposerContextRef[];
}

export function assistantTaskCreatePrompt(zh: boolean): string {
  return zh ? '帮我完成一件事：' : 'Help me get this done: ';
}

export function assistantFollowUpCreatePrompt(zh: boolean): string {
  return zh
    ? '帮我持续跟进一下「」，有进展或到时间再提醒我'
    : 'Keep following up on "", and remind me when there is an update or when it is due';
}

export function assistantScheduleCreatePrompt(zh: boolean): string {
  return zh ? '帮我设一个自动化：每' : 'Set up an automation for me: every ';
}

export function assistantFocusRuleCreatePrompt(zh: boolean): string {
  return zh ? '以后重点帮我盯着「」相关的动态' : 'Keep a close watch on updates about "" for me';
}

export function assistantAgentCreatePrompt(zh: boolean): string {
  return zh
    ? '帮我新建一个专属智能体，我希望它负责「」'
    : 'Help me create a custom agent responsible for ""';
}

export function assistantAgentFromBaselinePrompt(displayName: string, agentId: string, zh: boolean): string {
  return zh
    ? `基于内置「${displayName}」（ID: ${agentId}）的定位，帮我新建一个专属智能体，我希望它：`
    : `Based on the built-in "${displayName}" (ID: ${agentId}) baseline, help me create a new custom agent that: `;
}

export function assistantAgentTunePrompt(displayName: string, agentId: string, zh: boolean): string {
  return zh
    ? `帮我微调助手「${displayName}」（ID: ${agentId}）的定位、风格或能力边界：`
    : `Help me refine the agent "${displayName}" (ID: ${agentId}) — its role, style, or capability boundaries: `;
}

export function assistantFindSkillsPrompt(query: string, zh: boolean): string {
  const trimmed = query.trim();
  if (trimmed) {
    return zh
      ? `帮我查找并推荐适合「${trimmed}」的技能，如有合适的告诉我怎么安装。`
      : `Find and recommend skills for "${trimmed}", and let me know which ones to install.`;
  }
  return zh
    ? '帮我查找并推荐适合「」的技能'
    : 'Find and recommend skills for ""';
}

export function assistantAutomationCreatePrompt(options: {
  prompt?: string;
  projectId?: string;
  projectName?: string;
  zh: boolean;
}): string {
  const { prompt, projectId, projectName, zh } = options;
  const trimmedPrompt = prompt?.trim();
  const projectLabel = projectName?.trim() || projectId?.trim();
  const scopePrefix = projectLabel
    ? (zh ? `在项目「${projectLabel}」下，` : `For project "${projectLabel}", `)
    : '';
  if (trimmedPrompt) {
    return `${scopePrefix}${trimmedPrompt}`;
  }
  return scopePrefix
    ? `${scopePrefix}${assistantScheduleCreatePrompt(zh)}`
    : assistantScheduleCreatePrompt(zh);
}

export function assistantRefreshMemoryPrompt(zh: boolean): string {
  return zh
    ? '帮我重新深入了解一下我当前的工作重点、常用工具和协作偏好，更新我的核心记忆。'
    : 'Help refresh your understanding of my current work priorities, tools, and collaboration preferences, and update my core memory.';
}

export function assistantScheduleAdjustPrompt(name: string, zh: boolean): string {
  return zh
    ? `关于自动化「${name}」，我想调整为：`
    : `For the automation "${name}", please update it to: `;
}

export function assistantFollowUpAdjustPrompt(title: string, zh: boolean): string {
  return zh
    ? `关于「${title}」的跟进，我想调整为：`
    : `For the follow-up "${title}", please update it to: `;
}

export function assistantTaskStarterChips(zh: boolean): readonly string[] {
  return zh
    ? [
        '帮我整理一下最近的工作进展与待办',
        '帮我调研一个方案并给出可执行结论',
      ]
    : [
        'Summarize my recent work progress and next actions',
        'Research an approach for me and recommend a clear plan',
      ];
}

export function assistantFollowingStarterChips(zh: boolean): readonly string[] {
  return zh
    ? [
        '帮我每天早上 9 点整理今日待办与日程',
        '帮我持续跟进这个进展，有变化时提醒我',
        '以后重点帮我关注「」相关的动态',
      ]
    : [
        'Every morning at 9:00 AM, summarize my priorities and calendar',
        'Keep tracking this update for me and let me know when anything changes',
        'Watch for updates related to "" and surface anything important',
      ];
}

const EMPTY_PLACEHOLDER_PAIRS = ['「」', '""'] as const;

/**
 * Returns the caret offset inside the first empty quote pair (e.g. `「」` or `""`)
 * so the user can type immediately where content is expected.
 */
export function resolveAssistantPromptCaretOffset(prompt: string): number | undefined {
  let earliest = -1;
  for (const pair of EMPTY_PLACEHOLDER_PAIRS) {
    const index = prompt.indexOf(pair);
    if (index >= 0 && (earliest < 0 || index < earliest)) {
      earliest = index;
    }
  }
  return earliest >= 0 ? earliest + 1 : undefined;
}

export function resolveAssistantCreationSeed(handoff: AssistantCreationHandoff): {
  text: string;
  caretOffset?: number;
} {
  const seededText = buildComposerDraftSeed(handoff.skill ?? '', handoff.text) ?? handoff.text;
  const caretOffset = handoff.caretOffset ?? resolveAssistantPromptCaretOffset(seededText);
  return {
    text: seededText,
    ...(caretOffset !== undefined ? { caretOffset } : {}),
  };
}

/**
 * Navigates to Ada's main conversation (`/assistant`) and hands off a creation
 * or refinement intent via router state (preserved across first-time onboarding).
 */
export function navigateToAssistantCreation(
  navigate: NavigateFunction,
  handoff: AssistantCreationHandoff,
): void {
  navigate('/assistant', {
    state: { assistantHandoff: handoff },
  });
}

/**
 * Hands off creation or adjustment directly into Ada's main chat composer,
 * closing the side panel when requested so the user stays in one chat flow.
 */
export function handoffToAssistantChat(
  prompt: string,
  scope: string,
  onClosePanel?: () => void,
  caretOffset = resolveAssistantPromptCaretOffset(prompt),
): void {
  onClosePanel?.();
  dispatchFillChatComposer(prompt, undefined, undefined, {
    conversationId: scope && scope !== 'new' ? scope : undefined,
    replace: true,
    caretOffset,
  });
}
