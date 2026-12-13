import { cn } from '@/lib/cn';

export function MemoryDiffView({ diff, zh = true }: { diff: string; zh?: boolean }) {
  if (!diff.trim()) {
    return <p className="text-xs text-fg-subtle">{zh ? '无文本差异' : 'No textual diff'}</p>;
  }
  const lines = diff.split('\n');
  return (
    <div className="overflow-x-auto rounded-lg border border-edge-subtle bg-surface-base font-mono text-xs leading-5">
      {lines.map((line, index) => {
        const isHeader = line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('@@ ');
        const isAdded = !isHeader && line.startsWith('+');
        const isRemoved = !isHeader && line.startsWith('-');
        return (
          <div
            key={`${index}-${line.slice(0, 16)}`}
            className={cn(
              'whitespace-pre-wrap break-all px-3 py-0.5',
              isHeader && 'hidden bg-surface-panel text-fg-subtle sm:block',
              isAdded && 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
              isRemoved && 'bg-rose-500/10 text-rose-700 dark:text-rose-300',
              !isHeader && !isAdded && !isRemoved && 'hidden text-fg-muted sm:block',
            )}
          >
            {line || ' '}
          </div>
        );
      })}
    </div>
  );
}
