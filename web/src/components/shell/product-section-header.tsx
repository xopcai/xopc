import type { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import useSWR from 'swr';

import { PageTabs } from '@/components/ui/page-tabs';
import { PopoverSelect } from '@/components/ui/popover-select';
import { fetchAutomations } from '@/features/automations/automation-api';
import { messages } from '@/i18n/messages';
import { preloadRouteForPath } from '@/lib/route-preload';
import {
  productDomainAtPath,
  productDomainDefinition,
  productSectionAtLocation,
  showsProductSectionHeader,
  type ProductSectionId,
} from '@/navigation/product-navigation';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

export function ProductSectionHeader({ fallback }: { fallback: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const language = useLocaleStore((state) => state.language);
  const hasToken = useGatewayStore((state) => Boolean(state.conversationId));
  const copy = messages(language).productNavigation;
  const domainId = productDomainAtPath(location.pathname);
  const sectionId = productSectionAtLocation(location.pathname, location.search);

  const { data: automations } = useSWR(
    domainId === 'work' && hasToken ? 'work-header-automations' : null,
    () => fetchAutomations().catch(() => []),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  if (!domainId || !sectionId || !showsProductSectionHeader(location.pathname)) {
    return fallback;
  }

  const domain = productDomainDefinition(domainId);
  const hasAutomations = (automations?.length ?? 0) > 0;
  const visibleSections = domainId === 'work'
    ? domain.sections.filter((section) =>
        section.id !== 'work-automations' || section.id === sectionId || hasAutomations)
    : domain.sections;
  if (visibleSections.length <= 1) {
    return fallback;
  }
  const items = visibleSections.map((section) => ({
    id: section.id,
    label: copy.sections[section.id],
  }));
  const pathBySection = new Map(domain.sections.map((section) => [section.id, section.path]));
  const changeSection = (next: ProductSectionId) => {
    const path = pathBySection.get(next);
    if (path) {
      preloadRouteForPath(path);
      navigate(path);
    }
  };

  return (
    <div className="min-w-0">
      <h1 className="sr-only">{copy.domains[domainId]}</h1>
      <div className="hidden xl:block">
        <PageTabs
          items={items}
          activeTab={sectionId}
          onChange={changeSection}
          ariaLabel={copy.sectionsAria}
          tabIdPrefix={`${domainId}-section-tab`}
          className="overflow-y-hidden pb-0"
          buttonClassName="h-9 py-1.5 text-[0.9375rem]"
        />
      </div>
      <PopoverSelect
        value={sectionId}
        options={items.map((item) => ({ value: item.id, label: item.label }))}
        placeholder={copy.domains[domainId]}
        allowEmpty={false}
        ariaLabel={copy.sectionsAria}
        triggerClassName="h-9 w-auto min-w-[7.5rem] bg-surface-panel text-[0.9375rem] xl:hidden"
        contentClassName="min-w-[12rem]"
        onChange={(next) => changeSection(next as ProductSectionId)}
      />
    </div>
  );
}
