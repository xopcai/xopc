import * as Dialog from '@radix-ui/react-dialog';
import {
  Archive,
  Boxes,
  Calendar,
  ChevronRight,
  FolderKanban,
  Layers3,
  ListTodo,
  MessageSquareMore,
  MonitorSmartphone,
  Plug,
  Sparkles,
  Store,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import {
  isModuleVisibleInNav,
  useWorkspaceDisclosureStore,
  type DisclosureModuleId,
  type ExperiencePreset,
} from '@/stores/workspace-disclosure-store';

interface ModuleDescriptor {
  id: DisclosureModuleId;
  path: string;
  Icon: LucideIcon;
  zh: { label: string; desc: string };
  en: { label: string; desc: string };
}

const MODULE_DESCRIPTORS: readonly ModuleDescriptor[] = [
  {
    id: 'tasks',
    path: '/tasks',
    Icon: ListTodo,
    zh: { label: '任务', desc: '追踪需要长时间推进的持久任务与交付物' },
    en: { label: 'Tasks', desc: 'Track durable background tasks and deliveries' },
  },
  {
    id: 'projects',
    path: '/projects',
    Icon: FolderKanban,
    zh: { label: '项目', desc: '将相关对话与本地目录归档为独立工作空间' },
    en: { label: 'Projects', desc: 'Group related chats and folders into workspaces' },
  },
  {
    id: 'calendar',
    path: '/calendar',
    Icon: Calendar,
    zh: { label: '日历', desc: '统一日程、周期提醒与冲突检测工作区' },
    en: { label: 'Calendar', desc: 'Unified schedule, recurring events, and conflict checks' },
  },
  {
    id: 'automations',
    path: '/automations',
    Icon: Zap,
    zh: { label: '自动化', desc: '集中管理多条定时简报与跨会话自动流程' },
    en: { label: 'Automations', desc: 'Manage multiple schedules and automated workflows' },
  },
  {
    id: 'space',
    path: '/space',
    Icon: Archive,
    zh: { label: '资料库', desc: '沉淀笔记、调研报告与生成的多媒体文件' },
    en: { label: 'Library', desc: 'Store notes, research reports, and generated media' },
  },
  {
    id: 'apps',
    path: '/apps',
    Icon: Boxes,
    zh: { label: '应用工坊', desc: '本地应用商店与对话生成的交互小工具' },
    en: { label: 'Apps', desc: 'Local app store and interactive tools built in chat' },
  },
  {
    id: 'capabilities',
    path: '/capabilities/extensions',
    Icon: Layers3,
    zh: { label: '能力中心', desc: '技能、插件、多智能体与底层扩展管理' },
    en: { label: 'Capabilities', desc: 'Manage skills, plugins, agents, and extensions' },
  },
];

interface DiscoveryShortcut {
  id: string;
  to: string;
  Icon: LucideIcon;
  zh: { label: string; desc: string };
  en: { label: string; desc: string };
}

const DISCOVERY_SHORTCUTS: readonly DiscoveryShortcut[] = [
  {
    id: 'agent-store',
    to: '/capabilities/agents?tab=store',
    Icon: Store,
    zh: { label: '找专家帮手（智能体商店）', desc: '安装专业领域智能体或配置外部编码代理' },
    en: { label: 'Find Specialists (Agent Store)', desc: 'Install specialist agents or external coding runtimes' },
  },
  {
    id: 'apps-store',
    to: '/apps',
    Icon: Boxes,
    zh: { label: '装实用小工具（应用商店）', desc: '浏览本地应用模板与社区应用目录' },
    en: { label: 'Install Tools (Apps Store)', desc: 'Browse local app templates and store catalog' },
  },
  {
    id: 'connectors',
    to: '/capabilities/connectors',
    Icon: Plug,
    zh: { label: '连常用软件（连接器）', desc: '接入邮件、日历、GitHub、Linear 与网盘' },
    en: { label: 'Connect Apps (Connectors)', desc: 'Connect Gmail, Calendar, GitHub, Linear, and Drive' },
  },
  {
    id: 'channels',
    to: '/capabilities/channels',
    Icon: MessageSquareMore,
    zh: { label: '连消息通道', desc: '在微信、企业微信、Slack 或 Telegram 中随时找助理' },
    en: { label: 'Messaging Channels', desc: 'Reach your assistant from Weixin, WeCom, Slack, or Telegram' },
  },
  {
    id: 'devices',
    to: '/capabilities/devices',
    Icon: MonitorSmartphone,
    zh: { label: '多端与设备配对', desc: '配对手机 App、浏览器扩展与远程执行设备' },
    en: { label: 'Devices & Pairing', desc: 'Pair mobile apps, browser extensions, and execution hosts' },
  },
  {
    id: 'deep-understanding',
    to: '/onboarding/workspace',
    Icon: Sparkles,
    zh: { label: '深度理解与偏好校准', desc: '选择性授权本地笔记与目录，让助理更懂你的习惯' },
    en: { label: 'Deep Understanding', desc: 'Optionally share notes and folders to personalize your workspace' },
  },
];

const PRESET_OPTIONS: ReadonlyArray<{
  id: ExperiencePreset;
  zh: { label: string; hint: string };
  en: { label: string; hint: string };
}> = [
  {
    id: 'focused',
    zh: { label: '专注模式', hint: '干净起点，模块在对话用到时自然出现' },
    en: { label: 'Focused', hint: 'Clean entry; modules appear naturally as you use them' },
  },
  {
    id: 'standard',
    zh: { label: '标准工作台', hint: '常驻工作台、任务、项目、日历与资料库' },
    en: { label: 'Standard', hint: 'Workbench, Tasks, Projects, Calendar, and Library pinned' },
  },
  {
    id: 'full',
    zh: { label: '完整模式', hint: '展开全部产品域、能力中心与应用工坊' },
    en: { label: 'Full', hint: 'Show all domains, Capabilities, Apps, and full controls' },
  },
];

export function presetLabel(preset: ExperiencePreset, language: 'zh' | 'en'): string {
  const match = PRESET_OPTIONS.find((item) => item.id === preset);
  return match ? (language === 'zh' ? match.zh.label : match.en.label) : preset;
}

export function ExploreCenterDialog() {
  const navigate = useNavigate();
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const open = useWorkspaceDisclosureStore((s) => s.exploreOpen);
  const setOpen = useWorkspaceDisclosureStore((s) => s.setExploreOpen);
  const disclosure = useWorkspaceDisclosureStore((s) => s.disclosure);
  const setPreset = useWorkspaceDisclosureStore((s) => s.setPreset);
  const setModuleVisibility = useWorkspaceDisclosureStore((s) => s.setModuleVisibility);

  const openPath = (path: string) => {
    setOpen(false);
    navigate(path);
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
        <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(39rem,calc(100dvh-2rem))] w-[min(46rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-float focus:outline-none">
          <div className="flex shrink-0 items-start justify-between gap-4 border-b border-edge px-5 py-4">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-base font-semibold tracking-tight text-fg">
                {zh ? '探索中心' : 'Explore & Modules'}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-xs leading-5 text-fg-muted">
                {zh
                  ? '保持界面安静。按需开关模块或直接探索专家、应用与外部连接，随时一键切换视图密度。'
                  : 'Keep your workspace calm. Toggle modules on demand, jump into stores and connections, or switch workspace density anytime.'}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button
                type="button"
                variant="ghost"
                className="-mr-2 -mt-1 size-8 shrink-0 rounded-lg p-0"
                aria-label={zh ? '关闭' : 'Close'}
              >
                <X className="size-4" aria-hidden />
              </Button>
            </Dialog.Close>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <div className="flex flex-col gap-6">
              <section aria-labelledby="explore-preset-heading">
                <h2 id="explore-preset-heading" className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">
                  {zh ? '界面模式' : 'Workspace density'}
                </h2>
                <div className="mt-2.5 grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label={zh ? '界面模式' : 'Workspace density'}>
                  {PRESET_OPTIONS.map((option) => {
                    const active = disclosure.preset === option.id;
                    const copy = zh ? option.zh : option.en;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => void setPreset(option.id)}
                        className={cn(
                          'flex flex-col items-start rounded-xl border p-3 text-left transition-colors',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                          active
                            ? 'border-accent bg-accent-soft text-fg'
                            : 'border-edge bg-surface-grouped text-fg-muted hover:bg-surface-hover hover:text-fg',
                        )}
                      >
                        <span className={cn('text-sm font-semibold', active ? 'text-accent-fg' : 'text-fg')}>
                          {copy.label}
                        </span>
                        <span className="mt-1 text-xs leading-4 text-fg-muted">{copy.hint}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section aria-labelledby="explore-modules-heading">
                <div className="flex items-center justify-between gap-2">
                  <h2 id="explore-modules-heading" className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">
                    {zh ? '导航模块（对话用到时也会自动点亮）' : 'Navigation modules (auto-revealed on use)'}
                  </h2>
                </div>
                <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
                  {MODULE_DESCRIPTORS.map((mod) => {
                    const visible = isModuleVisibleInNav(disclosure, mod.id);
                    const copy = zh ? mod.zh : mod.en;
                    return (
                      <div
                        key={mod.id}
                        className="flex items-start justify-between gap-3 rounded-xl border border-edge bg-surface-grouped p-3"
                      >
                        <button
                          type="button"
                          onClick={() => openPath(mod.path)}
                          className="group flex min-w-0 flex-1 items-start gap-2.5 text-left focus-visible:outline-none"
                        >
                          <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-panel text-fg-muted group-hover:text-accent-fg">
                            <mod.Icon className="size-4" strokeWidth={1.75} aria-hidden />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-fg group-hover:text-accent-fg">
                              {copy.label}
                            </span>
                            <span className="mt-0.5 block text-xs leading-4 text-fg-muted">{copy.desc}</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={visible}
                          aria-label={zh ? `切换${copy.label}可见性` : `Toggle ${copy.label}`}
                          onClick={() => void setModuleVisibility(mod.id, !visible)}
                          className={cn(
                            'relative mt-1 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors',
                            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-overlay',
                            visible ? 'bg-accent' : 'bg-surface-inset',
                          )}
                        >
                          <span
                            className={cn(
                              'inline-block size-4 rounded-full bg-surface-panel shadow-sm transition-transform',
                              visible ? 'translate-x-4' : 'translate-x-0.5',
                            )}
                          />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section aria-labelledby="explore-discover-heading">
                <h2 id="explore-discover-heading" className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">
                  {zh ? '发现专家、应用与外部连接' : 'Discover specialists, apps & connections'}
                </h2>
                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {DISCOVERY_SHORTCUTS.map((shortcut) => {
                    const copy = zh ? shortcut.zh : shortcut.en;
                    return (
                      <button
                        key={shortcut.id}
                        type="button"
                        onClick={() => openPath(shortcut.to)}
                        className="group flex items-center gap-3 rounded-xl border border-edge bg-surface-panel p-3 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-fg">
                          <shortcut.Icon className="size-4" strokeWidth={1.75} aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-fg">{copy.label}</span>
                          <span className="mt-0.5 block truncate text-xs text-fg-muted">{copy.desc}</span>
                        </span>
                        <ChevronRight className="size-4 shrink-0 text-fg-subtle group-hover:text-fg" aria-hidden />
                      </button>
                    );
                  })}
                </div>
              </section>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
