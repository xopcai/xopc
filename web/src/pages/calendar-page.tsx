import { CalendarWorkspace } from '@/features/calendar/calendar-workspace';
import { TasksSectionSwitcher } from '@/features/tasks/tasks-section-switcher';

const CALENDAR_HEADER = <TasksSectionSwitcher active="calendar" />;

export function CalendarPage() {
  return <CalendarWorkspace headerMain={CALENDAR_HEADER} />;
}
