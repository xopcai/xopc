import { Check, ChevronDown, ChevronUp, Copy, FileText } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';

import { messages } from '@/i18n/messages';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { useLocaleStore } from '@/stores/locale-store';

const STATIC_HEAD_LINES = 60;
const STATIC_TAIL_LINES = 30;
const STATIC_HEAD_CHARS = 8_192;
const STATIC_TAIL_CHARS = 4_096;
const STREAMING_TAIL_LINES = 100;
const STREAMING_TAIL_CHARS = 16_384;

function formatLogSize(chars: number): string {
  if (chars >= 1024 * 1024) return `${(chars / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(chars / 1024))} KB`;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function sliceHead(text: string, maxLines: number, maxChars: number): { value: string; nextStart: number; lines: number } {
  let limit = Math.min(text.length, maxChars);
  if (limit > 0 && limit < text.length && isHighSurrogate(text.charCodeAt(limit - 1))) {
    limit--;
  }
  let lines = 0;
  let lastNewline = -1;
  for (let i = 0; i < limit; i++) {
    if (text.charCodeAt(i) === 10) {
      lines++;
      lastNewline = i;
      if (lines >= maxLines) return { value: text.slice(0, i), nextStart: i + 1, lines };
    }
  }
  if (lastNewline > 0 && limit < text.length) {
    return { value: text.slice(0, lastNewline), nextStart: lastNewline + 1, lines };
  }
  return { value: text.slice(0, limit), nextStart: limit, lines: Math.max(1, lines) };
}

function sliceTail(text: string, maxLines: number, maxChars: number, minStart: number): { value: string; startIndex: number; lines: number } {
  let floor = Math.max(minStart, text.length - maxChars);
  if (floor > minStart && floor < text.length && isLowSurrogate(text.charCodeAt(floor))) {
    floor++;
  }
  let lines = 0;
  let firstNewlineAfterFloor = -1;
  for (let i = text.length - 1; i >= floor; i--) {
    if (text.charCodeAt(i) === 10) {
      if (i < text.length - 1) lines++;
      firstNewlineAfterFloor = i;
      if (lines >= maxLines) {
        return { value: text.slice(i + 1), startIndex: i + 1, lines };
      }
    }
  }
  if (floor > minStart && firstNewlineAfterFloor >= floor && firstNewlineAfterFloor < text.length - 1) {
    return { value: text.slice(firstNewlineAfterFloor + 1), startIndex: firstNewlineAfterFloor + 1, lines: Math.max(1, lines) };
  }
  return { value: text.slice(floor), startIndex: floor, lines: Math.max(1, lines) };
}

type LogPreview =
  | { kind: 'full'; text: string }
  | { kind: 'tail'; tail: string; omittedLines: number; omittedChars: number }
  | { kind: 'head-tail'; head: string; tail: string; omittedLines: number; omittedChars: number };

function buildPreview(text: string, lineCount: number, streaming: boolean, expanded: boolean): LogPreview {
  if (expanded) return { kind: 'full', text };
  if (streaming) {
    if (text.length <= STREAMING_TAIL_CHARS && lineCount <= STREAMING_TAIL_LINES) {
      return { kind: 'full', text };
    }
    const tail = sliceTail(text, STREAMING_TAIL_LINES, STREAMING_TAIL_CHARS, 0);
    return {
      kind: 'tail',
      tail: tail.value,
      omittedLines: Math.max(0, lineCount - tail.lines),
      omittedChars: tail.startIndex,
    };
  }
  if (text.length <= STATIC_HEAD_CHARS + STATIC_TAIL_CHARS && lineCount <= STATIC_HEAD_LINES + STATIC_TAIL_LINES) {
    return { kind: 'full', text };
  }
  const head = sliceHead(text, STATIC_HEAD_LINES, STATIC_HEAD_CHARS);
  const tail = sliceTail(text, STATIC_TAIL_LINES, STATIC_TAIL_CHARS, head.nextStart);
  if (tail.startIndex <= head.nextStart) return { kind: 'full', text };
  return {
    kind: 'head-tail',
    head: head.value,
    tail: tail.value,
    omittedLines: Math.max(0, lineCount - head.lines - tail.lines),
    omittedChars: Math.max(0, tail.startIndex - head.nextStart),
  };
}

export const ChatLogBlock = memo(function ChatLogBlock({
  text,
  lineCount,
  streaming,
  copy,
  allowMarkdownFallback,
  onRenderAsMarkdown,
}: {
  text: string;
  lineCount: number;
  streaming: boolean;
  copy: boolean;
  allowMarkdownFallback: boolean;
  onRenderAsMarkdown?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(false);
  const currentText = useRef(text);
  const [trackedPrefix, setTrackedPrefix] = useState(() => text.slice(0, 64));
  // Reset expand state when recycled for a different message, while preserving it across streaming appends.
  if (trackedPrefix && !text.startsWith(trackedPrefix)) {
    setTrackedPrefix(text.slice(0, 64));
    if (expanded) setExpanded(false);
  }
  const locale = useLocaleStore(s => s.language);
  const m = messages(locale).chat;
  const labels = m.logBlock;

  useEffect(() => {
    currentText.current = text;
  }, [text]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  const preview = useMemo(
    () => buildPreview(text, lineCount, streaming, expanded),
    [text, lineCount, streaming, expanded],
  );
  const sizeLabel = formatLogSize(text.length);
  const isTruncated = preview.kind !== 'full';

  const summary = preview.kind === 'full'
    ? ''
    : preview.omittedLines > 0
      ? labels.omittedLines.replace('{count}', String(preview.omittedLines))
      : labels.omittedSize.replace('{size}', formatLogSize(preview.omittedChars));

  return (
    <div className="markdown-code-block markdown-log-block" data-chat-log-block="true" data-log-expanded={expanded ? 'true' : 'false'}>
      <div className="markdown-code-block-header">
        <span className="markdown-code-block-lang markdown-log-block-meta">
          <span>{labels.label}</span>
          <span className="markdown-log-block-stats">
            {labels.stats.replace('{lines}', String(lineCount)).replace('{size}', sizeLabel)}
          </span>
          {streaming && <span className="markdown-log-block-streaming">{labels.streaming}</span>}
        </span>
        <div className="markdown-log-block-actions">
          {(isTruncated || expanded) && (
            <button
              type="button"
              className="markdown-log-action-btn"
              onClick={() => setExpanded(prev => !prev)}
            >
              {expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
              <span>{expanded ? labels.collapse : labels.expandAll}</span>
            </button>
          )}
          {!streaming && allowMarkdownFallback && onRenderAsMarkdown && (
            <button
              type="button"
              className="markdown-log-action-btn"
              onClick={onRenderAsMarkdown}
            >
              <FileText aria-hidden="true" />
              <span>{labels.renderAsMarkdown}</span>
            </button>
          )}
          {copy && (
            <button
              type="button"
              className="markdown-code-copy-btn markdown-log-copy-btn"
              title={copied ? m.messageCopied : m.codeBlockCopy}
              aria-label={copied ? m.messageCopied : m.codeBlockCopy}
              onClick={() => {
                void copyTextToClipboard(text).then(ok => {
                  if (!ok || !mounted.current || currentText.current !== text) return;
                  setCopied(true);
                  if (copyTimer.current) clearTimeout(copyTimer.current);
                  copyTimer.current = setTimeout(() => setCopied(false), 2000);
                });
              }}
            >
              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            </button>
          )}
        </div>
      </div>

      {preview.kind === 'tail' && (
        <div className="markdown-log-fold-bar" role="status">
          <span>{summary}</span>
          <button type="button" className="markdown-log-fold-btn" onClick={() => setExpanded(true)}>
            {labels.expandAll}
          </button>
        </div>
      )}

      {preview.kind === 'head-tail' ? (
        <>
          <pre className="markdown-log-pre"><code>{preview.head}</code></pre>
          <div className="markdown-log-fold-bar">
            <span>{summary}</span>
            <button type="button" className="markdown-log-fold-btn" onClick={() => setExpanded(true)}>
              {labels.expandAll}
            </button>
          </div>
          <pre className="markdown-log-pre"><code>{preview.tail}</code></pre>
        </>
      ) : (
        <pre className="markdown-log-pre"><code>{preview.kind === 'tail' ? preview.tail : preview.text}</code></pre>
      )}
    </div>
  );
});
