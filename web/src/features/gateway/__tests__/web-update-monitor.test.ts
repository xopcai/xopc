import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import {
  __resetWebUpdateMonitorForTests,
  observeWebBuildHeader,
  reportWebClientUpdateRequired,
  startWebUpdateMonitor,
  useWebUpdateStore,
} from '../web-update-monitor';

let sessionStoreMap = new Map<string, string>();
let visibilityState: DocumentVisibilityState = 'visible';
let listeners = new Map<string, Set<EventListener>>();
let textareas: Array<{ value: string }> = [];

function emit(target: 'window' | 'document', type: string, event: Event = new Event(type)): void {
  const key = `${target}:${type}`;
  for (const fn of listeners.get(key) ?? []) fn(event);
}

beforeEach(() => {
  sessionStoreMap = new Map();
  visibilityState = 'visible';
  listeners = new Map();
  textareas = [];
  useChatSessionStore.setState({ sessions: {} });

  vi.stubGlobal('window', {
    sessionStorage: {
      getItem: (k: string) => sessionStoreMap.get(k) ?? null,
      setItem: (k: string, v: string) => { sessionStoreMap.set(k, v); },
      removeItem: (k: string) => { sessionStoreMap.delete(k); },
    },
    location: { reload: vi.fn() },
    addEventListener: (type: string, fn: EventListener) => {
      const key = `window:${type}`;
      const set = listeners.get(key) ?? new Set();
      set.add(fn);
      listeners.set(key, set);
    },
    removeEventListener: (type: string, fn: EventListener) => {
      listeners.get(`window:${type}`)?.delete(fn);
    },
  });
  vi.stubGlobal('document', {
    get visibilityState() { return visibilityState; },
    querySelectorAll: () => textareas,
    addEventListener: (type: string, fn: EventListener) => {
      const key = `document:${type}`;
      const set = listeners.get(key) ?? new Set();
      set.add(fn);
      listeners.set(key, set);
    },
    removeEventListener: (type: string, fn: EventListener) => {
      listeners.get(`document:${type}`)?.delete(fn);
    },
  });
});

afterEach(() => {
  __resetWebUpdateMonitorForTests();
  useChatSessionStore.setState({ sessions: {} });
  vi.unstubAllGlobals();
});

describe('web-update-monitor', () => {
  it('captures baseline build header and marks update available when build changes', () => {
    const reload = vi.fn();
    __resetWebUpdateMonitorForTests(reload);

    observeWebBuildHeader('build-aaa', { allowInDev: true });
    expect(useWebUpdateStore.getState().updateAvailable).toBe(false);

    observeWebBuildHeader('build-aaa', { allowInDev: true });
    expect(useWebUpdateStore.getState().updateAvailable).toBe(false);

    observeWebBuildHeader('build-bbb', { allowInDev: true });
    expect(useWebUpdateStore.getState()).toMatchObject({
      updateAvailable: true,
      required: false,
      reason: 'build',
      latestBuildId: 'build-bbb',
    });
    expect(reload).not.toHaveBeenCalled();
  });

  it('auto-reloads on visibility resume when idle and guards against reload loops', () => {
    const reload = vi.fn();
    __resetWebUpdateMonitorForTests(reload);
    const stop = startWebUpdateMonitor();
    try {
      observeWebBuildHeader('build-1', { allowInDev: true });
      observeWebBuildHeader('build-2', { allowInDev: true });

      visibilityState = 'visible';
      emit('document', 'visibilitychange');
      expect(reload).toHaveBeenCalledOnce();

      // Cooldown prevents an immediate second reload for the same build.
      emit('document', 'visibilitychange');
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  });

  it('defers auto-reload while a chat run is active or user has unsent input', () => {
    const reload = vi.fn();
    __resetWebUpdateMonitorForTests(reload);
    const stop = startWebUpdateMonitor();
    try {
      textareas = [{ value: 'unsent draft' }];
      reportWebClientUpdateRequired('protocol');
      expect(useWebUpdateStore.getState()).toMatchObject({
        updateAvailable: true,
        required: true,
        reason: 'protocol',
      });
      expect(reload).not.toHaveBeenCalled();

      textareas = [];
      useChatSessionStore.setState({
        sessions: {
          'chat-1': { sending: false, streaming: true } as never,
        },
      });
      emit('document', 'visibilitychange');
      expect(reload).not.toHaveBeenCalled();

      useChatSessionStore.setState({ sessions: {} });
      emit('document', 'visibilitychange');
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  });

  it('handles vite:preloadError by triggering required update and reload when idle', () => {
    const reload = vi.fn();
    __resetWebUpdateMonitorForTests(reload);
    const stop = startWebUpdateMonitor();
    try {
      const event = new Event('vite:preloadError', { cancelable: true });
      emit('window', 'vite:preloadError', event);
      expect(event.defaultPrevented).toBe(true);
      expect(useWebUpdateStore.getState()).toMatchObject({
        updateAvailable: true,
        required: true,
        reason: 'preload',
      });
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  });
});
