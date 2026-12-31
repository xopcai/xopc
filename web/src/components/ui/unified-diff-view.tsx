import { useMemo } from 'react';

import { cn } from '@/lib/cn';

type DiffLineKind = 'file' | 'meta' | 'hunk' | 'add' | 'del' | 'context';

interface ParsedDiffLine {
  kind: DiffLineKind;
  text: string;
}

function classifyDiffLine(line: string): DiffLineKind {
  if (line.startsWith('diff --git ')) return 'file';
  if (line.startsWith('@@')) return 'hunk';
  if (
    line.startsWith('+++ ')
    || line.startsWith('--- ')
    || line.startsWith('index ')
    || line.startsWith('new file mode ')
    || line.startsWith('deleted file mode ')
    || line.startsWith('rename from ')
    || line.startsWith('rename to ')
    || line.startsWith('Binary files ')
  ) {
    return 'meta';
  }
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  return 'context';
}

export function UnifiedDiffView({
  diff,
  className,
  maxHeightClassName = 'max-h-72',
}: {
  diff: string;
  className?: string;
  maxHeightClassName?: string;
}) {
  const lines = useMemo<ParsedDiffLine[]>(() => {
    if (!diff) return [];
    return diff.split(/\r?\n/).map((line) => ({
      kind: classifyDiffLine(line),
      text: line,
    }));
  }, [diff]);

  if (lines.length === 0) return null;

  return (
    <div
      className={cn(
        'overflow-auto rounded-lg border border-edge-subtle bg-surface-panel font-mono text-xs leading-5',
        maxHeightClassName,
        className,
      )}
    >
      <div className="min-w-fit py-1.5">
        {lines.map((line, index) => (
          <div
            key={index}
            className={cn(
              'whitespace-pre px-3',
              line.kind === 'file' && 'mt-1.5 border-t border-edge-subtle pt-1.5 font-semibold text-fg first:mt-0 first:border-t-0 first:pt-0',
              line.kind === 'meta' && 'text-fg-subtle',
              line.kind === 'hunk' && 'bg-accent-soft text-accent-fg',
              line.kind === 'add' && 'bg-success-soft text-success-fg',
              line.kind === 'del' && 'bg-danger-soft text-danger-fg',
              line.kind === 'context' && 'text-fg-muted',
            )}
          >
            {line.text || ' '}
          </div>
        ))}
      </div>
    </div>
  );
}
