// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  attachVoiceCallHotkeys,
  getVoiceCallHotkeyLabels,
  isEditableTarget,
  matchesVoiceCallHotkey,
  useVoiceCallHotkeys,
} from '../voice-hotkeys';

describe('voice-hotkeys helpers', () => {
  it('matches Mod+Shift+M and Mod+Shift+E per platform and ignores repeats', () => {
    const macMute = new KeyboardEvent('keydown', { key: 'M', code: 'KeyM', metaKey: true, shiftKey: true });
    const winMute = new KeyboardEvent('keydown', { key: 'm', code: 'KeyM', ctrlKey: true, shiftKey: true });
    const repeatMute = new KeyboardEvent('keydown', { key: 'M', code: 'KeyM', metaKey: true, shiftKey: true, repeat: true });
    const macEnd = new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', metaKey: true, shiftKey: true });
    const winEnd = new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, shiftKey: true });

    expect(matchesVoiceCallHotkey(macMute, 'toggleMute', true)).toBe(true);
    expect(matchesVoiceCallHotkey(winMute, 'toggleMute', true)).toBe(false);
    expect(matchesVoiceCallHotkey(winMute, 'toggleMute', false)).toBe(true);
    expect(matchesVoiceCallHotkey(macMute, 'toggleMute', false)).toBe(false);
    expect(matchesVoiceCallHotkey(repeatMute, 'toggleMute', true)).toBe(false);
    expect(matchesVoiceCallHotkey(macEnd, 'endCall', true)).toBe(true);
    expect(matchesVoiceCallHotkey(winEnd, 'endCall', false)).toBe(true);
  });

  it('detects editable targets including input, textarea, select, and contentEditable', () => {
    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const select = document.createElement('select');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    const nested = document.createElement('span');
    editable.append(nested);
    const button = document.createElement('button');

    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(textarea)).toBe(true);
    expect(isEditableTarget(select)).toBe(true);
    expect(isEditableTarget(editable)).toBe(true);
    expect(isEditableTarget(nested)).toBe(true);
    expect(isEditableTarget(button)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it('formats platform-specific hotkey labels', () => {
    expect(getVoiceCallHotkeyLabels(true)).toEqual({
      toggleMute: '⌘⇧M',
      pushToTalk: 'Space',
      endCall: '⌘⇧E',
    });
    expect(getVoiceCallHotkeyLabels(false)).toEqual({
      toggleMute: 'Ctrl+Shift+M',
      pushToTalk: 'Space',
      endCall: 'Ctrl+Shift+E',
    });
  });
});

describe('attachVoiceCallHotkeys & useVoiceCallHotkeys', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('toggles mute on Cmd+Shift+M (mac) and Ctrl+Shift+M (non-mac) and ends call on Mod+Shift+E', () => {
    let muted = false;
    const onToggleMute = vi.fn(() => { muted = !muted; });
    const onEndCall = vi.fn();

    const macController = attachVoiceCallHotkeys({
      isMac: true,
      getCanToggleMute: () => true,
      getMuted: () => muted,
      onToggleMute,
      onEndCall,
    });

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'M', code: 'KeyM', metaKey: true, shiftKey: true, cancelable: true }));
    expect(onToggleMute).toHaveBeenCalledTimes(1);
    expect(muted).toBe(true);

    // Repeat events are ignored.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'M', code: 'KeyM', metaKey: true, shiftKey: true, repeat: true }));
    expect(onToggleMute).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', metaKey: true, shiftKey: true, cancelable: true }));
    expect(onEndCall).toHaveBeenCalledTimes(1);
    macController.dispose();

    // Non-mac Ctrl+Shift+M
    const winController = attachVoiceCallHotkeys({
      isMac: false,
      getCanToggleMute: () => true,
      getMuted: () => muted,
      onToggleMute,
      onEndCall,
    });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', code: 'KeyM', ctrlKey: true, shiftKey: true, cancelable: true }));
    expect(onToggleMute).toHaveBeenCalledTimes(2);
    winController.dispose();
  });

  it('supports Space push-to-talk while muted, ignores key repeats, and re-mutes on keyup or window blur', () => {
    let muted = true;
    const setMuted = vi.fn((next: boolean) => { muted = next; });
    const onPushToTalkChange = vi.fn();

    const controller = attachVoiceCallHotkeys({
      isMac: true,
      getCanToggleMute: () => true,
      getMuted: () => muted,
      onToggleMute: () => setMuted(!muted),
      onSetMuted: setMuted,
      onPushToTalkChange,
    });

    // Hold Space while muted -> unmute
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true }));
    expect(muted).toBe(false);
    expect(controller.pushToTalkActive).toBe(true);
    expect(setMuted).toHaveBeenCalledWith(false);
    expect(onPushToTalkChange).toHaveBeenLastCalledWith(true);

    // Repeat Space keydown while holding -> ignored for mute, but still preventDefault() so page does not scroll
    const repeatSpace = new KeyboardEvent('keydown', { key: ' ', code: 'Space', repeat: true, cancelable: true });
    window.dispatchEvent(repeatSpace);
    expect(setMuted).toHaveBeenCalledTimes(1);
    expect(repeatSpace.defaultPrevented).toBe(true);

    // Release Space -> re-mute
    window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', cancelable: true }));
    expect(muted).toBe(true);
    expect(controller.pushToTalkActive).toBe(false);
    expect(setMuted).toHaveBeenLastCalledWith(true);
    expect(onPushToTalkChange).toHaveBeenLastCalledWith(false);

    // Hold Space again, then window blurs -> safely re-mute!
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true }));
    expect(muted).toBe(false);
    expect(controller.pushToTalkActive).toBe(true);

    window.dispatchEvent(new Event('blur'));
    expect(muted).toBe(true);
    expect(controller.pushToTalkActive).toBe(false);
    expect(onPushToTalkChange).toHaveBeenLastCalledWith(false);

    controller.dispose();
  });

  it('ignores Space PTT when typing inside input, textarea, select, or contentEditable, or when already unmuted', () => {
    let muted = true;
    const setMuted = vi.fn((next: boolean) => { muted = next; });

    const controller = attachVoiceCallHotkeys({
      isMac: false,
      getCanToggleMute: () => true,
      getMuted: () => muted,
      onToggleMute: () => setMuted(!muted),
      onSetMuted: setMuted,
    });

    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const select = document.createElement('select');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    container.append(input, textarea, select, editable);

    for (const el of [input, textarea, select, editable]) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
    }
    expect(setMuted).not.toHaveBeenCalled();
    expect(controller.pushToTalkActive).toBe(false);

    // Also ignore Space when already unmuted
    muted = false;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true }));
    expect(setMuted).not.toHaveBeenCalled();
    expect(controller.pushToTalkActive).toBe(false);

    controller.dispose();
  });

  it('only listens in useVoiceCallHotkeys while enabled is true', () => {
    const onToggleMute = vi.fn();
    const onSetMuted = vi.fn();
    const onEndCall = vi.fn();
    let latestPtt = false;

    function Harness({ enabled, muted }: { enabled: boolean; muted: boolean }) {
      const { pushToTalkActive } = useVoiceCallHotkeys({
        enabled,
        canToggleMute: true,
        muted,
        onToggleMute,
        onSetMuted,
        onEndCall,
        isMac: false,
      });
      latestPtt = pushToTalkActive;
      return null;
    }

    act(() => root.render(createElement(Harness, { enabled: false, muted: true })));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }));
    expect(onToggleMute).not.toHaveBeenCalled();
    expect(onEndCall).not.toHaveBeenCalled();
    expect(onSetMuted).not.toHaveBeenCalled();
    expect(latestPtt).toBe(false);

    act(() => root.render(createElement(Harness, { enabled: true, muted: true })));
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true }));
    });
    expect(onSetMuted).toHaveBeenCalledWith(false);
    expect(latestPtt).toBe(true);

    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(onSetMuted).toHaveBeenCalledWith(true);
    expect(latestPtt).toBe(false);
  });
});
