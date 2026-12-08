export type ManagedViewportPreset = 'mobile' | 'desktop';

export interface ManagedViewportSpec {
  readonly preset: ManagedViewportPreset;
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly isMobile: boolean;
  readonly hasTouch: boolean;
}

export const MOBILE_VIEWPORT_SPEC: ManagedViewportSpec = {
  preset: 'mobile',
  width: 390,
  height: 844,
  dpr: 2,
  isMobile: true,
  hasTouch: true,
};

export const DESKTOP_VIEWPORT_SPEC: ManagedViewportSpec = {
  preset: 'desktop',
  width: 1280,
  height: 720,
  dpr: 1,
  isMobile: false,
  hasTouch: false,
};

export function resolveViewportSpec(preset: ManagedViewportPreset): ManagedViewportSpec {
  return preset === 'mobile' ? MOBILE_VIEWPORT_SPEC : DESKTOP_VIEWPORT_SPEC;
}

export type RemoteFocusInputType =
  | 'text'
  | 'password'
  | 'email'
  | 'tel'
  | 'number'
  | 'search'
  | 'url'
  | 'textarea';

export type RemoteFocusAutocomplete =
  | 'one-time-code'
  | 'username'
  | 'current-password'
  | 'new-password'
  | 'email'
  | 'tel';

/**
 * Strictly non-sensitive focus metadata reported from the remote page during human takeover.
 * Plaintext input values are NEVER read or transmitted.
 */
export interface RemoteFocusInfo {
  editable: boolean;
  inputType?: RemoteFocusInputType;
  autocomplete?: RemoteFocusAutocomplete;
  /** Normalized bounding box in [0, 1] viewport coordinates. */
  rect?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export interface ManagedBrowserTakeoverCardMetadata {
  kind: 'browser_assistance_required';
  waitId: string;
  browserSessionId: string;
  reason: string;
  url: string;
  origin: string;
  title: string;
  mode: 'managed' | 'extension';
}

export type ManagedDataChannelClientMessage =
  | {
      type: 'input';
      epoch: number;
      seq: number;
      event:
        | {
            kind: 'pointer';
            phase: 'down' | 'move' | 'up' | 'cancel' | 'click';
            x: number;
            y: number;
            button?: 'left' | 'right' | 'middle';
            inputMode?: 'touch' | 'mouse';
          }
        | {
            kind: 'wheel';
            x: number;
            y: number;
            deltaX: number;
            deltaY: number;
          }
        | { kind: 'text'; text: string }
        | { kind: 'key'; key: string }
        | { kind: 'navigate'; action: 'back' | 'forward' | 'reload' };
    }
  | { type: 'takeover'; browserSessionId?: string; assistanceId?: string }
  | { type: 'heartbeat'; epoch: number }
  | { type: 'release'; epoch?: number }
  | { type: 'handback'; epoch?: number; browserSessionId?: string; assistanceId?: string }
  | { type: 'viewport'; preset: ManagedViewportPreset }
  | { type: 'stop_task' };

export type ManagedDataChannelServerMessage =
  | { type: 'status'; snapshot: Record<string, unknown> }
  | { type: 'focus'; focus: RemoteFocusInfo }
  | { type: 'privacy_pause'; active: boolean; controlOwner?: string }
  | { type: 'ack'; seq?: number }
  | { type: 'error'; code: string; message: string; seq?: number };
