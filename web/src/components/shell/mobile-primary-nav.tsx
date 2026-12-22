import { Link, useLocation } from 'react-router-dom';

import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import {
  MOBILE_PRIMARY_SECTIONS,
  productSectionAtLocation,
  productSectionDefinition,
} from '@/navigation/product-navigation';
import { PRODUCT_SECTION_ICONS } from '@/navigation/section-icons';
import { useLocaleStore } from '@/stores/locale-store';
import { resolveRememberedRoute, useNavRouteMemoryStore } from '@/stores/nav-route-memory-store';

export function MobilePrimaryNav() {
  const { pathname, search } = useLocation();
  const language = useLocaleStore((state) => state.language);
  const rememberedRoutes = useNavRouteMemoryStore((state) => state.routes);
  const copy = messages(language).productNavigation;
  const activeSection = productSectionAtLocation(pathname, search);

  return (
    <nav
      data-mobile-primary-nav=""
      aria-label={copy.primaryAria}
      className="flex shrink-0 border-t border-edge-subtle bg-surface-panel pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      {MOBILE_PRIMARY_SECTIONS.map((sectionId) => {
        const section = productSectionDefinition(sectionId);
        const Icon = PRODUCT_SECTION_ICONS[sectionId];
        const active = sectionId === activeSection;
        const to = resolveRememberedRoute(rememberedRoutes, `nav:${sectionId}`, section.path, active);
        return (
          <Link
            key={sectionId}
            to={to}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 text-xs font-medium transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
              active ? 'text-accent-fg' : 'text-fg-muted',
            )}
          >
            <Icon className="size-5" strokeWidth={1.75} aria-hidden />
            <span className="max-w-full truncate">{copy.sections[sectionId]}</span>
          </Link>
        );
      })}
    </nav>
  );
}
