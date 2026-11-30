import { useLocation, useNavigate, useParams } from 'react-router-dom';

import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { useLocaleStore } from '@/stores/locale-store';
import { ChatPage } from '@/features/chat/chat-page';
import { useTaskDetail } from '@/features/tasks/use-task-detail';

export function TaskChatPage() {
  const { taskId = '' } = useParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const zh = useLocaleStore(store => store.language) === 'zh';
  const { data, error, isLoading, conversationLoading, conversationError } = useTaskDetail(taskId);
  const conversationId = data?.conversation.activeConversationId ?? null;

  const awaitingAssignment = !conversationId && data?.allocation && data.allocation.status !== 'assigned';
  if (isLoading || conversationLoading || (data && !conversationId && !conversationError && !awaitingAssignment)) {
    return <div className="flex h-full flex-col gap-4 p-6 pt-[calc(var(--app-chat-header-height,0px)+1.5rem)]" aria-busy><Skeleton className="h-10 w-64" /><Skeleton className="min-h-0 flex-1 rounded-xl" /></div>;
  }
  if (error || conversationError || awaitingAssignment || !data) {
    return <div className="grid h-full place-items-center px-4 pt-[var(--app-chat-header-height,0px)] text-center">
      <div className="space-y-3">
        <p className="text-sm text-danger">{awaitingAssignment
          ? (zh ? '任务尚未分配执行者。' : 'This task has no assigned executor yet.')
          : (zh ? '无法打开任务对话。' : 'Task conversation could not be loaded.')}</p>
        {typeof state?.linkedChatOrigin === 'string' && <Button type="button" variant="ghost" onClick={() => navigate(-1)}>
          {zh ? '返回原对话' : 'Back to previous conversation'}
        </Button>}
      </div>
    </div>;
  }
  if (!conversationId) return null;
  return <ChatPage conversationId={conversationId} taskId={taskId} />;
}
