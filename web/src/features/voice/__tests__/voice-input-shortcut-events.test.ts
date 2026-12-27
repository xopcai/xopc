// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

import {
  clearPendingVoiceInputToggle,
  dispatchVoiceInputEvent,
  queuePendingVoiceInputToggle,
  takePendingVoiceInputToggle,
  VOICE_INPUT_TOGGLE_EVENT,
  type VoiceInputShortcutEventDetail,
} from '../voice-input-shortcut-events';

describe('voice input shortcut pending handoff', () => {
  it('hands an unmatched shortcut to the next mounted chat composer once', () => {
    expect(takePendingVoiceInputToggle()).toBe(false);
    queuePendingVoiceInputToggle();
    expect(takePendingVoiceInputToggle()).toBe(true);
    expect(takePendingVoiceInputToggle()).toBe(false);
  });

  it('clears a pending press when the system hotkey is released before mount', () => {
    queuePendingVoiceInputToggle();
    clearPendingVoiceInputToggle();
    expect(takePendingVoiceInputToggle()).toBe(false);
  });

  it('carries press/release/toggle actions on dispatched shortcut events', () => {
    const received: VoiceInputShortcutEventDetail[] = [];
    const listener = vi.fn((event: Event) => {
      received.push((event as CustomEvent<VoiceInputShortcutEventDetail>).detail);
      event.preventDefault();
    });
    window.addEventListener(VOICE_INPUT_TOGGLE_EVENT, listener);
    try {
      expect(dispatchVoiceInputEvent(VOICE_INPUT_TOGGLE_EVENT, 'chat', 'press')).toBe(true);
      expect(dispatchVoiceInputEvent(VOICE_INPUT_TOGGLE_EVENT, 'chat', 'release')).toBe(true);
      expect(dispatchVoiceInputEvent(VOICE_INPUT_TOGGLE_EVENT, 'note')).toBe(true);
      expect(received).toEqual([
        { target: 'chat', action: 'press' },
        { target: 'chat', action: 'release' },
        { target: 'note', action: 'toggle' },
      ]);
    } finally {
      window.removeEventListener(VOICE_INPUT_TOGGLE_EVENT, listener);
    }
  });
});
