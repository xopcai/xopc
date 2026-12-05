import {
  describeScheduleRule,
  draftScheduleFromNaturalLanguageWithMeta,
  type ChatSchedule,
} from '../../chat-schedules/index.js';
import { commandRegistry } from '../registry.js';
import type { CommandContext, CommandDefinition } from '../types.js';

function usage(): string {
  return [
    'Usage:',
    '  /watch <interval & goal>   Draft a sidecar watch task (e.g. `/watch 15m 盯着 PR #418 有新评论就修，合了就停`)',
    '  /watch status              Show current watch / schedule status and recent checks',
    '  /watch now                 Run one watch check immediately',
    '  /watch pause               Pause the active watch task',
    '  /watch resume              Resume a paused or stopped watch task',
    '  /watch stop [reason]       Stop the active watch task',
    '',
    'Alias: /schedule',
  ].join('\n');
}

function formatStatus(schedule: ChatSchedule | null, draft: ChatSchedule | null): string {
  const lines: string[] = [];
  if (schedule) {
    lines.push(
      `**${schedule.mode === 'watch' ? '外挂监听 (Watch)' : '定时直发 (Direct)'}** · 状态: \`${schedule.status}\` · 频率: \`${describeScheduleRule(schedule.schedule)}\``,
    );
    lines.push(`- 已检查/执行: ${schedule.runCount}${schedule.maxRuns ? `/${schedule.maxRuns}` : ''} · 忙碌跳过: ${schedule.skipCount}`);
    if (schedule.nextRunAtMs) {
      lines.push(`- 下次触发: ${new Date(schedule.nextRunAtMs).toLocaleString()}`);
    }
    if (schedule.watchPrompt) {
      lines.push(`- 监听检查: ${schedule.watchPrompt}`);
    }
    lines.push(`- 主对话指令: ${schedule.prompt}`);
    if (schedule.stopCondition) {
      lines.push(`- 自动停止条件: ${schedule.stopCondition}`);
    }
    if (schedule.watcherState) {
      lines.push(`- 当前游标状态: ${schedule.watcherState}`);
    }
    if (schedule.stoppedReason) {
      lines.push(`- 停止原因: ${schedule.stoppedReason}${schedule.stoppedEvidence ? ` (${schedule.stoppedEvidence})` : ''}`);
    }
  } else {
    lines.push('当前对话还没有运行中的定时监听任务。');
    if (!draft) {
      lines.push('可直接输入 `/watch 15m 盯着 PR #418 有新评论就修，合了就停` 创建定时跟进，或点击输入框工具栏的定时图标打开配置窗口。');
    }
  }
  if (draft) {
    lines.push('');
    lines.push(
      `待确认草稿 (\`${draft.id}\`, ${draft.mode === 'watch' ? '外挂监听' : '定时直发'}, \`${describeScheduleRule(draft.schedule)}\`): 请点击输入框上方提示条或确认卡片中的 **开启**。`,
    );
  }
  return lines.join('\n');
}

const watchCommand: CommandDefinition = {
  id: 'tool.watch',
  name: 'watch',
  aliases: ['schedule'],
  description: 'Configure or control a sidecar scheduled watch / follow-up attached to this chat',
  category: 'tool',
  scope: ['global', 'private'],
  acceptsArgs: true,
  acceptsContext: true,
  examples: [
    '/watch',
    '/watch 15m 盯着 PR #418 有新评论就修，PR 合并或关闭就停',
    '/watch status',
    '/watch now',
    '/watch pause',
    '/watch stop',
  ],
  handler: async (ctx: CommandContext, rawArgs: string) => {
    const service = ctx.getChatScheduleService?.();
    if (!service) {
      return {
        content: 'Chat watch scheduling is not available in this runtime.',
        success: false,
      };
    }

    const args = rawArgs.trim();
    const [subRaw, ...rest] = args ? args.split(/\s+/) : [];
    const sub = subRaw?.toLowerCase();

    if (!sub || sub === 'status') {
      const state = service.getState(ctx.conversationId, 5);
      return {
        content: formatStatus(state.schedule, state.draft),
        success: true,
      };
    }

    if (sub === 'help') {
      return { content: usage(), success: true };
    }

    if (sub === 'pause') {
      const state = service.getState(ctx.conversationId, 1);
      if (!state.schedule || state.schedule.status !== 'active') {
        return { content: '当前没有运行中的定时监听任务可暂停。', success: false };
      }
      const updated = service.update(ctx.conversationId, state.schedule.id, { status: 'paused' });
      return {
        content: `已暂停定时监听（\`${updated.id}\`）。输入 \`/watch resume\` 可恢复。`,
        success: true,
      };
    }

    if (sub === 'resume') {
      const state = service.getState(ctx.conversationId, 1);
      if (!state.schedule || (state.schedule.status !== 'paused' && state.schedule.status !== 'completed' && state.schedule.status !== 'expired')) {
        return { content: '当前没有可恢复的定时监听任务。', success: false };
      }
      const updated = service.update(ctx.conversationId, state.schedule.id, { status: 'active' });
      return {
        content: `已恢复定时监听（\`${describeScheduleRule(updated.schedule)}\`）。`,
        success: true,
      };
    }

    if (sub === 'stop') {
      const state = service.getState(ctx.conversationId, 1);
      if (!state.schedule || (state.schedule.status !== 'active' && state.schedule.status !== 'paused')) {
        return { content: '当前没有运行中或已暂停的定时监听任务。', success: false };
      }
      const reason = rest.join(' ').trim() || 'Stopped via /watch stop';
      const updated = service.update(ctx.conversationId, state.schedule.id, {
        status: 'completed',
        stoppedReason: reason,
      });
      return {
        content: `已停止定时监听（\`${updated.id}\`）。`,
        success: true,
      };
    }

    if (sub === 'now' || sub === 'run') {
      const state = service.getState(ctx.conversationId, 1);
      if (!state.schedule || (state.schedule.status !== 'active' && state.schedule.status !== 'paused')) {
        return { content: '当前没有可执行的定时监听任务。', success: false };
      }
      await ctx.setTyping(true);
      const res = await service.triggerNow(ctx.conversationId, state.schedule.id);
      if (!res.triggered) {
        return {
          content: `本次检查已跳过（原因：\`${res.skipReason ?? 'busy'}\`）。`,
          success: true,
        };
      }
      const summary = res.run.watcherSummary || res.run.summary;
      return {
        content: res.run.decision === 'noop'
          ? `外挂检查完成：暂无新变化${summary ? `（${summary}）` : ''}。`
          : res.run.decision === 'stop'
            ? `外挂检查命中停止条件，已自动关闭任务：${res.run.stopReason ?? summary ?? ''}`
            : `外挂检查发现新变化，已派发给当前对话执行${summary ? `（${summary}）` : ''}。`,
        success: true,
      };
    }

    // Natural-language watch creation (works on BOTH Native Agents and External Agents!).
    await ctx.setTyping(true);
    try {
      const explicitSourceContexts = ctx.sourceContexts?.filter(
        (context) => context.kind !== 'device_context' && context.kind !== 'chat_schedule',
      );
      const { input: draftInput, missingDetails } = await draftScheduleFromNaturalLanguageWithMeta({
        conversationId: ctx.conversationId,
        requestText: args,
        sourceContexts: explicitSourceContexts,
        getConfig: () => ctx.getConfig?.(),
      });
      const draft = service.proposeDraft(ctx.conversationId, draftInput);
      const lines = [
        `已为当前对话生成**${draft.mode === 'watch' ? '外挂监听（有变化才派发主对话）' : '定时发送'}**草稿：`,
        `- **频率**：\`${describeScheduleRule(draft.schedule)}\`（对话忙碌时自动跳过）`,
        ...(draft.watchPrompt ? [`- **后台检查**：${draft.watchPrompt}`] : []),
        `- **发送消息**：${draft.prompt}`,
        ...(draft.stopCondition ? [`- **自动停止**：${draft.stopCondition}`] : []),
        ...(missingDetails.length > 0
          ? [
              '',
              '**建议先补充或确认以下信息再开启**：',
              ...missingDetails.map((item) => `- ${item}`),
              '',
              '请点击输入框上方确认条中的 **修改** 在表单中补充细节，确认无误后再点 **开启**。',
            ]
          : [
              '',
              '请点击输入框上方确认条中的 **开启**（或点击 **修改** 微调模型、技能与条件后再开启）。',
            ]),
      ];
      return { content: lines.join('\n'), success: true };
    } catch (err) {
      return {
        content: `创建定时监听草稿失败：${err instanceof Error ? err.message : String(err)}`,
        success: false,
      };
    }
  },
};

export function registerWatchCommand(): void {
  commandRegistry.register(watchCommand);
}
