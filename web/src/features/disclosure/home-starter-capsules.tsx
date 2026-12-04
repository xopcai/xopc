import { Calendar, Clock, FileSearch, Wrench, type LucideIcon } from 'lucide-react';

interface StarterCapsule {
  id: string;
  Icon: LucideIcon;
  zh: { title: string; prompt: string };
  en: { title: string; prompt: string };
}

const STARTER_CAPSULES: readonly StarterCapsule[] = [
  {
    id: 'calendar',
    Icon: Calendar,
    zh: {
      title: '安排本周重点日程',
      prompt: '帮我梳理今天和本周的重要安排，并在日历里帮我预留专注时段。',
    },
    en: {
      title: 'Plan this week’s schedule',
      prompt: 'Review my upcoming schedule and help block focused time on my calendar.',
    },
  },
  {
    id: 'schedule',
    Icon: Clock,
    zh: {
      title: '每天早 8 点发行业简报',
      prompt: '每天早上 8:00 帮我整理 3 条核心行业动态发给我。',
    },
    en: {
      title: 'Daily 8 AM briefing',
      prompt: 'Every morning at 8:00 AM, send me a concise 3-bullet industry briefing.',
    },
  },
  {
    id: 'research',
    Icon: FileSearch,
    zh: {
      title: '调研主题并存成文档',
      prompt: '帮我调研一个主题的核心要点，整理成清晰的结构化笔记保存下来。',
    },
    en: {
      title: 'Research & save a note',
      prompt: 'Research a topic for me and save a clear structured summary into my notes.',
    },
  },
  {
    id: 'tool',
    Icon: Wrench,
    zh: {
      title: '做一个轻量交互小看板',
      prompt: '帮我做一个轻量可交互的个人周计划或开销统计小看板。',
    },
    en: {
      title: 'Build a lightweight tracker',
      prompt: 'Build a small interactive weekly planner or expense tracker I can use right here.',
    },
  },
];

export function HomeStarterCapsules({
  language,
  onSelect,
}: {
  language: 'zh' | 'en';
  onSelect: (prompt: string) => void;
}) {
  const zh = language === 'zh';
  return (
    <div className="mt-4 grid gap-2 text-left sm:grid-cols-2" data-home-starter-capsules="">
      {STARTER_CAPSULES.map((item) => {
        const copy = zh ? item.zh : item.en;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(copy.prompt)}
            className="group flex items-center gap-2.5 rounded-xl border border-edge bg-surface-panel px-3 py-2.5 text-left transition-colors hover:border-accent/40 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-inset text-fg-muted group-hover:bg-accent-soft group-hover:text-accent-fg">
              <item.Icon className="size-3.5" strokeWidth={1.75} aria-hidden />
            </span>
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-fg">{copy.title}</span>
          </button>
        );
      })}
    </div>
  );
}
