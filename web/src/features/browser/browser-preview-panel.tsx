import { CheckCircle2, ExternalLink, Globe, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  focusChromeExtensionTab,
  isChromePreviewPaused,
  resumeChromeExtensionTask,
  useBrowserPreviewStatus,
  type BrowserPreviewStatus,
} from './managed-browser-control';
import { ManagedBrowserView } from '@/features/browser/managed-browser-view';
import { useLocaleStore } from '@/stores/locale-store';

export function BrowserPreviewPanel({ conversationId, mode = 'extension' }: { conversationId: string; mode?: 'extension' | 'managed' }) {
  const { data, isLoading, error, mutate } = useBrowserPreviewStatus(conversationId);
  if ((data?.mode ?? mode) === 'managed') return <ManagedBrowserView conversationId={conversationId} />;
  return (
    <ExtensionBrowserActivityPanel
      conversationId={conversationId}
      data={data}
      loading={Boolean(isLoading) && data === undefined}
      hasError={Boolean(error) && data === undefined}
      onRefresh={() => { void mutate(); }}
    />
  );
}

function ExtensionBrowserActivityPanel({
  conversationId,
  data,
  loading,
  hasError,
  onRefresh,
}: {
  conversationId: string;
  data?: BrowserPreviewStatus;
  loading: boolean;
  hasError: boolean;
  onRefresh: () => void;
}) {
  const zh = useLocaleStore(state => state.language === 'zh');
  const [focusing, setFocusing] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [actionMessage, setActionMessage] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setActionMessage(null);
  }, [conversationId, data?.status]);

  const handleFocusChrome = async () => {
    if (focusing) return;
    setFocusing(true);
    setActionMessage(null);
    const waitingUser = data?.mode === 'extension' && data.status === 'needs_user';
    try {
      await focusChromeExtensionTab(conversationId);
      setActionMessage({
        tone: 'info',
        text: waitingUser
          ? (zh ? '已切换到 Chrome 对应网页，完成后点下方「已完成，继续」。' : 'Switched to the Chrome tab. Choose "Done, resume" when finished.')
          : (zh ? '已切换到 Chrome 对应网页。' : 'Switched to the Chrome tab.'),
      });
    } catch (error) {
      setActionMessage({
        tone: 'error',
        text: error instanceof Error && error.message
          ? error.message
          : (zh ? '未能自动切换 Chrome，请手动打开 Chrome 中对应标签页。' : 'Could not focus Chrome automatically. Switch to the Chrome tab manually.'),
      });
    } finally {
      setFocusing(false);
    }
  };

  const handleResume = async () => {
    if (resuming) return;
    setResuming(true);
    setActionMessage(null);
    try {
      await resumeChromeExtensionTask(conversationId);
      onRefresh();
    } catch (error) {
      setActionMessage({
        tone: 'error',
        text: error instanceof Error && error.message
          ? error.message
          : (zh ? '未能交还控制权，请重试。' : 'Could not hand control back. Please retry.'),
      });
    } finally {
      setResuming(false);
    }
  };

  if (data?.mode === 'extension' && data.status === 'needs_user') {
    return (
      <section role="status" className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col items-center justify-center p-5 text-sm">
        <div className="w-full space-y-4 rounded-2xl border border-edge bg-surface-overlay p-5">
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400" aria-hidden>
              <Globe className="size-4" />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-medium text-fg">{zh ? '请在 Chrome 中操作网页' : 'Continue in Chrome'}</p>
              <p className="truncate text-xs text-fg-muted">{[data.sourceDevice, data.url].filter(Boolean).join(' · ')}</p>
              {data.reason ? <p className="pt-1 text-xs leading-relaxed text-fg-muted">{data.reason}</p> : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="primary"
              disabled={focusing || resuming}
              onClick={() => { void handleFocusChrome(); }}
              className="flex-1 gap-1.5"
            >
              {focusing ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <ExternalLink className="size-3.5" aria-hidden />}
              {zh ? '前往 Chrome' : 'Open Chrome'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={focusing || resuming}
              onClick={() => { void handleResume(); }}
              className="flex-1 gap-1.5"
            >
              {resuming ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <CheckCircle2 className="size-3.5" aria-hidden />}
              {zh ? '已完成，继续' : 'Done, resume'}
            </Button>
          </div>
          {actionMessage ? (
            <p role={actionMessage.tone === 'error' ? 'alert' : 'status'} className={`text-xs ${actionMessage.tone === 'error' ? 'text-danger' : 'text-fg-muted'}`}>
              {actionMessage.text}
            </p>
          ) : null}
        </div>
      </section>
    );
  }

  if (isChromePreviewPaused(data)) {
    return (
      <section role="status" className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col items-center justify-center gap-2 p-5 text-center text-sm">
        <p className="font-medium">{zh ? '为保护敏感信息，已暂停共享画面' : 'Preview paused to protect sensitive information'}</p>
        <p className="text-fg-muted">
          {zh
            ? '可在原 Chrome 标签页查看。需要你接手时，对话会显示接管入口。'
            : 'You can view the original Chrome tab. If your input is needed, the chat will show how to take over.'}
        </p>
      </section>
    );
  }

  if (loading) {
    return (
      <section role="status" className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col items-center justify-center gap-3 p-5">
        <Skeleton className="h-5 w-44" />
        <Skeleton className="h-9 w-36 rounded-lg" />
      </section>
    );
  }

  if (hasError || !data || data.available === false) {
    return (
      <section role="status" className="flex min-h-0 flex-1 items-center justify-center p-5 text-center text-sm text-fg-muted">
        {zh ? '当前没有可预览的 Chrome 任务页面。' : 'There is currently no Chrome task page to preview.'}
      </section>
    );
  }

  return (
    <section role="status" className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col items-center justify-center gap-3 p-5 text-center text-sm">
      <p className="font-medium text-fg">{zh ? '任务正在你的 Chrome 标签页中运行' : 'Running in your Chrome tab'}</p>
      {data?.url ? <p className="max-w-full truncate text-xs text-fg-muted">{data.url}</p> : null}
      <Button
        type="button"
        variant="secondary"
        disabled={focusing}
        onClick={() => { void handleFocusChrome(); }}
        className="gap-1.5"
      >
        {focusing ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <ExternalLink className="size-3.5" aria-hidden />}
        {zh ? '前往 Chrome 查看' : 'View in Chrome'}
      </Button>
      {actionMessage ? (
        <p role={actionMessage.tone === 'error' ? 'alert' : 'status'} className={`text-xs ${actionMessage.tone === 'error' ? 'text-danger' : 'text-fg-muted'}`}>
          {actionMessage.text}
        </p>
      ) : null}
    </section>
  );
}
