import { Copy, MessageSquarePlus, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';

import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { messages as getMessages } from '@/i18n/messages';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { useLocaleStore } from '@/stores/locale-store';
import { useSideChatStore } from '@/stores/side-chat-store';
import { addSelectionToMainChat } from './side-chat-selection-actions';

const MAX_SELECTION_CHARS = 32_000;
const VIEWPORT_GUTTER = 10;
const actionClass = 'inline-flex min-w-0 items-center gap-1 px-2 transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent';

type SelectionPopup = {
  text: string;
  centerX: number;
  top: number;
  fromSide: boolean;
};

/** Selection actions for the main conversation and its temporary side chats. */
export function SideChatSelectionLauncher({ conversationId }: { conversationId: string | null }) {
  const { pathname } = useLocation();
  const language = useLocaleStore((state) => state.language);
  const { clipboard, sideChat: m } = getMessages(language);
  const requestCreate = useSideChatStore((state) => state.requestCreate);
  const pendingCreate = useSideChatStore((state) => state.pendingCreate);
  const [popup, setPopup] = useState<SelectionPopup | null>(null);
  const inspectSelection = useCallback(() => {
    if (!conversationId || conversationId === 'new' || pendingCreate) {
      setPopup(null);
      return;
    }
    const selection = window.getSelection();
    const text = selection?.toString() ?? '';
    const trimmedText = text.trim();
    if (!selection || selection.rangeCount === 0 || !trimmedText || trimmedText.length > MAX_SELECTION_CHARS) {
      setPopup(null);
      return;
    }

    const range = selection.getRangeAt(0);
    const anchorElement = nodeElement(selection.anchorNode);
    const focusElement = nodeElement(selection.focusNode);
    const main = document.getElementById('app-main-content');
    const side = document.getElementById('app-side-chat-panel');
    const fromSide = Boolean(side?.contains(anchorElement) && side?.contains(focusElement));
    if (
      !anchorElement
      || !focusElement
      || (!fromSide && (!main?.contains(anchorElement) || !main.contains(focusElement)))
      || !anchorElement.closest('[data-chat-message-index]')
      || !focusElement.closest('[data-chat-message-index]')
    ) {
      setPopup(null);
      return;
    }

    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setPopup(null);
      return;
    }
    const centerX = rect.left + rect.width / 2;
    const preferredTop = rect.bottom + 8;
    const top = preferredTop + 38 < window.innerHeight ? preferredTop : Math.max(VIEWPORT_GUTTER, rect.top - 42);
    setPopup({ text, centerX, top, fromSide });
  }, [pathname, pendingCreate, conversationId]);

  useEffect(() => {
    setPopup(null);
    if (!conversationId) return;
    const inspectAfterPointerUp = (event: PointerEvent) => {
      // Touch retains the platform's native selection handles and long-press menu.
      if (event.pointerType === 'touch') return;
      window.requestAnimationFrame(inspectSelection);
    };
    const inspectAfterKeyUp = () => window.requestAnimationFrame(inspectSelection);
    const dismiss = () => setPopup(null);
    document.addEventListener('pointerup', inspectAfterPointerUp);
    document.addEventListener('keyup', inspectAfterKeyUp);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('pointerup', inspectAfterPointerUp);
      document.removeEventListener('keyup', inspectAfterKeyUp);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [conversationId, inspectSelection, pathname]);

  if (!popup || !conversationId || conversationId === 'new') return null;

  const dismissSelection = () => {
    window.getSelection()?.removeAllRanges();
    setPopup(null);
  };

  // The transform percentages use the menu's own rendered width.
  const minShift = VIEWPORT_GUTTER - popup.centerX;
  const rightInset = popup.centerX + VIEWPORT_GUTTER;

  return (
    <div
      role="group"
      aria-label={m.selectedTextActionsAria}
      className="fixed z-[70] flex h-9 w-max divide-x divide-edge overflow-hidden rounded-lg border border-edge bg-surface-overlay text-xs font-medium text-fg shadow-popover"
      style={{
        left: popup.centerX,
        top: popup.top,
        maxWidth: `calc(100vw - ${2 * VIEWPORT_GUTTER}px)`,
        transform: `translateX(clamp(${minShift}px, -50%, calc(100vw - ${rightInset}px - 100%)))`,
      }}
      onPointerDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        className={actionClass}
        onClick={() => {
          addSelectionToMainChat(popup.text.trim());
          dismissSelection();
        }}
      >
        <Plus className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{m.addToChat}</span>
      </button>
      <button
        type="button"
        className={actionClass}
        onClick={async () => {
          const copy = copyTextToClipboard(popup.text);
          dismissSelection();
          const copied = await copy;
          showComposerNotification(copied ? 'success' : 'warning', copied ? clipboard.copied : m.copyFailed);
        }}
      >
        <Copy className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{clipboard.copy}</span>
      </button>
      {!popup.fromSide ? <button
        type="button"
        className={actionClass}
        onClick={() => {
          requestCreate(conversationId, [{
            id: crypto.randomUUID(),
            type: 'text',
            text: popup.text.trim(),
            label: m.selectedText,
          }]);
          dismissSelection();
        }}
      >
        <MessageSquarePlus className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{m.askInSideChat}</span>
      </button> : null}
    </div>
  );
}

function nodeElement(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
}
