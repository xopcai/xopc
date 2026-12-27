export const VOICE_INPUT_TOGGLE_EVENT = 'xopc-voice-input-toggle';
export const VOICE_INPUT_CANCEL_EVENT = 'xopc-voice-input-cancel';
export const APP_SHORTCUT_RECORDING_EVENT = 'app-shortcut-recording';

export type VoiceInputShortcutTarget = 'chat' | 'note';
export type VoiceInputShortcutAction = 'toggle' | 'press' | 'release';

export interface VoiceInputShortcutEventDetail {
  target: VoiceInputShortcutTarget;
  action?: VoiceInputShortcutAction;
}

let pendingToggle = false;

export function dispatchVoiceInputEvent(
  type: typeof VOICE_INPUT_TOGGLE_EVENT | typeof VOICE_INPUT_CANCEL_EVENT,
  target: VoiceInputShortcutTarget,
  action: VoiceInputShortcutAction = 'toggle',
): boolean {
  const event = new CustomEvent<VoiceInputShortcutEventDetail>(type, {
    cancelable: true,
    detail: { target, action },
  });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

export function queuePendingVoiceInputToggle(): void {
  pendingToggle = true;
}

export function clearPendingVoiceInputToggle(): void {
  pendingToggle = false;
}

export function takePendingVoiceInputToggle(): boolean {
  if (!pendingToggle) return false;
  pendingToggle = false;
  return true;
}
