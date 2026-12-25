import { FileText, FolderOpen } from 'lucide-react';
import { Link } from 'react-router-dom';

import { cn } from '@/lib/cn';
import { preloadRouteForPath } from '@/lib/route-preload';
import { useLocaleStore } from '@/stores/locale-store';
import { resolveRememberedRoute, useNavRouteMemoryStore } from '@/stores/nav-route-memory-store';

export type LibrarySection = 'notes' | 'files';

const SECTIONS: ReadonlyArray<{
  id: LibrarySection;
  to: string;
  zh: string;
  en: string;
  icon: typeof FileText;
}> = [
  { id: 'notes', to: '/notes', zh: '笔记', en: 'Notes', icon: FileText },
  { id: 'files', to: '/space', zh: '文件', en: 'Files', icon: FolderOpen },
];

export function LibrarySectionSwitcher({ active }: { active: LibrarySection }) {
  const zh = useLocaleStore((state) => state.language) === 'zh';
  const rememberedRoutes = useNavRouteMemoryStore((state) => state.routes);
  const activeItem = SECTIONS.find((item) => item.id === active) ?? SECTIONS[0];

  return (
    <div className="flex min-w-0 items-center">
      <h1 className="sr-only">{zh ? activeItem.zh : activeItem.en}</h1>
      <nav
        aria-label={zh ? '资料库视图' : 'Library views'}
        className="inline-flex min-w-0 items-center rounded-lg bg-surface-inset p-0.5"
      >
        {SECTIONS.map((item) => {
          const Icon = item.icon;
          const selected = item.id === active;
          const to = resolveRememberedRoute(rememberedRoutes, `library:${item.id}`, item.to, selected);
          return (
            <Link
              key={item.id}
              to={to}
              aria-current={selected ? 'page' : undefined}
              onMouseEnter={() => preloadRouteForPath(to)}
              onPointerDown={() => preloadRouteForPath(to)}
              onFocus={() => preloadRouteForPath(to)}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:px-3 sm:text-sm',
                selected
                  ? 'bg-surface-panel text-fg shadow-xs'
                  : 'text-fg-muted hover:text-fg',
              )}
            >
              <Icon className="size-3.5 shrink-0" aria-hidden />
              <span>{zh ? item.zh : item.en}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
