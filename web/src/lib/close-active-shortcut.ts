import { matchPath } from 'react-router-dom';

export const APP_CLOSE_ACTIVE_EVENT = 'app-close-active';

export type CloseActiveRequestDetail = {
  embeddedBrowserFocused?: boolean;
};

export type ActiveWorkspaceRegion = 'main' | 'right-workspace' | 'terminal';

export type ChatSessionCloseState = {
  localDraft?: boolean;
  historyStatus?: string;
  messages: readonly unknown[];
  sending?: boolean;
  streaming?: boolean;
  streamingMsg?: unknown | null;
};

export type ChatCloseRouteKind = 'new-chat' | 'active-chat' | 'other';

const RIGHT_WORKSPACE_SELECTOR = '[data-right-workspace], #app-workspace-panel, #app-side-chat-panel, [data-personal-preview-details]';
const TERMINAL_DOCK_SELECTOR = '[data-chat-terminal-dock]';
const MAIN_REGION_SELECTOR = '#app-main-content, #app-sidebar';

let lastActiveRegion: ActiveWorkspaceRegion = 'main';

export function getLastActiveRegion(): ActiveWorkspaceRegion {
  return lastActiveRegion;
}

export function setLastActiveRegion(region: ActiveWorkspaceRegion): void {
  lastActiveRegion = region;
}

export function resetActiveRegionTrackerForTests(): void {
  lastActiveRegion = 'main';
}

export function resolveActiveRegionFromTarget(target: EventTarget | null): ActiveWorkspaceRegion | null {
  if (!(target instanceof Element)) return null;
  if (target.closest(RIGHT_WORKSPACE_SELECTOR)) return 'right-workspace';
  if (target.closest(TERMINAL_DOCK_SELECTOR)) return 'terminal';
  if (target.closest(MAIN_REGION_SELECTOR)) return 'main';
  return null;
}

export function installActiveRegionTracker(): () => void {
  const update = (event: Event) => {
    const region = resolveActiveRegionFromTarget(event.target);
    if (region) lastActiveRegion = region;
  };
  window.addEventListener('pointerdown', update, true);
  window.addEventListener('focusin', update, true);
  return () => {
    window.removeEventListener('pointerdown', update, true);
    window.removeEventListener('focusin', update, true);
  };
}

export function isElementInRightWorkspace(element: Element | null): boolean {
  return Boolean(element?.closest(RIGHT_WORKSPACE_SELECTOR));
}

export function isElementInTerminalDock(element: Element | null): boolean {
  return Boolean(element?.closest(TERMINAL_DOCK_SELECTOR));
}

function isBodyOrDocumentFocus(active: Element | null): boolean {
  return !active || active === document.body || active === document.documentElement;
}

export function isRightWorkspaceInteractionActive(options: {
  panelEl: HTMLElement | null;
  overlayEl?: HTMLElement | null;
  embeddedBrowserFocused?: boolean;
  coveringViewport?: boolean;
}): boolean {
  if (options.embeddedBrowserFocused || options.coveringViewport) return true;
  const active = document.activeElement;
  if (active && (options.panelEl?.contains(active) || options.overlayEl?.contains(active) || isElementInRightWorkspace(active))) {
    return true;
  }
  return isBodyOrDocumentFocus(active) && lastActiveRegion === 'right-workspace';
}

export function isTerminalDockInteractionActive(sectionEl: HTMLElement | null): boolean {
  const active = document.activeElement;
  if (active && (sectionEl?.contains(active) || isElementInTerminalDock(active))) {
    return true;
  }
  return isBodyOrDocumentFocus(active) && lastActiveRegion === 'terminal';
}

export function hasBlockingAlertDialog(): boolean {
  const dialogs = document.querySelectorAll<HTMLElement>('[role="alertdialog"]');
  for (const dialog of dialogs) {
    if (dialog.hidden || dialog.getAttribute('aria-hidden') === 'true') continue;
    if (dialog.closest('[hidden], [aria-hidden="true"]')) continue;
    return true;
  }
  return false;
}

export function classifyChatRouteForClose(
  pathname: string,
  sessions: Record<string, ChatSessionCloseState | undefined>,
): ChatCloseRouteKind {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (normalized === '/chat' || normalized === '/chat/new') return 'new-chat';
  if (matchPath('/chat/task/:taskId', normalized)) return 'active-chat';

  const chatMatch = matchPath('/chat/:conversationId', normalized);
  if (!chatMatch?.params.conversationId) return 'other';

  let conversationId: string;
  try {
    conversationId = decodeURIComponent(chatMatch.params.conversationId);
  } catch {
    conversationId = chatMatch.params.conversationId;
  }
  if (conversationId === 'new') return 'new-chat';

  const slice = sessions[conversationId];
  if (!slice) return 'active-chat';

  const hasActivity =
    slice.messages.length > 0
    || Boolean(slice.sending)
    || Boolean(slice.streaming)
    || Boolean(slice.streamingMsg);
  if (!hasActivity && (slice.localDraft === true || slice.historyStatus === 'ready')) {
    return 'new-chat';
  }
  return 'active-chat';
}

export function focusPrimaryChatComposer(): boolean {
  const composer = document.querySelector<HTMLElement>(
    '[data-primary-chat-composer] [role="textbox"][contenteditable="true"]',
  );
  if (!composer) return false;
  composer.focus({ preventScroll: true });
  lastActiveRegion = 'main';
  return true;
}

export function dispatchCloseActiveShortcut(detail: CloseActiveRequestDetail = {}): boolean {
  const event = new CustomEvent<CloseActiveRequestDetail>(APP_CLOSE_ACTIVE_EVENT, {
    detail,
    cancelable: true,
  });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}
