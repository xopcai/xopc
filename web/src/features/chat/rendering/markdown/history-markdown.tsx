import { Lexer } from 'marked';
import { Component, createRef, startTransition, type ReactNode } from 'react';

import { LONG_HISTORY_CHARS } from '../../messages/measuring-chat-tail';

// Only split independent, top-level blocks. The normal renderer still parses,
// sanitizes and renders every section. Keep document-wide syntax together.
export function historySections(source: string): string[] | undefined {
  if (source.length < LONG_HISTORY_CHARS || source.length > 128 * 1024
    || /[\r<$]|\\[([]|\[\^|\]\[|^ {0,3}\[[^\]]+\]:/m.test(source)) return;
  let tokens;
  try {
    tokens = new Lexer({ gfm: true }).blockTokens(source);
  } catch {
    return;
  }
  if (tokens.some(token => token.type === 'html' || token.type === 'def' || (token.type === 'code' && token.lang === 'chart'))
    || tokens.map(token => token.raw).join('') !== source) return;
  // Work backwards so the visible end is bounded even with a long preamble.
  const sections: string[] = [];
  let end = source.length;
  let offset = end;
  for (let i = tokens.length - 1; i > 0; i--) {
    const token = tokens[i];
    offset -= token.raw.length;
    if (end - offset < (sections.length ? 1800 : 900)) continue;
    if (tokens[i - 1]?.type !== 'space' || offset < 1000) continue;
    sections.push(source.slice(offset, end));
    end = offset;
  }
  if (!sections.length) return;
  sections.push(source.slice(0, end));
  return sections.reverse();
}

type DocumentProps = { className: string; sections: ReactNode[] };
const READING_INPUTS = ['wheel', 'touchmove', 'pointerdown', 'keydown', 'chat-scroll-reading'];
type ReadingPosition = { viewport: HTMLElement; last: Element; top: number };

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
    if (!viewport || !last || viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 1) return null;
    const top = this.readingOffset === undefined
      ? last.getBoundingClientRect().top
      : this.readingOffset - viewport.scrollTop;
    return top <= viewport.getBoundingClientRect().top ? { viewport, last, top } : null;
  }

  componentDidUpdate(_previous: DocumentProps, previousState: { complete: boolean }, reading: ReadingPosition | null) {
    if (!previousState.complete && this.state.complete) {
      this.cancel?.();
      this.cancel = undefined;
    }
    if (!reading) return;
    const { viewport, last, top } = reading;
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
      const delta = last.getBoundingClientRect().top - top;
      if (Math.abs(delta) > 0.5) {
        viewport.scrollTop += delta;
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
    // the scroller's height. Release after two quiet frames or new input.
    const settle = () => {
      if (measured) {
        quiet++;
        correct();
      }
      if (--remaining === 0 || quiet >= 2 || !viewport.contains(last)) cancel();
      else this.frame = requestAnimationFrame(settle);
    };
    this.frame = requestAnimationFrame(settle);
    for (const event of READING_INPUTS) {
      viewport.addEventListener(event, cancel, { signal: controller.signal, passive: true });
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
