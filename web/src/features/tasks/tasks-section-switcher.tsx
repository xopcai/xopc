import { FolderKanban, Target, Workflow } from 'lucide-react';
import { useMemo } from 'react';

import {
  SortableSectionSwitcher,
  type SortableSectionItem,
} from '@/components/ui/sortable-section-switcher';
import {
  workSectionPath,
  type WorkSection,
} from '@/navigation/product-navigation';
import { useLocaleStore } from '@/stores/locale-store';

export type TasksHubSection = WorkSection;

export function TasksSectionSwitcher({ active }: { active: TasksHubSection }) {
  const zh = useLocaleStore((state) => state.language) === 'zh';

  const items = useMemo<readonly SortableSectionItem<TasksHubSection>[]>(
    () => [
      { id: 'tasks', to: workSectionPath('tasks'), label: zh ? '任务' : 'Tasks', icon: Target, memoryKey: 'work:tasks' },
      { id: 'projects', to: workSectionPath('projects'), label: zh ? '项目' : 'Projects', icon: FolderKanban, memoryKey: 'work:projects' },
      { id: 'automations', to: workSectionPath('automations'), label: zh ? '自动化' : 'Automations', icon: Workflow, memoryKey: 'work:automations' },
    ],
    [zh],
  );

  return (
    <SortableSectionSwitcher
      scope="work"
      active={active}
      ariaLabel={zh ? '事项视图' : 'Work views'}
      items={items}
    />
  );
}
