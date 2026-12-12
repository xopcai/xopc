// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./agent-avatar-dicebear', () => {
  throw new TypeError('Failed to fetch dynamically imported module');
});

import { SessionAgentAvatar } from '@/features/chat/session/session-agent-avatar';
import { useChatRunPresenceStore, markChatRunWaiting } from '@/features/chat/session/chat-run-presence-store';
import { AgentAvatarDisplay } from './agent-avatar-display';

describe('AgentAvatarDisplay', () => {
  it('animates the focused run, returns to idle after delivery, and honors an explicit image', async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const container = document.createElement('div');
    const root = createRoot(container);
    const mood = () => container.querySelector<SVGSVGElement>('[data-role="researcher"]')?.dataset.mood;
    try {
      await act(async () => root.render(<SessionAgentAvatar agentId="researcher" conversationId="current" />));
      act(() => useChatRunPresenceStore.getState().markRunning('other'));
      expect(mood()).toBe('idle');
      act(() => useChatRunPresenceStore.getState().markRunning('current'));
      expect(mood()).toBe('work');
      act(() => markChatRunWaiting('current'));
      expect(mood()).toBe('decision');
      act(() => useChatRunPresenceStore.getState().markCompleted('current', false));
      expect(mood()).toBe('done');
      act(() => vi.advanceTimersByTime(1200));
      expect(mood()).toBe('idle');

      await act(async () => root.render(<AgentAvatarDisplay agentId="researcher" />));
      expect(container.querySelector('[data-role="researcher"]')).not.toBeNull();
      expect(mood()).toBeUndefined();
      await act(async () => root.render(<AgentAvatarDisplay agentId="researcher" avatar="https://example.com/image.png" />));
      expect(container.querySelector('img')?.src).toBe('https://example.com/image.png');
      expect(container.querySelector('[data-role]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      useChatRunPresenceStore.setState({ runs: {} });
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it.each(['codex', 'agy', 'claude'])('uses %s artwork for renamed agents and honors custom avatars', async kind => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      for (const mood of ['idle', 'work', 'decision', 'done', undefined] as const) {
        await act(async () => root.render(<AgentAvatarDisplay agentId="my-agent" avatar={`xopc:runtime:${kind}`} mood={mood} />));
        const mark = container.querySelector<HTMLElement>(`[data-runtime-avatar="${kind}"]`);
        expect(mark).not.toBeNull();
        expect(mark?.dataset.mood).toBe(mood);
        expect(Boolean(mark?.querySelector('.runtime-avatar-frames'))).toBe(Boolean(mood));
      }
      await act(async () => root.render(<AgentAvatarDisplay agentId="my-agent" avatar="https://example.com/custom.png" mood="work" />));
      expect(container.querySelector('img')?.src).toBe('https://example.com/custom.png');
    } finally { await act(async () => root.unmount()); }
  });

  it('keeps the fallback avatar when the DiceBear chunk cannot load', async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(<AgentAvatarDisplay agentId="agent-1" />);
      });

      expect(container.querySelector('img')?.src).toMatch(/^data:image\/svg\+xml,/);
    } finally {
      await act(async () => root.unmount());
    }
  });
});
