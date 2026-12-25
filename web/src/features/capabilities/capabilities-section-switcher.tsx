import { Link } from 'react-router-dom';

import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { preloadRouteForPath } from '@/lib/route-preload';
import {
  CAPABILITY_SECTIONS,
  capabilityPath,
  type CapabilitySection,
} from '@/navigation/product-navigation';
import { PRODUCT_SECTION_ICONS } from '@/navigation/section-icons';
import { useLocaleStore } from '@/stores/locale-store';
import { resolveRememberedRoute, useNavRouteMemoryStore } from '@/stores/nav-route-memory-store';

export function CapabilitiesSectionSwitcher({ active }: { active: CapabilitySection }) {
  const language = useLocaleStore((state) => state.language);
  const rememberedRoutes = useNavRouteMemoryStore((state) => state.routes);
  const messageBundle = messages(language);
  const sectionsCopy = messageBundle.productNavigation.sections;
  const activeTitle = sectionsCopy[`capabilities-${active}`];

  return (
    <div className="flex min-w-0 max-w-full items-center">
      <h1 className="sr-only">{activeTitle}</h1>
      <nav
        aria-label={messageBundle.productNavigation.domains.capabilities}
        className="inline-flex min-w-0 max-w-full items-center overflow-x-auto rounded-lg bg-surface-inset p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {CAPABILITY_SECTIONS.map((section) => {
          const sectionId = `capabilities-${section}` as const;
          const Icon = PRODUCT_SECTION_ICONS[sectionId];
          const selected = section === active;
          const to = resolveRememberedRoute(
            rememberedRoutes,
            `capabilities:${section}`,
            capabilityPath(section),
            selected,
          );
          return (
            <Link
              key={section}
              to={to}
              aria-current={selected ? 'page' : undefined}
              onMouseEnter={() => preloadRouteForPath(to)}
              onFocus={() => preloadRouteForPath(to)}
              className={cn(
                'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:px-3 sm:text-sm',
                selected
                  ? 'bg-surface-panel text-fg shadow-xs'
                  : 'text-fg-muted hover:text-fg',
              )}
            >
              <Icon className="size-3.5 shrink-0" aria-hidden />
              <span>{sectionsCopy[sectionId]}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
