// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { QuickVoiceNoteButton } from '@/components/shell/quick-voice-note-button';
import { useNoteRecorderStore } from '@/features/notes/recordings/note-recorder-store';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

const startRecordingMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('@/features/notes/recordings/start-voice-note', () => ({
  createNoteAndStartRecording: startRecordingMock,
}));

describe('QuickVoiceNoteButton', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    startRecordingMock.mockClear();
    useLocaleStore.setState({ language: 'zh' });
    useGatewayStore.setState({ conversationId: 'token-1' });
    useNoteRecorderStore.setState({ phase: 'idle' });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('starts a floating voice note recording when clicked', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <QuickVoiceNoteButton />
        </MemoryRouter>,
      );
    });

    const button = container.querySelector<HTMLButtonElement>('button[aria-label="录音笔记"]');
    expect(button).not.toBeNull();
    expect(button?.disabled).toBe(false);

    await act(async () => {
      button!.click();
    });

    expect(startRecordingMock).toHaveBeenCalledOnce();
    expect(startRecordingMock).toHaveBeenCalledWith(expect.any(Function), { floating: true });
  });

  it('reflects active recording state and disables when disconnected', async () => {
    useNoteRecorderStore.setState({ phase: 'recording' });
    await act(async () => {
      root.render(
        <MemoryRouter>
          <QuickVoiceNoteButton />
        </MemoryRouter>,
      );
    });

    const button = container.querySelector<HTMLButtonElement>('button[aria-label="录音笔记"]');
    expect(button?.getAttribute('aria-pressed')).toBe('true');
    expect(button?.className).toContain('text-danger');

    useGatewayStore.setState({ conversationId: '' });
    await act(async () => {
      root.render(
        <MemoryRouter>
          <QuickVoiceNoteButton />
        </MemoryRouter>,
      );
    });
    expect(button?.disabled).toBe(true);
  });
});
