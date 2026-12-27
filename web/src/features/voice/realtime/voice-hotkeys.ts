import { useEffect, useRef, useState } from 'react';

import { APP_SHORTCUT_RECORDING_EVENT } from '@/features/voice/voice-input-shortcut-events';
import { isMacPlatform } from '@/stores/quick-capture-shortcut-store';

export type VoiceCallHotkeyKind = 'toggleMute' | 'endCall';

export interface VoiceCallHotkeyLabels {
  toggleMute: string;
  pushToTalk: string;
  endCall: string;
}

export interface VoiceCallHotkeysOptions {
  /** Only listen while a realtime voice call is active. */
  enabled: boolean;
  /** Whether mute/PTT actions are currently allowed (e.g. call is connected). */
  canToggleMute?: boolean;
  /** Current microphone muted state. */
  muted: boolean;
  /** Toggles mute when Mod+Shift+M is pressed. */
  onToggleMute: () => void;
  /** Sets explicit muted state for push-to-talk press/release (falls back to onToggleMute if omitted). */
  onSetMuted?: (muted: boolean) => void;
  /** Ends the active call when Mod+Shift+E is pressed. */
  onEndCall?: () => void;
  /** Optional platform override for testing; defaults to browser platform detection. */
  isMac?: boolean;
  /** Optional target window for testing; defaults to global `window`. */
  targetWindow?: Window;
}

export interface VoiceCallHotkeyController {
  readonly pushToTalkActive: boolean;
  dispose: () => void;
}

const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]';

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const element = target as Partial<HTMLElement> & {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => Element | null;
  };
  const tag = element.tagName?.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (element.isContentEditable === true) return true;
  const contentEditable = element.getAttribute?.('contenteditable');
  if (contentEditable === '' || contentEditable === 'true' || contentEditable === 'plaintext-only') {
    return true;
  }
  if (typeof element.closest === 'function' && element.closest(EDITABLE_SELECTOR)) {
    return true;
  }
  return false;
}

export function isSpaceKey(event: Pick<KeyboardEvent, 'key' | 'code'>): boolean {
  return event.code === 'Space' || event.key === ' ' || event.key === 'Spacebar';
}

export function matchesVoiceCallHotkey(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat' | 'isComposing'>,
  kind: VoiceCallHotkeyKind,
  isMac = isMacPlatform(),
): boolean {
  if (event.repeat || event.isComposing || event.altKey || !event.shiftKey) return false;
  const modPressed = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!modPressed) return false;
  const expectedLetter = kind === 'toggleMute' ? 'm' : 'e';
  const expectedCode = kind === 'toggleMute' ? 'KeyM' : 'KeyE';
  return event.code === expectedCode || event.key.toLowerCase() === expectedLetter;
}

export function getVoiceCallHotkeyLabels(isMac = isMacPlatform()): VoiceCallHotkeyLabels {
  return {
    toggleMute: isMac ? '⌘⇧M' : 'Ctrl+Shift+M',
    pushToTalk: 'Space',
    endCall: isMac ? '⌘⇧E' : 'Ctrl+Shift+E',
  };
}

export interface AttachVoiceCallHotkeysOptions {
  targetWindow?: Window;
  isMac?: boolean;
  getCanToggleMute: () => boolean;
  getMuted: () => boolean;
  onToggleMute: () => void;
  onSetMuted?: (muted: boolean) => void;
  canEndCall?: () => boolean;
  onEndCall?: () => void;
  onPushToTalkChange?: (active: boolean) => void;
}

/**
 * Attaches global window listeners for active voice call hotkeys:
 * - Mod+Shift+M: toggle mute
 * - Hold Space (while muted & outside editable fields): temporary push-to-talk unmute,
 *   automatically re-muting on Space keyup or window blur
 * - Mod+Shift+E: end active call
 */
export function attachVoiceCallHotkeys(options: AttachVoiceCallHotkeysOptions): VoiceCallHotkeyController {
  const win = options.targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
  let pttActive = false;
  let recordingShortcut = false;

  if (!win) {
    return {
      get pushToTalkActive() {
        return false;
      },
      dispose: () => {},
    };
  }

  const isMac = options.isMac ?? isMacPlatform();

  const applyMuted = (nextMuted: boolean) => {
    if (options.onSetMuted) {
      options.onSetMuted(nextMuted);
    } else if (options.getMuted() !== nextMuted) {
      options.onToggleMute();
    }
  };

  const releasePushToTalk = (shouldRemute: boolean) => {
    if (!pttActive) return;
    pttActive = false;
    options.onPushToTalkChange?.(false);
    if (shouldRemute && options.getCanToggleMute()) {
      applyMuted(true);
    }
  };

  const onRecordingChange = (event: Event) => {
    recordingShortcut = Boolean((event as CustomEvent<{ active?: boolean }>).detail?.active);
    if (recordingShortcut) releasePushToTalk(true);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (recordingShortcut || event.isComposing) return;

    if (
      pttActive &&
      isSpaceKey(event) &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      event.preventDefault();
      return;
    }

    if (event.repeat) return;

    if (matchesVoiceCallHotkey(event, 'toggleMute', isMac)) {
      if (!options.getCanToggleMute()) return;
      event.preventDefault();
      event.stopPropagation();
      if (pttActive) {
        pttActive = false;
        options.onPushToTalkChange?.(false);
      }
      options.onToggleMute();
      return;
    }

    if (matchesVoiceCallHotkey(event, 'endCall', isMac)) {
      if (!options.onEndCall || (options.canEndCall && !options.canEndCall())) return;
      event.preventDefault();
      event.stopPropagation();
      releasePushToTalk(false);
      options.onEndCall();
      return;
    }

    if (
      isSpaceKey(event) &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      if (!options.getCanToggleMute() || !options.getMuted() || pttActive) return;
      const activeTarget = event.target ?? win.document?.activeElement ?? null;
      if (isEditableTarget(activeTarget)) return;
      event.preventDefault();
      pttActive = true;
      options.onPushToTalkChange?.(true);
      applyMuted(false);
    }
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (!pttActive || !isSpaceKey(event)) return;
    event.preventDefault();
    releasePushToTalk(true);
  };

  const onBlur = () => {
    releasePushToTalk(true);
  };

  const onVisibilityChange = () => {
    if (win.document?.hidden) {
      releasePushToTalk(true);
    }
  };

  win.addEventListener(APP_SHORTCUT_RECORDING_EVENT, onRecordingChange);
  win.addEventListener('keydown', onKeyDown, true);
  win.addEventListener('keyup', onKeyUp, true);
  win.addEventListener('blur', onBlur);
  win.document?.addEventListener('visibilitychange', onVisibilityChange);

  return {
    get pushToTalkActive() {
      return pttActive;
    },
    dispose: () => {
      releasePushToTalk(false);
      win.removeEventListener(APP_SHORTCUT_RECORDING_EVENT, onRecordingChange);
      win.removeEventListener('keydown', onKeyDown, true);
      win.removeEventListener('keyup', onKeyUp, true);
      win.removeEventListener('blur', onBlur);
      win.document?.removeEventListener('visibilitychange', onVisibilityChange);
    },
  };
}

/**
 * React hook that binds global voice call hotkeys only while a realtime call is active.
 * Returns `{ pushToTalkActive, labels }`.
 */
export function useVoiceCallHotkeys(options: VoiceCallHotkeysOptions): {
  pushToTalkActive: boolean;
  labels: VoiceCallHotkeyLabels;
} {
  const {
    enabled,
    canToggleMute = true,
    muted,
    onToggleMute,
    onSetMuted,
    onEndCall,
    isMac,
    targetWindow,
  } = options;
  const [pushToTalkActive, setPushToTalkActive] = useState(false);

  const canToggleMuteRef = useRef(canToggleMute);
  canToggleMuteRef.current = canToggleMute;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const onToggleMuteRef = useRef(onToggleMute);
  onToggleMuteRef.current = onToggleMute;
  const onSetMutedRef = useRef(onSetMuted);
  onSetMutedRef.current = onSetMuted;
  const onEndCallRef = useRef(onEndCall);
  onEndCallRef.current = onEndCall;

  useEffect(() => {
    if (!enabled) {
      setPushToTalkActive(false);
      return;
    }
    const controller = attachVoiceCallHotkeys({
      targetWindow,
      isMac,
      getCanToggleMute: () => canToggleMuteRef.current,
      getMuted: () => mutedRef.current,
      onToggleMute: () => onToggleMuteRef.current(),
      onSetMuted: (next) => {
        if (onSetMutedRef.current) {
          onSetMutedRef.current(next);
        } else if (mutedRef.current !== next) {
          onToggleMuteRef.current();
        }
      },
      canEndCall: () => Boolean(onEndCallRef.current),
      onEndCall: () => onEndCallRef.current?.(),
      onPushToTalkChange: setPushToTalkActive,
    });
    return () => {
      controller.dispose();
    };
  }, [enabled, isMac, targetWindow]);

  return {
    pushToTalkActive: enabled && pushToTalkActive,
    labels: getVoiceCallHotkeyLabels(isMac),
  };
}
