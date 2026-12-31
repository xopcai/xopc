// @vitest-environment jsdom
import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { apiFetch, readSessionTranscript, readLocalSessionDraft } = vi.hoisted(() => ({
  apiFetch: vi.fn(), readSessionTranscript: vi.fn(), readLocalSessionDraft: vi.fn(),
}));
vi.mock('@/lib/fetch', () => ({ apiFetch }));
vi.mock('@/lib/url', () => ({ apiUrl: (path: string) => path }));
vi.mock('@/features/chat/session/local-session-drafts', () => ({ readSessionTranscript, readLocalSessionDraft }));

import { useNextTurnSuggestion } from '../use-next-turn-suggestion';

import { ChatComposerInput, type ComposerKbdContext } from '../chat-composer-input';

describe('useNextTurnSuggestion', () => {
  let root: ReturnType<typeof createRoot>;
  let container: HTMLDivElement;
  let current: ReturnType<typeof useNextTurnSuggestion>;
  const id = '78fcccd3-a14f-4a70-87d9-69d9471f63d7';
  const suggestion = { id: 'fae3754b-74b0-4df6-8fa3-0f45011a3acd', conversationId: id,
    transcriptId: 'transcript-a', sourceRunId: 'run-a', inputRevision: 2, transcriptCursor: 4,
    agentId: 'main', locale: 'zh', prompt: '先拆出第一阶段的任务', expiresAt: Date.now() + 60_000 };
  function Host(props: { conversationId: string; enabled: boolean; locale?: 'zh' | 'en'; draftText: string; canShow: boolean }) {
    current = useNextTurnSuggestion({ ...props, locale: props.locale ?? 'zh', agentId: 'main' });
    return <div>{current.suggestion?.prompt ?? 'ordinary placeholder'}</div>;
  }
  async function render(conversationId = id, enabled = true, locale: 'zh' | 'en' = 'zh', draftText = '', canShow = true) {
    await act(async () => { root.render(<Host conversationId={conversationId} enabled={enabled} locale={locale} draftText={draftText} canShow={canShow} />); });
  }
  const ready = () => ({ ok: true, json: async () => ({ status: 'ready', suggestion }) });
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    container = document.createElement('div'); document.body.append(container); root = createRoot(container);
    apiFetch.mockReset().mockImplementation(async () => ready());
    readSessionTranscript.mockReset().mockResolvedValue('transcript-a');
    readLocalSessionDraft.mockReset().mockResolvedValue(null);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); });


  it('accepts with Tab only outside IME composition and never sends', async () => {
    const send = vi.fn();
    function EditorHost() {
      const [draftText, setDraftText] = useState('');
      const editorRef = useRef<HTMLDivElement | null>(null);
      const valueRef = useRef('');
      const keyboard = useRef({} as ComposerKbdContext);
      const prediction = useNextTurnSuggestion({ conversationId: id, enabled: true, locale: 'zh', agentId: 'main', draftText, canShow: true });
      keyboard.current = {
        adapters: [], send, runBusy: false, pendingFollowUpsCount: 0, editingFollowUpId: null,
        onCancelEditFollowUp: vi.fn(), attachmentsLen: 0, contextRefsLen: 0, isComposing: false,
        valueRef, editorRef, adjustHeight: vi.fn(), acceptEmptySuggestion: () => {
          const text = prediction.accept();
          if (!text || !editorRef.current) return false;
          editorRef.current.textContent = text;
          valueRef.current = text;
          setDraftText(text);
          return true;
        },
      };
      return <ChatComposerInput editorRef={editorRef} disabled={false} placeholder={prediction.suggestion?.prompt ?? 'Message'}
        onWireInput={text => { valueRef.current = text; setDraftText(text); }} adjustHeight={() => {}}
        processFiles={async () => {}} processPastedText={async () => {}} setIsComposing={() => {}}
        kbdRef={keyboard} chatMessages={{ clipboardFileTypeUnsupported: 'Unsupported' }} />;
    }
    await act(async () => root.render(<EditorHost />));
    const editor = container.querySelector<HTMLDivElement>('[role="textbox"]')!;

    const tab = (isComposing: boolean) => {
      const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, isComposing });
      act(() => { editor.dispatchEvent(event); });
    };
    tab(true);
    expect(editor.textContent).toBe('');
    tab(false);
    expect(editor.textContent).toBe(suggestion.prompt);
    expect(send).not.toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('receives a late prediction only through the change event', async () => {
    apiFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'none' }) });
    await render();
    expect(current.suggestion).toBeNull();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('session-next-turn-suggestion-changed', { detail: { conversationId: id } }));
    });
    expect(current.suggestion?.prompt).toBe(suggestion.prompt);
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('keeps showing the suggestion again after accepting and clearing the draft', async () => {
    await render();
    act(() => { expect(current.accept()).toBe(suggestion.prompt); });
    await render(id, true, 'zh', suggestion.prompt);
    expect(current.suggestion).toBeNull();
    await render(id, true, 'zh', '');
    expect(current.suggestion?.prompt).toBe(suggestion.prompt);
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });
  it('discards a delayed response after drafting starts without changing draft content', async () => {
    let finish!: (response: ReturnType<typeof ready>) => void;
    apiFetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await render();
    await render(id, true, 'zh', 'My existing draft');
    await act(async () => { finish(ready()); });
    expect(current.suggestion).toBeNull();
    expect(current.accept()).toBeNull();
    await render();
    expect(current.suggestion?.prompt).toBe(suggestion.prompt);
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the suggestion visible even past expiresAt as long as the turn is still current', async () => {
    const pastExpiry = { ...suggestion, expiresAt: Date.now() - 60_000 };
    apiFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'ready', suggestion: pastExpiry }) });
    await render();
    expect(current.suggestion?.prompt).toBe(suggestion.prompt);
    expect(current.accept()).toBe(suggestion.prompt);
  });

  it('never shows another conversation or locale response after switching', async () => {
    await render();
    await render('other-conversation');
    expect(current.suggestion).toBeNull();
    await render(id, true, 'en');
    expect(current.suggestion).toBeNull();
  });

  it('rejects old transcript and revision after reset or new input', async () => {
    await render();
    readSessionTranscript.mockResolvedValue('transcript-b');
    await act(async () => { window.dispatchEvent(new CustomEvent('session-next-turn-suggestion-changed', { detail: { key: id } })); });
    expect(current.suggestion).toBeNull();
    readSessionTranscript.mockResolvedValue('transcript-a');
    await act(async () => { window.dispatchEvent(new CustomEvent('session-next-turn-suggestion-changed', { detail: { key: id } })); });
    expect(current.suggestion?.prompt).toBe(suggestion.prompt);
    await act(async () => { window.dispatchEvent(new CustomEvent('session-input-state', { detail: { conversationId: id, revision: 3 } })); });
    expect(current.suggestion).toBeNull();
  });

  it('keeps the suggestion on idle same-revision input-state and on first open before local transcript cache hydrates', async () => {
    readSessionTranscript.mockResolvedValue(undefined);
    await render();
    expect(current.suggestion?.prompt).toBe(suggestion.prompt);

    await act(async () => {
      window.dispatchEvent(new CustomEvent('session-input-state', {
        detail: { conversationId: id, revision: suggestion.inputRevision, activeRunId: null, inputs: [] },
      }));
    });
    expect(current.suggestion?.prompt).toBe(suggestion.prompt);

    await act(async () => {
      window.dispatchEvent(new CustomEvent('session-input-state', {
        detail: { conversationId: id, revision: suggestion.inputRevision, activeRunId: 'run-next', inputs: [{ status: 'running' }] },
      }));
    });
    expect(current.suggestion).toBeNull();
  });

  it('revalidates on reconnect and gap', async () => {
    await render();
    expect(current.suggestion?.prompt).toBe(suggestion.prompt);
    await act(async () => { window.dispatchEvent(new CustomEvent('gateway-realtime-connected')); });
    await act(async () => { window.dispatchEvent(new CustomEvent('realtime-gap', { detail: { topic: 'sessions' } })); });
    expect(current.suggestion?.prompt).toBe(suggestion.prompt);
  });

  it('does not call a gateway for a local draft or disabled composer', async () => {
    await render(id, false);
    expect(apiFetch).not.toHaveBeenCalled();
    readLocalSessionDraft.mockResolvedValue({ creation: {} });
    await render();
    expect(apiFetch).not.toHaveBeenCalled();
  });

});
