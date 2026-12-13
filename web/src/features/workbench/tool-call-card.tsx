import { ArrowUpRight, Check, CheckCircle2, ChevronDown, ChevronRight, Code2, Copy, FileText, Terminal, Wrench, XCircle } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import { formatBytes, formatDuration, type PairedToolCall } from './workbench-projection';

function extractTextResult(result: unknown): string | undefined {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return undefined;
  const rec = result as Record<string, unknown>;
  if (Array.isArray(rec.content)) {
    const texts = rec.content
      .filter((b): b is { type: string; text: string } => Boolean(b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string'))
      .map((b) => b.text);
    if (texts.length) return texts.join('\n');
  }
  if (typeof rec.error === 'string') return rec.error;
  return undefined;
}

function summarizeArgs(toolName: string, args: unknown): string | undefined {
  if (!args || typeof args !== 'object') return typeof args === 'string' ? args.slice(0, 100) : undefined;
  const rec = args as Record<string, unknown>;
  for (const key of ['path', 'filePath', 'command', 'cmd', 'query', 'pattern', 'url', 'task', 'goal']) {
    if (typeof rec[key] === 'string' && rec[key]) {
      return `${key}=${String(rec[key]).slice(0, 90)}`;
    }
  }
  const keys = Object.keys(rec);
  return keys.length ? `${toolName}(${keys.slice(0, 4).join(', ')})` : undefined;
}

function renderDiffLines(text: string) {
  const lines = text.split('\n');
  return (
    <pre className="max-h-80 overflow-auto rounded-xl bg-surface-grouped p-3 font-mono text-xs leading-5">
      {lines.map((line, idx) => {
        const cls = line.startsWith('+') && !line.startsWith('+++')
          ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
          : line.startsWith('-') && !line.startsWith('---')
            ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
            : line.startsWith('@@')
              ? 'text-accent-fg'
              : 'text-fg-muted';
        return (
          <div key={idx} className={cn('rounded-sm px-1.5', cls)}>
            {line || ' '}
          </div>
        );
      })}
    </pre>
  );
}

export function ToolCallCard({
  tool,
  defaultExpanded = false,
  onInspectSubagent,
}: {
  tool: PairedToolCall;
  defaultExpanded?: boolean;
  onInspectSubagent?: (subagentGroupId: string) => void;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [expanded, setExpanded] = useState(defaultExpanded || tool.status === 'error');
  const [rawView, setRawView] = useState(false);
  const [copied, setCopied] = useState(false);

  const summary = summarizeArgs(tool.toolName, tool.arguments);
  const textResult = extractTextResult(tool.result);
  const isTerminalTool = /exec|bash|command|shell/i.test(tool.toolName);
  const isPatchTool = /patch|diff|edit/i.test(tool.toolName);
  const isFileTool = /read|write|file|grep|find|list_dir/i.test(tool.toolName);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify({ tool: tool.toolName, arguments: tool.arguments, result: tool.result }, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  return (
    <div className={cn(
      'overflow-hidden rounded-2xl bg-surface-panel shadow-surface',
      tool.status === 'error' && 'ring-1 ring-rose-500/40',
    )}>
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {expanded ? <ChevronDown className="size-4 shrink-0 text-fg-subtle" /> : <ChevronRight className="size-4 shrink-0 text-fg-subtle" />}
          {tool.status === 'error' ? (
            <XCircle className="size-4 shrink-0 text-rose-500" aria-hidden />
          ) : (
            <CheckCircle2 className="size-4 shrink-0 text-emerald-500" aria-hidden />
          )}
          {isTerminalTool ? (
            <Terminal className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
          ) : isFileTool ? (
            <FileText className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
          ) : (
            <Wrench className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
          )}
          <span className="shrink-0 font-mono text-xs font-semibold text-fg">{tool.toolName}</span>
          {summary && <span className="min-w-0 truncate font-mono text-xs text-fg-muted">{summary}</span>}
        </button>

        <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] text-fg-subtle">
          {tool.subagentGroupId && onInspectSubagent && (
            <Button
              variant="secondary"
              onClick={() => onInspectSubagent(tool.subagentGroupId!)}
              className="h-6 rounded-md px-2 py-0 font-sans text-[11px] text-accent-fg"
            >
              {t('Inspect subagent', '看子 Agent')}
              <ArrowUpRight className="size-3" aria-hidden />
            </Button>
          )}
          {tool.resultRawBytes !== undefined && (
            <span title={t('Full captured result size', '无损捕获结果大小')}>{formatBytes(tool.resultRawBytes)}</span>
          )}
          <span>{formatDuration(tool.durationMs)}</span>
          <Button
            variant="ghost"
            onClick={() => setRawView((v) => !v)}
            className={cn('h-6 rounded-md px-2 py-0 text-[11px]', rawView && 'bg-surface-active text-fg')}
            title={t('Toggle raw JSON view', '切换原始 JSON 视图')}
          >
            <Code2 className="size-3" aria-hidden />
            JSON
          </Button>
          <Button
            variant="ghost"
            onClick={() => void handleCopy()}
            className="size-6 rounded-md p-0"
            title={t('Copy tool call', '复制工具调用')}
          >
            {copied ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
          </Button>
        </div>
      </div>

      {expanded && (
        <div className="space-y-3 border-t border-edge-subtle bg-surface-grouped/45 p-3.5">
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-fg-subtle">
              {t('Arguments', '调用参数')}
            </div>
            {!rawView && isPatchTool && typeof (tool.arguments as { patch?: unknown } | undefined)?.patch === 'string' ? (
              renderDiffLines(String((tool.arguments as { patch: string }).patch))
            ) : (
              <pre className="max-h-60 overflow-auto rounded-xl bg-surface-panel p-3 font-mono text-xs text-fg">
                {typeof tool.arguments === 'string' ? tool.arguments : JSON.stringify(tool.arguments ?? {}, null, 2)}
              </pre>
            )}
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-fg-subtle">
              <span>{t('Result', '返回结果')}</span>
              <span className="font-mono text-[10px] font-normal">{tool.toolCallId}</span>
            </div>
            {!rawView && textResult !== undefined ? (
              isPatchTool && (textResult.includes('\n+') || textResult.includes('\n-')) ? (
                renderDiffLines(textResult)
              ) : (
                <pre className={cn(
                  'max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-xl p-3 font-mono text-xs leading-5',
                  isTerminalTool
                    ? 'border border-edge-subtle bg-surface-terminal text-fg'
                    : tool.status === 'error'
                      ? 'bg-rose-500/8 text-rose-700 dark:text-rose-300'
                      : 'bg-surface-panel text-fg',
                )}>
                  {textResult}
                </pre>
              )
            ) : (
              <pre className="max-h-96 overflow-auto rounded-xl bg-surface-panel p-3 font-mono text-xs text-fg">
                {tool.result === undefined ? t('(No result recorded)', '（未记录返回结果）') : JSON.stringify(tool.result, null, 2)}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
