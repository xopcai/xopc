import { X } from 'lucide-react';

import type { StoredLanguage } from '@/lib/storage';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';

export type FirstConnectCopy = {
  connectedHeadline: string;
  capabilitiesIntro: string;
  capabilities: string[];
  question: string;
  suggestOption: string;
  somethingElseOption: string;
  readOnlyPrompt: string;
};

function normalizeConnectorKey(connectorId: string): string {
  return connectorId.toLowerCase().replace(/^composio-/, '').replace(/[^a-z0-9]/g, '');
}

export function buildFirstConnectCopy(
  connectorId: string,
  label: string,
  language: StoredLanguage,
): FirstConnectCopy {
  const key = normalizeConnectorKey(connectorId);
  const zh = language === 'zh';

  const capabilitiesByKey: Record<string, { zh: string[]; en: string[] }> = {
    gmail: {
      zh: [
        '起草邮件回复，等你批准后再发送',
        '整理杂乱的收件箱并归类重点来信',
        '识别你不常看的订阅邮件并整理退订清单',
        '有重要或紧急来信时及时提醒你',
      ],
      en: [
        'Draft replies and send them once you approve',
        'Clean up a cluttered inbox and highlight key threads',
        'Spot newsletters you rarely read so you can unsubscribe',
        'Let you know when something important comes in',
      ],
    },
    googlecalendar: {
      zh: [
        '梳理今天和本周的日程安排与冲突',
        '帮你找共同空闲时段，准备会议安排',
        '会前汇总相关背景与待确认事项',
        '整理会议后的跟进提醒（写操作前都会先确认）',
      ],
      en: [
        'Review your upcoming schedule and flag conflicts',
        'Find open slots for meetings without double-booking',
        'Prepare concise pre-meeting briefs from recent context',
        'Draft calendar updates and ask before making changes',
      ],
    },
    googledrive: {
      zh: [
        '快速检索并总结最近修改的文档与表格',
        '整理散落在不同目录里的项目资料',
        '根据文档内容起草汇报或行动清单',
        '在任何修改或分享前先向你确认',
      ],
      en: [
        'Find and summarize recently edited docs and sheets',
        'Organize scattered project notes and reference files',
        'Draft briefs or action lists grounded in your documents',
        'Ask for your approval before editing or sharing anything',
      ],
    },
    github: {
      zh: [
        '汇总你关注的 PR、Review 请求与未关闭 Issue',
        '梳理最近提交与待处理的代码讨论',
        '起草 Issue 回复或 PR 描述供你审阅',
        '不会在未经确认的情况下提交评论或合并代码',
      ],
      en: [
        'Summarize open PRs, review requests, and active issues',
        'Catch up on recent commits and review threads',
        'Draft issue replies or PR descriptions for your approval',
        'Never post comments or change repo state without asking',
      ],
    },
    linear: {
      zh: [
        '汇总指派给你和高优先级的未完成事项',
        '梳理当前迭代的阻塞项与进度变化',
        '帮你起草任务更新或拆分下一步行动',
        '修改状态或创建任务前都会先向你确认',
      ],
      en: [
        'Summarize high-priority and assigned issues',
        'Highlight blockers and status changes in the current cycle',
        'Draft issue updates or break work into concrete next steps',
        'Ask before creating or modifying any issues',
      ],
    },
  };

  const capabilities = capabilitiesByKey[key]?.[zh ? 'zh' : 'en'] ?? (zh
    ? [
        `快速查看并总结你在 ${label} 中的最新动态`,
        `帮你从 ${label} 中筛选需要优先处理的事项`,
        '起草回复或下一步行动方案，等你批准后再执行',
        '涉及任何发送、修改或删除前都会先向你确认',
      ]
    : [
        `Review and summarize your recent ${label} activity`,
        `Spot items in ${label} that need your attention first`,
        'Draft replies or next steps and wait for your approval',
        'Always ask before sending, editing, or deleting anything',
      ]);

  const readOnlyPrompt = zh
    ? `请只读查看我最近的 ${label} 内容（不要发送、删除或修改任何内容），帮我找出 2 到 3 件你现在就能帮我处理的具体事项，让我决定先做哪一件。`
    : `Please do a read-only check of my recent ${label} activity (do not send, delete, or change anything) and suggest 2 to 3 specific things you can help me with right now so I can pick one.`;

  return {
    connectedHeadline: zh
      ? `${label} 已连接，我可以开始帮你干活了。`
      : `${label} is connected, and I'm ready to get to work.`,
    capabilitiesIntro: zh ? '以下是我能帮你做的一些事：' : "Here's some of what I can do with it:",
    capabilities,
    question: zh
      ? `要我先帮你找几件能帮上忙的事吗？我只读取最近的 ${label} 内容找思路，不会发送、删除或修改任何内容。`
      : `Want me to find a few things I can help with? I'll just read your recent ${label} activity for ideas. Nothing gets sent, deleted, or changed.`,
    suggestOption: zh ? '帮我推荐第一个任务' : 'Suggest a first task',
    somethingElseOption: zh ? '我自己说想做什么' : 'Something else',
    readOnlyPrompt,
  };
}

export function FirstConnectFollowupCard({
  connectorId,
  label,
  language,
  disabled = false,
  onSuggestFirstTask,
  onSomethingElse,
  onDismiss,
  className,
}: {
  connectorId: string;
  label: string;
  language: StoredLanguage;
  disabled?: boolean;
  onSuggestFirstTask: (prompt: string) => void;
  onSomethingElse: () => void;
  onDismiss?: () => void;
  className?: string;
}) {
  const copy = buildFirstConnectCopy(connectorId, label, language);

  return (
    <div
      data-testid="first-connect-followup"
      className={cn('space-y-3', className)}
    >
      <div className="relative max-w-xl rounded-2xl border border-edge-subtle bg-surface-panel px-4 py-3.5 text-sm leading-relaxed text-fg">
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={language === 'zh' ? '关闭提示' : 'Dismiss suggestion'}
            className="absolute right-2.5 top-2.5 rounded-lg p-1 text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        ) : null}
        <p className="pr-6 font-medium text-fg">{copy.connectedHeadline}</p>
        <p className="mt-2 text-fg-muted">{copy.capabilitiesIntro}</p>
        <ul className="mt-1.5 list-disc space-y-1 pl-5 text-fg-muted">
          {copy.capabilities.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>

      <div className="max-w-xl rounded-2xl border border-edge bg-surface-base p-4">
        <p className="text-sm font-medium leading-relaxed text-fg">{copy.question}</p>
        <div className="mt-3 space-y-2">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onSuggestFirstTask(copy.readOnlyPrompt)}
            className={cn(
              'flex w-full items-center gap-3 rounded-xl border border-edge bg-surface-panel px-3.5 py-2.5 text-left text-sm font-medium text-fg',
              'hover:border-accent/40 hover:bg-surface-hover',
              interaction.transition,
              interaction.focusRingPanel,
              interaction.disabled,
            )}
          >
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-xs font-semibold text-accent">
              A
            </span>
            <span>{copy.suggestOption}</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onSomethingElse}
            className={cn(
              'flex w-full items-center gap-3 rounded-xl border border-edge bg-surface-panel px-3.5 py-2.5 text-left text-sm font-medium text-fg',
              'hover:border-edge-strong hover:bg-surface-hover',
              interaction.transition,
              interaction.focusRingPanel,
              interaction.disabled,
            )}
          >
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-hover text-xs font-semibold text-fg-muted">
              B
            </span>
            <span>{copy.somethingElseOption}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
