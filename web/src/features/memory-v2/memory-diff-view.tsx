import { cn } from '@/lib/cn';

export function MemoryDiffView({ diff, zh = false }: { diff: string; zh?: boolean }) {
  if (!diff.trim()) {
    return <p className="text-xs text-fg-subtle">{zh ? '无文本差异' : 'No text differences'}</p>;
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
              isHeader && 'bg-surface-panel text-fg-subtle',
              isAdded && 'bg-success-soft text-success-fg',
              isRemoved && 'bg-danger-soft text-danger-fg',
              !isHeader && !isAdded && !isRemoved && 'text-fg-muted',
            )}
          >
            {line || ' '}
          </div>
        );
      })}
    </div>
  );
}
