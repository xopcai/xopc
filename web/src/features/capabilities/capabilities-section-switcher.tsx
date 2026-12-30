import { useMemo } from 'react';

import {
  SortableSectionSwitcher,
  type SortableSectionItem,
} from '@/components/ui/sortable-section-switcher';
import { messages } from '@/i18n/messages';
import {
  CAPABILITY_SECTIONS,
  capabilityPath,
  type CapabilitySection,
} from '@/navigation/product-navigation';
import { PRODUCT_SECTION_ICONS } from '@/navigation/section-icons';
import { useLocaleStore } from '@/stores/locale-store';

export function CapabilitiesSectionSwitcher({ active }: { active: CapabilitySection }) {
  const language = useLocaleStore((state) => state.language);
  const messageBundle = messages(language);
  const sectionsCopy = messageBundle.productNavigation.sections;

  const items = useMemo<readonly SortableSectionItem<CapabilitySection>[]>(
    () =>
      CAPABILITY_SECTIONS.map((section) => {
        const sectionId = `capabilities-${section}` as const;
        return {
          id: section,
          label: sectionsCopy[sectionId],
          to: capabilityPath(section),
          icon: PRODUCT_SECTION_ICONS[sectionId],
          memoryKey: `capabilities:${section}`,
        };
      }),
    [sectionsCopy],
  );

  return (
    <SortableSectionSwitcher
      scope="capabilities"
      active={active}
      ariaLabel={messageBundle.productNavigation.domains.capabilities}
      items={items}
    />
  );
}
