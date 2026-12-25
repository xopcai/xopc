// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { messages } from '@/i18n/messages';

const mocks = vi.hoisted(() => ({
  connect: vi.fn(), capture: vi.fn(),
}));
vi.mock('@/features/voice/realtime/voice-session-client', () => ({ VoiceSessionClient: { connect: mocks.connect } }));
vi.mock('@xopcai/composer-core/pcm-wav-recorder', () => ({
  PcmFrameCapture: { start: mocks.capture },
  PcmStreamEncoder: class { push() { return new ArrayBuffer(2); } },
}));

import { VoiceDiagnostics } from '../voice-diagnostics';

describe('voice diagnostics lifecycle', () => {
  let root: ReturnType<typeof createRoot>;
  let container: HTMLDivElement;
  let unmounted: boolean;
  let onEvent: (event: { type: string; payload: { text: string } }) => void;
  const trackStop = vi.fn();
  const captureCancel = vi.fn();
  const clientStop = vi.fn();
  const v = messages('en').voiceSettings;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    unmounted = false;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: trackStop }] })),
    } });
    mocks.connect.mockImplementation(async (options) => {
      onEvent = options.onEvent;
      return { session: { inputFormat: { sampleRate: 16000 } }, stop: clientStop, sendAudio: vi.fn() };
    });
    mocks.capture.mockResolvedValue({ sampleRate: 48000, cancel: captureCancel });
  });
  afterEach(async () => {
    if (!unmounted) await act(async () => root.unmount());
    container.remove();
  });
  async function render(disabled = false) {
    await act(async () => root.render(createElement(VoiceDiagnostics, { v, canListen: true, disabled })));
  }
  async function click(label: string) {
    const button = [...container.querySelectorAll('button')].find((entry) => entry.textContent === label);
    expect(button).toBeDefined();
    await act(async () => button!.click());
  }

  it('does not request a microphone on mount', async () => {
    await render();
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });

  it('tests dictation without a chat session', async () => {
    await render();
    await click(v.setup.testInput);
    expect(container.textContent).toContain(v.setup.speakNow);
    await act(async () => onEvent({ type: 'input.transcript.final', payload: { text: 'Hello' } }));
    expect(trackStop).toHaveBeenCalled();
    expect(captureCancel).toHaveBeenCalled();
    expect(clientStop).toHaveBeenCalled();
    expect(container.textContent).toContain(v.setup.inputPassed);
    expect(container.textContent).toContain('Hello');
    expect(mocks.connect.mock.calls[0][0]).not.toHaveProperty('conversationId');
  });

  it('releases microphone permission granted after unmount', async () => {
    let grant!: (stream: MediaStream) => void;
    vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValue(new Promise((resolve) => { grant = resolve; }));
    await render();
    await click(v.setup.testInput);
    await act(async () => root.unmount());
    unmounted = true;
    await act(async () => grant({ getTracks: () => [{ stop: trackStop }] } as unknown as MediaStream));
    expect(trackStop).toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it('disables tests while configuration is unsaved', async () => {
    await render(true);
    await click(v.setup.testInput);
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });
});
