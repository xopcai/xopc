import { Sparkles, X } from 'lucide-react';
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';

import { useLocaleStore } from '@/stores/locale-store';
import {
  useWorkspaceDisclosureStore,
  type DisclosureModuleId,
} from '@/stores/workspace-disclosure-store';

const SPOTLIGHT_COPY: Record<
  DisclosureModuleId,
  { path: string; zh: { title: string; body: string; cta: string }; en: { title: string; body: string; cta: string } }
> = {
  tasks: {
    path: '/tasks',
    zh: { title: '已为你点亮「任务」', body: '持久任务进度与交付结果都会汇总在工作区顶栏的「任务」中。', cta: '查看任务' },
    en: { title: 'Tasks is now visible', body: 'Durable background tasks and deliveries now appear under Tasks.', cta: 'Open Tasks' },
  },
  projects: {
    path: '/projects',
    zh: { title: '已为你点亮「项目」', body: '项目空间已展开，方便集中管理相关对话、文档与目录上下文。', cta: '打开项目' },
    en: { title: 'Projects is now visible', body: 'Your project workspace is ready to organize chats and local folders.', cta: 'Open Projects' },
  },
  calendar: {
    path: '/calendar',
    zh: { title: '已为你点亮「日历」', body: '你的日程安排与提醒已同步到日历视图，工作台也会展示近期日程。', cta: '打开日历' },
    en: { title: 'Calendar is now visible', body: 'Your events and reminders are now available in the Calendar view.', cta: 'Open Calendar' },
  },
  automations: {
    path: '/automations',
    zh: { title: '已为你点亮「自动化」', body: '你可以在这里统一查看和调整所有定时任务与自动执行规则。', cta: '打开自动化' },
    en: { title: 'Automations is now visible', body: 'Manage all recurring schedules and automated rules in one place.', cta: 'Open Automations' },
  },
  space: {
    path: '/space',
    zh: { title: '已为你点亮「资料库」', body: '保存的笔记、报告与资料已收录在侧边栏「资料库」（右键可随时收起）。', cta: '打开资料库' },
    en: { title: 'Library is now visible', body: 'Saved notes and files live in Library on the sidebar (right-click to unpin).', cta: 'Open Library' },
  },
  apps: {
    path: '/apps',
    zh: { title: '已为你点亮「应用工坊」', body: '保存或安装的小工具已固定在侧边栏「应用」，随时可直接打开。', cta: '打开应用' },
    en: { title: 'Apps is now visible', body: 'Your saved tools now live under Apps on the sidebar.', cta: 'Open Apps' },
  },
  capabilities: {
    path: '/capabilities/extensions',
    zh: { title: '已为你点亮「能力中心」', body: '技能、插件、智能体商店与外部连接已展开在侧边栏。', cta: '打开能力中心' },
    en: { title: 'Capabilities is now visible', body: 'Skills, plugins, Agent Store, and connections are now on the sidebar.', cta: 'Open Capabilities' },
  },
};

export function ModuleUnlockSpotlight() {
  const navigate = useNavigate();
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const spotlight = useWorkspaceDisclosureStore((s) => s.spotlight);
  const dismiss = useWorkspaceDisclosureStore((s) => s.dismissSpotlight);

  useEffect(() => {
    if (!spotlight) return;
    const timer = window.setTimeout(() => dismiss(), 7_500);
    return () => window.clearTimeout(timer);
  }, [dismiss, spotlight]);

  if (!spotlight) return null;
  const meta = SPOTLIGHT_COPY[spotlight.module];
  const copy = zh ? meta.zh : meta.en;

  return (
    <div
      role="status"
      aria-live="polite"
      data-disclosure-spotlight={spotlight.module}
      className="fixed bottom-5 right-5 z-[60] flex max-w-sm items-start gap-3 rounded-2xl border border-edge bg-surface-overlay/95 p-3.5 text-fg shadow-elevated backdrop-blur-md"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-fg" aria-hidden>
        <Sparkles className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold leading-5 text-fg">{copy.title}</p>
        <p className="mt-0.5 text-xs leading-5 text-fg-muted">{copy.body}</p>
        <button
          type="button"
          className="mt-1.5 text-xs font-medium text-accent-fg hover:underline"
          onClick={() => {
            dismiss();
            navigate(meta.path);
          }}
        >
          {copy.cta}
        </button>
      </div>
      <button
        type="button"
        aria-label={zh ? '关闭提示' : 'Dismiss'}
        onClick={dismiss}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}
