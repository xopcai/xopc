export interface ChatVirtualScroll {
  reveal: (messageIndex: number) => boolean;
  revealKey?: (key: string) => boolean;
  end: (smooth: boolean) => void;
  setFollowing?: (following: boolean) => void;
  onViewportScroll?: () => void;
  lockReadingAnchorRow?: (row: HTMLElement | null) => void;
  resetReadingAnchor?: () => void;
  reconcileReadingAnchor?: () => void;
}

const viewports = new WeakMap<HTMLElement, ChatVirtualScroll>();

export function registerChatVirtualScroll(root: HTMLElement, viewport: ChatVirtualScroll): () => void {
  viewports.set(root, viewport);
  return () => { if (viewports.get(root) === viewport) viewports.delete(root); };
}

export function chatVirtualScroll(root: HTMLElement): ChatVirtualScroll | undefined {
  return viewports.get(root);
}

export const CHAT_VIRTUAL_SCROLL_MOUNTED_EVENT = 'chat-virtual-scroll-mounted';
export const CHAT_VIRTUAL_ANCHOR_ADJUSTED_EVENT = 'chat-virtual-anchor-adjusted';

export function pauseChatTailFollowing(root: HTMLElement): void {
  root.dispatchEvent(new Event('chat-scroll-reading'));
}

export function notifyChatVirtualScrollMounted(root: HTMLElement): void {
  root.dispatchEvent(new Event(CHAT_VIRTUAL_SCROLL_MOUNTED_EVENT));
}

export function notifyChatVirtualAnchorAdjusted(root: HTMLElement, delta: number): void {
  root.dispatchEvent(new CustomEvent(CHAT_VIRTUAL_ANCHOR_ADJUSTED_EVENT, { detail: { delta } }));
}

export function resetChatReadingAnchor(root: HTMLElement): void {
  viewports.get(root)?.resetReadingAnchor?.();
}
