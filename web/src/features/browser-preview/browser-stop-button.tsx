import { Square } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function BrowserStopButton({ zh, disabled, stopping, onStop }: {
  zh: boolean;
  disabled: boolean;
  stopping?: boolean;
  onStop: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const label = zh ? '停止任务' : 'Stop task';
  return (
    <>
      <Button type="button" title={label} variant="ghost" disabled={disabled} onClick={() => setConfirming(true)}
        className="h-7 shrink-0 gap-1 px-2 text-xs text-fg-muted hover:text-danger">
        <Square className="size-2.5 fill-current @max-[30rem]/preview:size-3.5" aria-hidden />
        <span className="@max-[30rem]/preview:sr-only">{stopping ? (zh ? '正在停止…' : 'Stopping…') : label}</span>
      </Button>
      <ConfirmDialog
        open={confirming && !disabled}
        title={zh ? '停止浏览器任务？' : 'Stop browser task?'}
        description={zh ? '当前任务将终止。如果想让助手继续，请选择交还控制权。' : 'This ends the current task. To let the agent continue, hand back control.'}
        confirmLabel={label}
        cancelLabel={zh ? '取消' : 'Cancel'}
        destructive
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          if (!disabled) onStop();
        }}
      />
    </>
  );
}
