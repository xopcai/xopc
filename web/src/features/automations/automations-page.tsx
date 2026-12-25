import { TasksSectionSwitcher } from '@/features/tasks/tasks-section-switcher';

import { AutomationsWorkspace } from './automations-workspace';

const AUTOMATIONS_HEADER = <TasksSectionSwitcher active="automations" />;

export function AutomationsPage() {
  return <AutomationsWorkspace headerMain={AUTOMATIONS_HEADER} />;
}
