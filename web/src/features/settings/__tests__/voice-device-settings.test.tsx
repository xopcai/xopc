// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { messages } from '@/i18n/messages';
import { useVoicePreferencesStore } from '@/stores/voice-preferences-store';

vi.mock('@/components/ui/popover-select', () => ({
  Select: ({ children, className: _className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) =>
    createElement('select', props, children),
  SelectOption: ({ children, ...props }: React.OptionHTMLAttributes<HTMLOptionElement>) =>
    createElement('option', props, children),
}));

import { VoiceDeviceSettings } from '../voice-device-settings';

describe('VoiceDeviceSettings', () => {
  let root: ReturnType<typeof createRoot>;
  let container: HTMLDivElement;
  const v = messages('en').voiceSettings;
  const originalAudioContext = globalThis.AudioContext;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    useVoicePreferencesStore.setState({ microphoneId: '', speakerId: '' });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: vi.fn(async () => [
          { kind: 'audioinput', deviceId: 'mic-usb', label: 'USB Mic', groupId: 'g1', toJSON: () => ({}) },
          { kind: 'audiooutput', deviceId: 'spk-headset', label: 'Studio Headphones', groupId: 'g2', toJSON: () => ({}) },
        ]),
        getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    globalThis.AudioContext = originalAudioContext;
    useVoicePreferencesStore.setState({ microphoneId: '', speakerId: '' });
  });

  it('persists selected speaker device when AudioContext.setSinkId is supported', async () => {
    class MockAudioContext {
      async setSinkId(_deviceId: string): Promise<void> {}
    }
    vi.stubGlobal('AudioContext', MockAudioContext);

    await act(async () => {
      root.render(createElement(VoiceDeviceSettings, { v }));
      await Promise.resolve();
    });

    const selects = [...container.querySelectorAll('select')];
    expect(selects).toHaveLength(2);
    const speakerSelect = selects[1];
    expect(speakerSelect.disabled).toBe(false);
    expect([...speakerSelect.options].map((opt) => opt.textContent)).toContain('Studio Headphones');

    await act(async () => {
      speakerSelect.value = 'spk-headset';
      speakerSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(useVoicePreferencesStore.getState().speakerId).toBe('spk-headset');
    expect(container.textContent).toContain(v.experience.hotkeysTitle);
    vi.unstubAllGlobals();
  });

  it('disables speaker selection and shows fallback note when setSinkId is unsupported', async () => {
    class MockAudioContextNoSink {}
    vi.stubGlobal('AudioContext', MockAudioContextNoSink);

    await act(async () => {
      root.render(createElement(VoiceDeviceSettings, { v }));
      await Promise.resolve();
    });

    const selects = [...container.querySelectorAll('select')];
    const speakerSelect = selects[1];
    expect(speakerSelect.disabled).toBe(true);
    expect(container.querySelector('[data-speaker-unsupported]')?.textContent).toBe(v.experience.speakerUnsupported);
    vi.unstubAllGlobals();
  });
});
