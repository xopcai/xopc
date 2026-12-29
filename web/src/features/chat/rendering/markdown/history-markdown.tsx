import { Lexer } from 'marked';
import { Component, createRef, startTransition, type ReactNode } from 'react';

import { LONG_HISTORY_CHARS } from '../../messages/measuring-chat-tail';
import { chatScrollDistanceFromBottom, isNearChatBottom } from '../../scroll/chat-scroll-geometry';

// Only split independent, top-level blocks. Keep document-wide syntax together.
// Return the already-tokenized tail to avoid lexing literal content twice.
export function splitHistory(source: string, tailChars = 900) {
  const compact = source.length < LONG_HISTORY_CHARS;
  if (compact && !/^1\. /m.test(source)) return;
  if (source.length > 128 * 1024 || source.includes('\r')) return;
  let tokens;
  try {
    tokens = new Lexer({ gfm: true }).blockTokens(source);
  } catch {
    return;
  }
  // Fenced source commonly contains comparisons, dollar signs and fragment-like
  // strings. They are literals there, but can affect other blocks in prose.
  for (const token of tokens) {
    if (token.type === 'code') {
      if (/^(?:chart|math)\b/i.test(token.lang ?? '')) return;
      continue;
    }
    if (token.type === 'html' || token.type === 'def'
      || /[<$]|\\[([]|\[\^|\]\[|\]\(#|\buser-content-|\bid\s*=|^ {0,3}\[[^\]]+\]:|(?:```|~~~)[ \t]*math\b/im.test(token.raw)) return;
  }
  if (tokens.map(token => token.raw).join('') !== source) return;
  if (compact) return { parts: [source], tail: tokens };
  // Work backwards so the visible end is bounded even with a long preamble.
  const sections: string[] = [];
  let end = source.length;
  let offset = end;
  let tailWeight = 0;
  let tailIndex = 0;
  for (let i = tokens.length - 1; i > 0; i--) {
    const token = tokens[i];
    offset -= token.raw.length;
    // Code and headings consume more vertical space than flowing prose.
    if (!sections.length && tailChars > 900) {
      tailWeight += token.type === 'code' ? (token.text.split('\n').length + 1) * 60
        : token.type === 'heading' ? 140 : token.raw.length;
    }
    if (sections.length ? end - offset < 1800 : Math.max(end - offset, tailWeight) < tailChars) continue;
    if (tokens[i - 1]?.type !== 'space' || offset < 1000) continue;
    if (!sections.length) tailIndex = i;
    sections.push(source.slice(offset, end));
    end = offset;
  }
  if (!sections.length) return;
  sections.push(source.slice(0, end));
  return { parts: sections.reverse(), tail: tokens.slice(tailIndex) };
}

type DocumentProps = { className: string; sections: ReactNode[] };
const READING_INPUTS = ['wheel', 'touchmove', 'pointerdown', 'keydown', 'chat-scroll-reading'];
type ReadingPosition = { viewport: HTMLElement; last: Element; docOffset: number };

export class HistoryMarkdown extends Component<DocumentProps, { complete: boolean }> {
  state = { complete: false };
  private root = createRef<HTMLDivElement>();
  private frame = 0;
  private cancel?: () => void;
  private readingOffset?: number;

  componentDidMount() {
    const el = this.root.current;
    const viewport = el?.closest<HTMLElement>('[data-chat-scroll-viewport]');
    if (!el || !viewport || el.offsetHeight < viewport.clientHeight) {
      this.setState({ complete: true });
      return;
    }
    // A scroll can expand the overscan before React commits the prepend.
    // Capture the document offset at input time, retaining the user's delta.
    const controller = new AbortController();
    const capture = () => {
      const last = el.lastElementChild;
      if (last) this.readingOffset = last.getBoundingClientRect().top + viewport.scrollTop;
      controller.abort();
    };
    for (const event of READING_INPUTS) {
      viewport.addEventListener(event, capture, { signal: controller.signal, passive: true });
    }
    this.cancel = () => controller.abort();
    this.frame = requestAnimationFrame(() => {
      this.frame = requestAnimationFrame(() => startTransition(() => this.setState({ complete: true })));
    });
  }

  getSnapshotBeforeUpdate(_previous: DocumentProps, state: { complete: boolean }): ReadingPosition | null {
    if (state.complete || !this.state.complete) return null;
    const last = this.root.current?.lastElementChild;
    const viewport = last?.closest<HTMLElement>('[data-chat-scroll-viewport]');
    if (!viewport || !last) return null;
    // A late banner can open a small gap before ResizeObserver pins the tail.
    // Only preserve such a gap if the reader actually moved.
    if (this.readingOffset === undefined ? isNearChatBottom(viewport) : chatScrollDistanceFromBottom(viewport) <= 1) return null;
    const docOffset = this.readingOffset ?? (last.getBoundingClientRect().top + viewport.scrollTop);
    const top = docOffset - viewport.scrollTop;
    return top <= viewport.getBoundingClientRect().top ? { viewport, last, docOffset } : null;
  }

  componentDidUpdate(_previous: DocumentProps, previousState: { complete: boolean }, reading: ReadingPosition | null) {
    if (!previousState.complete && this.state.complete) {
      this.cancel?.();
      this.cancel = undefined;
    }
    if (!reading) return;
    const { viewport, last } = reading;
    let expectedDocOffset = reading.docOffset;
    const controller = new AbortController();
    const cancel = () => {
      observer.disconnect();
      cancelAnimationFrame(this.frame);
      controller.abort();
      this.cancel = undefined;
    };
    // Before Virtuoso updates its own height, scrollHeight already includes
    // the overflowing content. Scrolling then virtualizes away the entire row.
    const scroller = last.closest('[data-virtuoso-scroller]');
    let measured = !scroller;
    let remaining = 8;
    let quiet = 0;
    const correct = () => {
      if (!viewport.contains(last)) return;
      const currentDocOffset = last.getBoundingClientRect().top + viewport.scrollTop;
      const delta = currentDocOffset - expectedDocOffset;
      if (Math.abs(delta) > 0.5) {
        const before = viewport.scrollTop;
        viewport.scrollTop = before + delta;
        const applied = viewport.scrollTop - before;
        expectedDocOffset += applied;
        quiet = 0;
      }
    };
    const observer = new MutationObserver(() => {
      measured = true;
      correct();
    });
    if (scroller) observer.observe(scroller, { attributes: true, attributeFilter: ['style'] });
    else correct();
    // Removing overscan can adjust the list offset again without changing
    // the scroller's height. Release after two quiet frames or new input once
    // the backfilled height has been measured (continuous wheel inertia before
    // measurement must not drop backfill compensation).
    const settle = () => {
      if (measured) {
        quiet++;
        correct();
      }
      if (--remaining === 0 || quiet >= 2 || !viewport.contains(last)) cancel();
      else this.frame = requestAnimationFrame(settle);
    };
    this.frame = requestAnimationFrame(settle);
    const onInput = () => {
      if (measured) cancel();
    };
    for (const event of READING_INPUTS) {
      viewport.addEventListener(event, onInput, { signal: controller.signal, passive: true });
    }
    this.cancel = cancel;
  }

  componentWillUnmount() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.cancel?.();
  }

  render() {
    const { sections, className } = this.props;
    return <div ref={this.root} className={className}>
      {this.state.complete ? sections : sections.slice(-1)}
    </div>;
  }
}
