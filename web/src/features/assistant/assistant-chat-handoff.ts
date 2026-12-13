import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';

export function assistantTaskCreatePrompt(zh: boolean): string {
  return zh ? '帮我完成一件事：' : 'Help me get this done: ';
}

export function assistantFollowUpCreatePrompt(zh: boolean): string {
  return zh
    ? '帮我持续跟进一下「」，有进展或到时间再提醒我'
    : 'Keep following up on "", and remind me when there is an update or when it is due';
}

export function assistantScheduleCreatePrompt(zh: boolean): string {
  return zh ? '帮我设一个定时任务：每' : 'Set up a scheduled task for me: every ';
}

export function assistantFocusRuleCreatePrompt(zh: boolean): string {
  return zh ? '以后重点帮我盯着「」相关的动态' : 'Keep a close watch on updates about "" for me';
}

export function assistantScheduleAdjustPrompt(name: string, zh: boolean): string {
  return zh
    ? `关于定时任务「${name}」，我想调整为：`
    : `For the scheduled task "${name}", please update it to: `;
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
