// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import {
  classifyChatRouteForClose,
  dispatchCloseActiveShortcut,
  getLastActiveRegion,
  hasBlockingAlertDialog,
  installActiveRegionTracker,
  isRightWorkspaceInteractionActive,
  isTerminalDockInteractionActive,
  resetActiveRegionTrackerForTests,
  APP_CLOSE_ACTIVE_EVENT,
} from '@/lib/close-active-shortcut';

afterEach(() => {
  document.body.innerHTML = '';
  resetActiveRegionTrackerForTests();
});

describe('classifyChatRouteForClose', () => {
  it('classifies /chat and /chat/new as new-chat', () => {
    expect(classifyChatRouteForClose('/chat', {})).toBe('new-chat');
    expect(classifyChatRouteForClose('/chat/new', {})).toBe('new-chat');
    expect(classifyChatRouteForClose('/chat/new/', {})).toBe('new-chat');
  });

  it('classifies an empty local draft conversation as new-chat', () => {
    expect(
      classifyChatRouteForClose('/chat/draft-1', {
        'draft-1': { localDraft: true, messages: [], sending: false, streaming: false },
      }),
    ).toBe('new-chat');
  });

  it('classifies an empty ready conversation as new-chat', () => {
    expect(
      classifyChatRouteForClose('/chat/empty-1', {
        'empty-1': { localDraft: false, historyStatus: 'ready', messages: [] },
      }),
    ).toBe('new-chat');
  });

  it('classifies a conversation with messages or active streaming as active-chat', () => {
    expect(
      classifyChatRouteForClose('/chat/conv-1', {
        'conv-1': { localDraft: false, historyStatus: 'ready', messages: [{ role: 'user' }] },
      }),
    ).toBe('active-chat');
    expect(
      classifyChatRouteForClose('/chat/draft-sending', {
        'draft-sending': { localDraft: true, messages: [], sending: true },
      }),
    ).toBe('active-chat');
    expect(
      classifyChatRouteForClose('/chat/draft-streaming', {
        'draft-streaming': { localDraft: true, messages: [], streaming: true },
      }),
    ).toBe('active-chat');
  });

  it('classifies task chat and still-loading existing conversation as active-chat', () => {
    expect(classifyChatRouteForClose('/chat/task/task-1', {})).toBe('active-chat');
    expect(
      classifyChatRouteForClose('/chat/loading-1', {
        'loading-1': { localDraft: false, historyStatus: 'loading', messages: [] },
      }),
    ).toBe('active-chat');
  });

  it('classifies non-chat routes as other', () => {
    expect(classifyChatRouteForClose('/assistant', {})).toBe('other');
    expect(classifyChatRouteForClose('/work', {})).toBe('other');
    expect(classifyChatRouteForClose('/notes', {})).toBe('other');
  });
});

describe('active region tracking and interaction detection', () => {
  it('tracks pointer clicks on non-focusable content in right workspace, terminal, and main chat', () => {
    const cleanup = installActiveRegionTracker();
    try {
      document.body.innerHTML = `
        <main id="app-main-content">
          <div id="chat-prose">Hello</div>
          <section data-chat-terminal-dock=""><div id="term-area"></div></section>
        </main>
        <aside id="app-workspace-panel" data-right-workspace="">
          <div id="right-prose">Preview text</div>
        </aside>
      `;

      const rightPanel = document.getElementById('app-workspace-panel')!;
      const terminalSection = document.querySelector<HTMLElement>('[data-chat-terminal-dock]')!;

      document.getElementById('right-prose')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      expect(getLastActiveRegion()).toBe('right-workspace');
      expect(isRightWorkspaceInteractionActive({ panelEl: rightPanel })).toBe(true);
      expect(isTerminalDockInteractionActive(terminalSection)).toBe(false);

      document.getElementById('term-area')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      expect(getLastActiveRegion()).toBe('terminal');
      expect(isTerminalDockInteractionActive(terminalSection)).toBe(true);
      expect(isRightWorkspaceInteractionActive({ panelEl: rightPanel })).toBe(false);

      document.getElementById('chat-prose')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      expect(getLastActiveRegion()).toBe('main');
      expect(isRightWorkspaceInteractionActive({ panelEl: rightPanel })).toBe(false);
      expect(isTerminalDockInteractionActive(terminalSection)).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('treats embeddedBrowserFocused and coveringViewport as right-workspace active', () => {
    expect(isRightWorkspaceInteractionActive({ panelEl: null, embeddedBrowserFocused: true })).toBe(true);
    expect(isRightWorkspaceInteractionActive({ panelEl: null, coveringViewport: true })).toBe(true);
  });

  it('detects visible alertdialog elements', () => {
    expect(hasBlockingAlertDialog()).toBe(false);
    document.body.innerHTML = '<div role="alertdialog">Confirm?</div>';
    expect(hasBlockingAlertDialog()).toBe(true);
  });

  it('reports whether a listener claimed APP_CLOSE_ACTIVE_EVENT', () => {
    expect(dispatchCloseActiveShortcut()).toBe(false);
    const handler = (event: Event) => event.preventDefault();
    window.addEventListener(APP_CLOSE_ACTIVE_EVENT, handler);
    try {
      expect(dispatchCloseActiveShortcut()).toBe(true);
    } finally {
      window.removeEventListener(APP_CLOSE_ACTIVE_EVENT, handler);
    }
  });
});
