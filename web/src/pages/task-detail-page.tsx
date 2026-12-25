import { useParams } from 'react-router-dom';

import { TaskDetailView, type TaskHeaderState } from '@/features/tasks/task-detail-view';

export { TaskDetailView, type TaskHeaderState };

export function TaskDetailPage() {
  const { taskId = '' } = useParams();
  return <TaskDetailView taskId={taskId} presentation="page" />;
}
