import { Check, ChevronDown, ChevronRight, Copy, WrapText } from 'lucide-react';
import { useState } from 'react';

import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

const COLLAPSED_STRING_LINES = 12;

function PrimitiveValue({
  value,
  wrap,
}: {
  value: unknown;
  wrap: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  if (value === null) return <span className="text-fg-subtle">null</span>;
  if (value === undefined) return <span className="text-fg-subtle">undefined</span>;
  if (typeof value === 'boolean') return <span className="text-accent-fg">{String(value)}</span>;
  if (typeof value === 'number') return <span className="text-success-fg">{String(value)}</span>;
  if (typeof value === 'string') {
    const lines = value.split('\n');
    const isLong = lines.length > COLLAPSED_STRING_LINES || value.length > 600;
    const displayText = !isLong || expanded
      ? value
      : `${lines.slice(0, COLLAPSED_STRING_LINES).join('\n').slice(0, 600)}…`;
    return (
      <span className="inline">
        <span className={cn('text-warning-fg', wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre')}>
          "{displayText}"
        </span>
        {isLong && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="ml-1.5 rounded bg-surface-hover px-1 py-px font-sans text-[10px] text-accent-fg hover:underline"
          >
            {expanded ? '收起' : `展开 (${lines.length} 行)`}
          </button>
        )}
      </span>
    );
  }
  return <span className="text-fg-muted">{String(value)}</span>;
}

function JsonNode({
  name,
  value,
  depth,
  defaultExpandDepth,
  wrap,
}: {
  name?: string;
  value: unknown;
  depth: number;
  defaultExpandDepth: number;
  wrap: boolean;
}) {
  const isArray = Array.isArray(value);
  const isObject = value !== null && typeof value === 'object';
  const [open, setOpen] = useState(depth < defaultExpandDepth);

  if (!isObject) {
    return (
      <div className="flex items-start gap-1 py-px leading-5">
        {name !== undefined && (
          <span className="shrink-0 text-fg-muted">
            <span className="text-fg">{name}</span>
            <span className="text-fg-subtle">: </span>
          </span>
        )}
        <PrimitiveValue value={value} wrap={wrap} />
      </div>
    );
  }

  const entries = isArray
    ? (value as unknown[]).map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);
  const openBracket = isArray ? '[' : '{';
  const closeBracket = isArray ? ']' : '}';

  if (entries.length === 0) {
    return (
      <div className="py-px leading-5">
        {name !== undefined && (
          <span className="text-fg-muted">
            <span className="text-fg">{name}</span>
            <span className="text-fg-subtle">: </span>
          </span>
        )}
        <span className="text-fg-subtle">{openBracket}{closeBracket}</span>
      </div>
    );
  }

  return (
    <div className="py-px leading-5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-0.5 rounded px-0.5 text-left hover:bg-surface-hover"
      >
        {open
          ? <ChevronDown className="size-3 shrink-0 text-fg-subtle" aria-hidden />
          : <ChevronRight className="size-3 shrink-0 text-fg-subtle" aria-hidden />}
        {name !== undefined && (
          <span>
            <span className="text-fg">{name}</span>
            <span className="text-fg-subtle">: </span>
          </span>
        )}
        <span className="text-fg-subtle">
          {open ? openBracket : `${openBracket} ${entries.length} ${isArray ? 'items' : 'keys'} ${closeBracket}`}
        </span>
      </button>

      {open && (
        <div className="ml-3.5 border-l border-edge-subtle/70 pl-2.5">
          {entries.map(([k, v]) => (
            <JsonNode
              key={k}
              name={isArray ? `[${k}]` : k}
              value={v}
              depth={depth + 1}
              defaultExpandDepth={defaultExpandDepth}
              wrap={wrap}
            />
          ))}
          <div className="text-fg-subtle">{closeBracket}</div>
        </div>
      )}
    </div>
  );
}

export function JsonTree({
  data,
  label,
  defaultExpandDepth = 2,
  className,
}: {
  data: unknown;
  label?: string;
  defaultExpandDepth?: number;
  className?: string;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const [wrap, setWrap] = useState(true);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className={cn('overflow-hidden rounded-xl border border-edge-subtle bg-surface-grouped/70', className)}>
      <div className="flex items-center justify-between gap-2 border-b border-edge-subtle/70 bg-surface-panel/70 px-2.5 py-1 text-[11px] text-fg-subtle">
        <span className="truncate font-medium">{label ?? 'JSON'}</span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setWrap((v) => !v)}
            className={cn(
              'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors',
              wrap ? 'bg-accent-soft text-accent-fg' : 'hover:bg-surface-hover hover:text-fg',
            )}
            title={zh ? '切换自动换行' : 'Toggle line wrap'}
          >
            <WrapText className="size-3" aria-hidden />
            <span>{zh ? '换行' : 'Wrap'}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors hover:bg-surface-hover hover:text-fg"
            title={zh ? '复制 JSON' : 'Copy JSON'}
          >
            {copied ? <Check className="size-3 text-success-fg" aria-hidden /> : <Copy className="size-3" aria-hidden />}
            <span>{copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}</span>
          </button>
        </div>
      </div>
      <div className={cn('max-h-[28rem] overflow-auto p-3 font-mono text-[11px]', !wrap && 'whitespace-nowrap')}>
        <JsonNode value={data} depth={0} defaultExpandDepth={defaultExpandDepth} wrap={wrap} />
      </div>
    </div>
  );
}
