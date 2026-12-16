// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { SWRConfig } from 'swr';
import { afterEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchJson: vi.fn(), apiFetch: vi.fn() }));
vi.mock('@/lib/fetch', () => api);
vi.mock('@/stores/gateway-store', () => ({
  useGatewayStore: (select: (state: { conversationId: string }) => unknown) =>
    select({ conversationId: 'browser-test' }),
}));

import { useSessionUnreadAck } from '../session/use-session-unread-ack';

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = undefined;
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function render(viewedConversationId?: string | null, enabled = true) {
  function Probe() {
    useSessionUnreadAck(viewedConversationId, enabled);
    return null;
  }
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <Probe />
      </SWRConfig>,
    );
  });
}

describe('useSessionUnreadAck', () => {
  it('acknowledges an unread ordinary conversation when visible and focused', async () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    api.fetchJson.mockResolvedValue({
      ok: true,
      payload: {
        assistant: null,
        conversations: {
          totalUnreadCount: 2,
          unreadConversationCount: 1,
          activeRunCount: 0,
          byConversation: [
            { conversationId: 'conv-1', transcriptId: 'tr-1', lastSeq: 12, unreadCount: 2, hasActiveRun: false },
          ],
        },
      },
    });
    api.apiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        payload: { conversationId: 'conv-1', transcriptId: 'tr-1', lastSeq: 12, unreadCount: 0 },
      }),
    });

    await render('conv-1');
    expect(api.apiFetch).not.toHaveBeenCalled();

    focus.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(api.apiFetch).toHaveBeenCalledWith('/api/sessions/conv-1/read', {
      method: 'POST',
      body: JSON.stringify({ transcriptId: 'tr-1', lastSeq: 12 }),
    });
  });

  it('re-acknowledges when a new unread realtime event arrives for the viewed conversation', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    api.fetchJson
      .mockResolvedValueOnce({
        ok: true,
        payload: {
          assistant: null,
          conversations: { totalUnreadCount: 0, unreadConversationCount: 0, activeRunCount: 0, byConversation: [] },
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        payload: {
          assistant: null,
          conversations: {
            totalUnreadCount: 1,
            unreadConversationCount: 1,
            activeRunCount: 0,
            byConversation: [
              { conversationId: 'conv-2', transcriptId: 'tr-2', lastSeq: 20, unreadCount: 1, hasActiveRun: false },
            ],
          },
        },
      });
    api.apiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        payload: { conversationId: 'conv-2', transcriptId: 'tr-2', lastSeq: 20, unreadCount: 0 },
      }),
    });

    await render('conv-2');
    expect(api.apiFetch).not.toHaveBeenCalled();

    await act(async () => {
      window.dispatchEvent(new CustomEvent('session-unread-updated', {
        detail: { domain: 'conversations', conversationId: 'conv-2', unreadCount: 1, reason: 'assistant_reply' },
      }));
    });

    expect(api.apiFetch).toHaveBeenCalledWith('/api/sessions/conv-2/read', {
      method: 'POST',
      body: JSON.stringify({ transcriptId: 'tr-2', lastSeq: 20 }),
    });
  });
});
