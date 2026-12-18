import { CircleDot } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

export function BrowserStopButton({
  zh,
  disabled,
  stopping,
  compact = false,
  className,
  onStop,
}: {
  zh: boolean;
  disabled: boolean;
  stopping?: boolean;
  compact?: boolean;
  className?: string;
  onStop: () => void;
}) {
  const label = zh ? '停止' : 'Stop';
  const ariaLabel = zh ? '停止任务' : 'Stop task';
  return (
    <Button
      type="button"
      title={ariaLabel}
      aria-label={ariaLabel}
      variant="ghost"
      disabled={disabled}
      onClick={() => { if (!disabled) onStop(); }}
      className={cn(
        'h-8 shrink-0 gap-1.5 rounded-lg px-2.5 text-xs font-medium text-rose-500 hover:bg-rose-500/10 hover:text-rose-500 dark:text-rose-400 dark:hover:text-rose-300',
        compact && 'h-7 px-2',
        className,
      )}
    >
      <CircleDot className="size-3.5 shrink-0" aria-hidden />
      <span>{stopping ? (zh ? '正在停止…' : 'Stopping…') : label}</span>
    </Button>
  );
}
