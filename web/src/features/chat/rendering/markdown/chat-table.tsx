import * as Dialog from '@radix-ui/react-dialog';
import type { Element } from 'hast';
import { Check, Copy, Maximize2, Table2, X } from 'lucide-react';
import {
  Children,
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react';

import { messages } from '@/i18n/messages';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { useLocaleStore } from '@/stores/locale-store';

import {
  analyzeChatTable,
  isCompactTableNumber,
  serializeTableToMarkdown,
  serializeTableToTsv,
  splitIdentifierWithBreakOpportunities,
  textInHastElement,
  type TableColumnKind,
} from './chat-table-utils';

type ChatTableContextValue = {
  inTable: boolean;
  inPreview: boolean;
  cellKinds: WeakMap<Element, TableColumnKind>;
};

const EMPTY_CELL_KINDS = new WeakMap<Element, TableColumnKind>();

const ChatTableContext = createContext<ChatTableContextValue>({
  inTable: false,
  inPreview: false,
  cellKinds: EMPTY_CELL_KINDS,
});

type ScrollEdgeState = {
  overflow: boolean;
  left: boolean;
  right: boolean;
};

const INITIAL_SCROLL_STATE: ScrollEdgeState = {
  overflow: false,
  left: false,
  right: false,
};

function readScrollEdges(el: HTMLElement): ScrollEdgeState {
  const overflow = el.scrollWidth - el.clientWidth > 1;
  if (!overflow) return INITIAL_SCROLL_STATE;
  return {
    overflow: true,
    left: el.scrollLeft > 1,
    right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
  };
}

function sameScrollEdges(a: ScrollEdgeState, b: ScrollEdgeState): boolean {
  return a.overflow === b.overflow && a.left === b.left && a.right === b.right;
}

function formatTableDimensions(template: string, cols: number, rows: number): string {
  return template.replace('{{cols}}', String(cols)).replace('{{rows}}', String(rows));
}

function renderCodeChildrenWithBreakOpportunities(children: ReactNode): ReactNode {
  return Children.map(children, (child, childIdx) => {
    if (typeof child !== 'string') return child;
    const chunks = splitIdentifierWithBreakOpportunities(child);
    if (chunks.length === 1) return child;
    return (
      <Fragment key={childIdx}>
        {chunks.map((chunk, idx) => (chunk === 'wbr' ? <wbr key={idx} /> : chunk))}
      </Fragment>
    );
  });
}

export function ChatTableCode({
  node: _node,
  children,
  ...props
}: ComponentPropsWithoutRef<'code'> & { node?: Element }) {
  const { inTable } = useContext(ChatTableContext);
  if (!inTable) return <code {...props}>{children}</code>;
  return <code {...props}>{renderCodeChildrenWithBreakOpportunities(children)}</code>;
}

export function ChatTableCell({
  tag,
  node,
  ...props
}: (ComponentPropsWithoutRef<'th'> | ComponentPropsWithoutRef<'td'>) & {
  tag: 'th' | 'td';
  node?: Element;
}) {
  const { cellKinds } = useContext(ChatTableContext);
  const alignment = typeof node?.properties.align === 'string' ? node.properties.align : undefined;
  const value = tag === 'td' && node ? textInHastElement(node).trim() : '';
  const compactNumber = tag === 'td' && isCompactTableNumber(value);
  const colKind = node ? cellKinds.get(node) : undefined;

  const cellProps = {
    ...props,
    'data-markdown-align': alignment,
    'data-markdown-compact-number': compactNumber || undefined,
    'data-col-kind': colKind,
  };

  return tag === 'th' ? <th {...cellProps} /> : <td {...cellProps} />;
}

export function ChatTable({
  node,
  children,
  ...props
}: ComponentProps<'table'> & { node?: Element }) {
  const locale = useLocaleStore((s) => s.language);
  const labels = messages(locale).chat.table;

  const scrollRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const [scrollEdges, setScrollEdges] = useState<ScrollEdgeState>(INITIAL_SCROLL_STATE);
  const [copiedMode, setCopiedMode] = useState<'markdown' | 'tsv' | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  const analysis = useMemo(() => analyzeChatTable(node), [node]);

  const tableContext = useMemo<ChatTableContextValue>(
    () => ({
      inTable: true,
      inPreview: false,
      cellKinds: analysis.cellKinds,
    }),
    [analysis.cellKinds],
  );

  const previewTableContext = useMemo<ChatTableContextValue>(
    () => ({
      inTable: true,
      inPreview: true,
      cellKinds: analysis.cellKinds,
    }),
    [analysis.cellKinds],
  );

  const updateScrollEdges = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const next = readScrollEdges(el);
    setScrollEdges((prev) => (sameScrollEdges(prev, next) ? prev : next));
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateScrollEdges();
    const frame = requestAnimationFrame(updateScrollEdges);
    el.addEventListener('scroll', updateScrollEdges, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateScrollEdges);
    observer?.observe(el);
    const tableEl = tableRef.current;
    if (tableEl) observer?.observe(tableEl);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', updateScrollEdges);
      observer?.disconnect();
    };
  }, [updateScrollEdges, analysis.columnCount, analysis.rowCount]);

  const handleCopy = useCallback((mode: 'markdown' | 'tsv') => {
    const tableEl = tableRef.current;
    if (!tableEl) return;
    const text = mode === 'markdown' ? serializeTableToMarkdown(tableEl) : serializeTableToTsv(tableEl);
    if (!text) return;
    void copyTextToClipboard(text).then((ok) => {
      if (!ok || !mountedRef.current) return;
      setCopiedMode(mode);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setCopiedMode(null);
      }, 2000);
    });
  }, []);

  const stickyFirstCol = analysis.stickyFirstColumn && scrollEdges.overflow;
  const dimensionSummary =
    analysis.columnCount > 0 && analysis.rowCount > 0
      ? formatTableDimensions(labels.dimensions, analysis.columnCount, analysis.rowCount)
      : '';

  return (
    <div
      className="markdown-table-block"
      data-scroll-overflow={scrollEdges.overflow || undefined}
      data-scroll-left={scrollEdges.left || undefined}
      data-scroll-right={scrollEdges.right || undefined}
      data-sticky-first-col={stickyFirstCol || undefined}
    >
      <div className="markdown-table-actions">
        <button
          type="button"
          className="markdown-table-action-button"
          data-table-action="copy-markdown"
          title={copiedMode === 'markdown' ? labels.copied : labels.copyMarkdown}
          aria-label={copiedMode === 'markdown' ? labels.copied : labels.copyMarkdown}
          onClick={() => handleCopy('markdown')}
        >
          {copiedMode === 'markdown' ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
        </button>
        <button
          type="button"
          className="markdown-table-action-button"
          data-table-action="preview"
          title={labels.preview}
          aria-label={labels.preview}
          onClick={() => setPreviewOpen(true)}
        >
          <Maximize2 className="size-3.5" aria-hidden />
        </button>
      </div>

      <div ref={scrollRef} className="markdown-table-scroll" tabIndex={0}>
        <ChatTableContext.Provider value={tableContext}>
          <table
            ref={tableRef}
            {...props}
            data-table-cols={analysis.columnCount || undefined}
          >
            {children}
          </table>
        </ChatTableContext.Provider>
      </div>

      <span className="markdown-table-fade markdown-table-fade-left" aria-hidden="true" />
      <span className="markdown-table-fade markdown-table-fade-right" aria-hidden="true" />

      {previewOpen ? (
        <Dialog.Root open onOpenChange={(open) => { if (!open) setPreviewOpen(false); }}>
          <Dialog.Portal>
            <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[90] bg-scrim/85" />
            <Dialog.Content
              className="xopc-dialog-content fixed left-1/2 top-1/2 z-[91] flex h-[min(88dvh,56rem)] w-[min(96vw,92rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay outline-none"
              aria-describedby={undefined}
            >
              <div className="flex shrink-0 items-center gap-3 border-b border-edge px-4 py-2.5">
                <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
                  <Dialog.Title className="truncate text-sm font-semibold text-fg">
                    {labels.previewTitle}
                  </Dialog.Title>
                  {dimensionSummary ? (
                    <span className="shrink-0 text-xs tabular-nums text-fg-subtle">
                      {dimensionSummary}
                    </span>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    className="inline-flex h-7 items-center gap-1.5 rounded-md border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    data-table-preview-action="copy-markdown"
                    onClick={() => handleCopy('markdown')}
                  >
                    {copiedMode === 'markdown' ? (
                      <Check className="size-3.5 text-success-fg" aria-hidden />
                    ) : (
                      <Copy className="size-3.5" aria-hidden />
                    )}
                    <span>{copiedMode === 'markdown' ? labels.copied : labels.copyMarkdown}</span>
                  </button>
                  <button
                    type="button"
                    className="inline-flex h-7 items-center gap-1.5 rounded-md border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    data-table-preview-action="copy-tsv"
                    onClick={() => handleCopy('tsv')}
                  >
                    {copiedMode === 'tsv' ? (
                      <Check className="size-3.5 text-success-fg" aria-hidden />
                    ) : (
                      <Table2 className="size-3.5" aria-hidden />
                    )}
                    <span>{copiedMode === 'tsv' ? labels.copied : labels.copyTsv}</span>
                  </button>
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      className="mermaid-preview-toolbar-button ml-1"
                      title={labels.previewClose}
                      aria-label={labels.previewClose}
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  </Dialog.Close>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-auto bg-surface-base">
                <div className="markdown-body xopc-chat-markdown markdown-table-preview-body p-5">
                  <div
                    className="markdown-table-preview-surface"
                    data-sticky-first-col={analysis.stickyFirstColumn || undefined}
                  >
                    <ChatTableContext.Provider value={previewTableContext}>
                      <table {...props} data-table-cols={analysis.columnCount || undefined}>
                        {children}
                      </table>
                    </ChatTableContext.Provider>
                  </div>
                </div>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
    </div>
  );
}
