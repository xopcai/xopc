const ZWSP = '\u200b';
const PILL_SELECTOR =
  '[data-skill], [data-external-skill], [data-context-ref-id], [data-slash-command]';

export interface AdjustComposerHeightOptions {
  scrollCaretIntoView?: boolean;
}

function isNodeVisuallyEmpty(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.textContent ?? '').replaceAll(ZWSP, '').length === 0;
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as HTMLElement;
    if (
      el.dataset.skill ||
      el.dataset.externalSkill ||
      el.dataset.contextRefId ||
      el.dataset.slashCommand
    ) {
      return false;
    }
    if (el.tagName === 'BR') return el.hasAttribute('data-composer-sentinel');
    return Array.from(el.childNodes).every(isNodeVisuallyEmpty);
  }
  return true;
}

function hasNoSignificantFollowingSiblings(node: Node, root: HTMLElement): boolean {
  let current: Node | null = node;
  while (current && current !== root) {
    let sibling = current.nextSibling;
    while (sibling) {
      if (!isNodeVisuallyEmpty(sibling)) return false;
      sibling = sibling.nextSibling;
    }
    current = current.parentNode;
  }
  return true;
}

/**
 * Returns true when the current selection end sits at the visual end of `root`,
 * allowing a single trailing sentinel `<br>` on the caret's own final line.
 */
export function isComposerCaretAtEnd(root: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return true;

  const range = selection.getRangeAt(0);
  if (!root.contains(range.endContainer)) return true;

  const suffix = document.createRange();
  suffix.setStart(range.endContainer, range.endOffset);
  suffix.setEnd(root, root.childNodes.length);
  const fragment = suffix.cloneContents();

  if (fragment.querySelector(PILL_SELECTOR)) return false;
  if ((fragment.textContent ?? '').replaceAll(ZWSP, '').length > 0) return false;

  const breaks = fragment.querySelectorAll('br:not([data-composer-sentinel])');
  if (breaks.length === 0) return true;
  if (breaks.length === 1 && range.endContainer.nodeType === Node.ELEMENT_NODE) {
    const container = range.endContainer as Element;
    const atOffset = container.childNodes[range.endOffset];
    if (atOffset?.nodeName === 'BR') {
      let next = atOffset.nextSibling;
      while (next) {
        if (!isNodeVisuallyEmpty(next)) return false;
        next = next.nextSibling;
      }
      return hasNoSignificantFollowingSiblings(container, root);
    }
  }
  return false;
}

function isNonEmptyRect(rect: DOMRect | null | undefined): rect is DOMRect {
  return Boolean(
    rect && (rect.height > 0 || rect.width > 0 || rect.top !== 0 || rect.bottom !== 0),
  );
}

function getCaretRect(root: HTMLElement, range: Range): DOMRect | null {
  const caretRange = range.cloneRange();
  caretRange.collapse(false);

  if (typeof caretRange.getBoundingClientRect === 'function') {
    const direct = caretRange.getBoundingClientRect();
    if (isNonEmptyRect(direct)) return direct;
  }

  if (typeof caretRange.getClientRects === 'function') {
    const rects = caretRange.getClientRects();
    if (rects.length > 0 && isNonEmptyRect(rects[0])) return rects[0];
  }

  const container = range.endContainer;
  const offset = range.endOffset;
  if (container.nodeType === Node.ELEMENT_NODE) {
    const atOffset = container.childNodes[offset];
    if (atOffset instanceof Element) {
      const rect = atOffset.getBoundingClientRect();
      if (isNonEmptyRect(rect)) return rect;
    }
    const before = offset > 0 ? container.childNodes[offset - 1] : null;
    if (before instanceof Element) {
      const rect = before.getBoundingClientRect();
      if (isNonEmptyRect(rect)) return rect;
    }
    if (container !== root && container instanceof Element) {
      const rect = container.getBoundingClientRect();
      if (isNonEmptyRect(rect)) return rect;
    }
  } else if (container.nodeType === Node.TEXT_NODE) {
    const textLength = container.textContent?.length ?? 0;
    const start = offset > 0 ? offset - 1 : 0;
    const end = offset > 0 ? offset : Math.min(1, textLength);
    if (end > start) {
      const probe = document.createRange();
      probe.setStart(container, start);
      probe.setEnd(container, end);
      if (typeof probe.getBoundingClientRect === 'function') {
        const rect = probe.getBoundingClientRect();
        if (isNonEmptyRect(rect)) return rect;
      }
    }
  }

  return null;
}

/**
 * Scrolls `root` so the active caret is visible — jumping cleanly to the bottom
 * when the caret sits at the end (the common paste/append case) or revealing the
 * caret line with vertical padding when inserting in the middle of a draft.
 */
export function scrollComposerCaretIntoView(
  root: HTMLElement,
  knownScrollHeight?: number,
): void {
  const scrollHeight = knownScrollHeight ?? root.scrollHeight;
  if (isComposerCaretAtEnd(root)) {
    root.scrollTop = scrollHeight;
    return;
  }

  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.endContainer)) return;

  const caretRect = getCaretRect(root, range);
  if (!caretRect) return;

  const rootRect = root.getBoundingClientRect();
  const style = window.getComputedStyle(root);
  const paddingTop = Number.parseFloat(style.paddingTop) || 0;
  const paddingBottom = Number.parseFloat(style.paddingBottom) || 0;
  const visibleBottom = rootRect.bottom - paddingBottom;
  const visibleTop = rootRect.top + paddingTop;

  if (caretRect.bottom > visibleBottom) {
    root.scrollTop += Math.ceil(caretRect.bottom - visibleBottom);
  } else if (caretRect.top < visibleTop) {
    root.scrollTop -= Math.ceil(visibleTop - caretRect.top);
  }
}

/**
 * Inserts plain text at the current selection via `execCommand('insertText')`
 * and ensures the editor scrolls to reveal the caret both immediately and after
 * any scheduled height resize.
 */
export function insertComposerText(
  root: HTMLElement | null,
  text: string,
  adjustHeight?: (options?: AdjustComposerHeightOptions) => void,
): void {
  if (
    root &&
    root.childNodes.length === 1 &&
    root.firstChild?.nodeType === Node.ELEMENT_NODE &&
    (root.firstChild as HTMLElement).tagName === 'BR' &&
    (root.firstChild as HTMLElement).hasAttribute('data-composer-sentinel')
  ) {
    root.replaceChildren();
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.setStart(root, 0);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }
  document.execCommand('insertText', false, text);
  if (root) {
    scrollComposerCaretIntoView(root);
  }
  adjustHeight?.({ scrollCaretIntoView: true });
}
