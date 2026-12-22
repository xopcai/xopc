import { Calendar, FolderKanban, Target, Workflow } from 'lucide-react';
import { Link } from 'react-router-dom';

import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { cn } from '@/lib/cn';
import { preloadRouteForPath } from '@/lib/route-preload';
import { useLocaleStore } from '@/stores/locale-store';
import { resolveRememberedRoute, useNavRouteMemoryStore } from '@/stores/nav-route-memory-store';

export type TasksHubSection = 'tasks' | 'projects' | 'automations' | 'calendar';

const SECTIONS: ReadonlyArray<{
  id: TasksHubSection;
  to: string;
  zh: string;
  en: string;
  icon: typeof Target;
}> = [
  { id: 'tasks', to: '/tasks', zh: '任务', en: 'Tasks', icon: Target },
  { id: 'projects', to: '/projects', zh: '项目', en: 'Projects', icon: FolderKanban },
  { id: 'automations', to: '/tasks/automations', zh: '自动化', en: 'Automations', icon: Workflow },
  { id: 'calendar', to: '/tasks/calendar', zh: '日历', en: 'Calendar', icon: Calendar },
];

export function TasksSectionSwitcher({ active }: { active: TasksHubSection }) {
  const zh = useLocaleStore((state) => state.language) === 'zh';
  const rememberedRoutes = useNavRouteMemoryStore((state) => state.routes);
  const activeItem = SECTIONS.find((item) => item.id === active) ?? SECTIONS[0];

  return (
    <div className="flex min-w-0 max-w-full items-center">
      <h1 className="sr-only">{zh ? activeItem.zh : activeItem.en}</h1>
      <SlidingTabList
        as="nav"
        aria-label={zh ? '事项视图' : 'Work views'}
        indicatorClassName="rounded-md bg-surface-panel shadow-surface"
        className="inline-flex min-w-0 max-w-full items-center overflow-x-auto rounded-lg bg-surface-inset p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {SECTIONS.map((item) => {
          const Icon = item.icon;
          const selected = item.id === active;
          const to = resolveRememberedRoute(rememberedRoutes, `work:${item.id}`, item.to, selected);
          return (
            <Link
              key={item.id}
              to={to}
              aria-current={selected ? 'page' : undefined}
              onMouseEnter={() => preloadRouteForPath(to)}
              onPointerDown={() => preloadRouteForPath(to)}
              onFocus={() => preloadRouteForPath(to)}
              className={cn(
                'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:px-3 sm:text-sm',
                selected
                  ? 'bg-surface-panel text-fg shadow-surface'
                  : 'text-fg-muted hover:text-fg',
              )}
            >
              <Icon className="size-3.5 shrink-0" aria-hidden />
              <span>{zh ? item.zh : item.en}</span>
            </Link>
          );
        })}
      </SlidingTabList>
    </div>
  );
}
