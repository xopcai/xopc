import { FileText, FolderOpen } from 'lucide-react';
import { useMemo } from 'react';

import {
  SortableSectionSwitcher,
  type SortableSectionItem,
} from '@/components/ui/sortable-section-switcher';
import {
  librarySectionPath,
  type LibrarySection,
} from '@/navigation/product-navigation';
import { useLocaleStore } from '@/stores/locale-store';

export type { LibrarySection };

export function LibrarySectionSwitcher({ active }: { active: LibrarySection }) {
  const zh = useLocaleStore((state) => state.language) === 'zh';

  const items = useMemo<readonly SortableSectionItem<LibrarySection>[]>(
    () => [
      { id: 'notes', to: librarySectionPath('notes'), label: zh ? '笔记' : 'Notes', icon: FileText, memoryKey: 'library:notes' },
      { id: 'files', to: librarySectionPath('files'), label: zh ? '文件' : 'Files', icon: FolderOpen, memoryKey: 'library:files' },
    ],
    [zh],
  );

  return (
    <SortableSectionSwitcher
      scope="library"
      active={active}
      ariaLabel={zh ? '资料库视图' : 'Library views'}
      items={items}
    />
  );
}
