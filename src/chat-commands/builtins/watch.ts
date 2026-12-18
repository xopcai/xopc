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

function formatStatus(schedules: ChatSchedule[], drafts: ChatSchedule[]): string {
  const lines: string[] = [];
  if (schedules.length > 0) {
    schedules.forEach((schedule, idx) => {
      if (idx > 0) lines.push('');
      lines.push(
        `**${schedule.mode === 'watch' ? '跟进' : '定时直发 (Direct)'}** (\`${schedule.id}\`) · 状态: \`${schedule.status}\` · 频率: \`${describeScheduleRule(schedule.schedule)}\``,
      );
      lines.push(`- 已检查/执行: ${schedule.runCount}${schedule.maxRuns ? `/${schedule.maxRuns}` : ''} · 忙碌策略: ${schedule.busyPolicy === 'queue' ? '排队等待' : '忙碌跳过'} · 跳过: ${schedule.skipCount}`);
      if (schedule.nextRunAtMs) {
        lines.push(`- 下次触发: ${new Date(schedule.nextRunAtMs).toLocaleString()}`);
      }
      if (schedule.watchPrompt) {
        lines.push(`- 后台检查: ${schedule.watchPrompt}`);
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
    });
  } else {
    lines.push('当前对话还没有运行中的定时跟进任务。');
    if (drafts.length === 0) {
      lines.push('可直接输入 `/watch 15m 盯着 PR #418 有新评论就修，合了就停` 创建定时跟进，或点击输入框工具栏的定时图标打开配置窗口。');
    }
  }
  for (const draft of drafts) {
    lines.push('');
    lines.push(
      `待确认草稿 (\`${draft.id}\`, ${draft.mode === 'watch' ? '跟进' : '定时直发'}, \`${describeScheduleRule(draft.schedule)}\`): 请点击输入框上方提示条或确认卡片中的 **开启**。`,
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
      const state = service.getState(ctx.conversationId, 10);
      return {
        content: formatStatus(state.schedules, state.drafts),
        success: true,
      };
    }

    if (sub === 'help') {
      return { content: usage(), success: true };
    }

    const explicitId = rest[0]?.startsWith('cs_') ? rest[0] : undefined;

    if (sub === 'pause') {
      const state = service.getState(ctx.conversationId, 1);
      const target = explicitId
        ? state.schedules.find((s) => s.id === explicitId && s.status === 'active')
        : state.schedules.find((s) => s.status === 'active');
      if (!target) {
        return { content: '当前没有运行中的定时跟进任务可暂停。', success: false };
      }
      const updated = service.update(ctx.conversationId, target.id, { status: 'paused' });
      return {
        content: `已暂停定时跟进（\`${updated.id}\`）。输入 \`/watch resume\` 可恢复。`,
        success: true,
      };
    }

    if (sub === 'resume') {
      const state = service.getState(ctx.conversationId, 1);
      const canResume = (s: ChatSchedule) => s.status === 'paused' || s.status === 'completed' || s.status === 'expired';
      const target = explicitId
        ? state.schedules.find((s) => s.id === explicitId && canResume(s))
        : state.schedules.find(canResume);
      if (!target) {
        return { content: '当前没有可恢复的定时跟进任务。', success: false };
      }
      const updated = service.update(ctx.conversationId, target.id, { status: 'active' });
      return {
        content: `已恢复定时跟进（\`${describeScheduleRule(updated.schedule)}\`）。`,
        success: true,
      };
    }

    if (sub === 'stop') {
      const state = service.getState(ctx.conversationId, 1);
      const canStop = (s: ChatSchedule) => s.status === 'active' || s.status === 'paused';
      const target = explicitId
        ? state.schedules.find((s) => s.id === explicitId && canStop(s))
        : state.schedules.find(canStop);
      if (!target) {
        return { content: '当前没有运行中或已暂停的定时跟进任务。', success: false };
      }
      const reasonParts = explicitId ? rest.slice(1) : rest;
      const reason = reasonParts.join(' ').trim() || 'Stopped via /watch stop';
      const updated = service.update(ctx.conversationId, target.id, {
        status: 'completed',
        stoppedReason: reason,
      });
      return {
        content: `已停止定时跟进（\`${updated.id}\`）。`,
        success: true,
      };
    }

    if (sub === 'now' || sub === 'run') {
      const state = service.getState(ctx.conversationId, 1);
      const canRun = (s: ChatSchedule) => s.status === 'active' || s.status === 'paused';
      const target = explicitId
        ? state.schedules.find((s) => s.id === explicitId && canRun(s))
        : state.schedules.find(canRun);
      if (!target) {
        return { content: '当前没有可执行的定时跟进任务。', success: false };
      }
      await ctx.setTyping(true);
      const res = await service.triggerNow(ctx.conversationId, target.id);
      if (!res.triggered) {
        return {
          content: `本次检查已跳过（原因：\`${res.skipReason ?? 'busy'}\`）。`,
          success: true,
        };
      }
      const summary = res.run.watcherSummary || res.run.summary;
      return {
        content: res.run.decision === 'noop'
          ? `检查完成，暂无新变化${summary ? `（${summary}）` : ''}。`
          : res.run.decision === 'stop'
            ? `已满足停止条件，自动结束跟进：${res.run.stopReason ?? summary ?? ''}`
            : `发现新变化，已通知当前对话${summary ? `（${summary}）` : ''}。`,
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
        `已为当前对话生成**${draft.mode === 'watch' ? '跟进（有变化时才向当前对话发送消息）' : '定时发送'}**草稿：`,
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
        content: `创建定时跟进草稿失败：${err instanceof Error ? err.message : String(err)}`,
        success: false,
      };
    }
  },
};

export function registerWatchCommand(): void {
  commandRegistry.register(watchCommand);
}
