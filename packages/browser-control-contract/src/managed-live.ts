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

/**
 * Self-contained page expression that returns {@link RemoteFocusInfo} for the focused element.
 * Shared by every managed driver (Playwright, Electron WebContentsView). Never reads input values.
 */
export const REMOTE_FOCUS_PROBE_SCRIPT = `(() => {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) {
    el = el.shadowRoot.activeElement;
  }
  if (!el || el === document.body || el === document.documentElement) {
    return { editable: false };
  }
  const tag = String(el.tagName || '').toUpperCase();
  const editable = tag === 'TEXTAREA' || el.isContentEditable === true
    || (tag === 'INPUT' && !['button','submit','reset','checkbox','radio','file','hidden','image','range','color'].includes(String(el.type || 'text').toLowerCase()));
  if (!editable) return { editable: false };
  const rawType = tag === 'TEXTAREA' ? 'textarea' : String(el.type || 'text').toLowerCase();
  const inputMode = String(el.getAttribute('inputmode') || '').toLowerCase();
  let inputType = 'text';
  if (rawType === 'password') inputType = 'password';
  else if (rawType === 'email' || inputMode === 'email') inputType = 'email';
  else if (rawType === 'tel' || inputMode === 'tel') inputType = 'tel';
  else if (rawType === 'number' || inputMode === 'numeric' || inputMode === 'decimal') inputType = 'number';
  else if (rawType === 'search' || inputMode === 'search') inputType = 'search';
  else if (rawType === 'url' || inputMode === 'url') inputType = 'url';
  else if (rawType === 'textarea') inputType = 'textarea';
  const ac = String(el.getAttribute('autocomplete') || '').toLowerCase().trim();
  const allowedAc = ['one-time-code','username','current-password','new-password','email','tel'];
  const autocomplete = allowedAc.includes(ac) ? ac : undefined;
  const r = el.getBoundingClientRect();
  const vw = Math.max(1, window.innerWidth || 1);
  const vh = Math.max(1, window.innerHeight || 1);
  return {
    editable: true,
    inputType,
    ...(autocomplete ? { autocomplete } : {}),
    rect: {
      x: Math.max(0, Math.min(1, r.left / vw)),
      y: Math.max(0, Math.min(1, r.top / vh)),
      width: Math.max(0, Math.min(1, r.width / vw)),
      height: Math.max(0, Math.min(1, r.height / vh)),
    },
  };
})()`;

export type BrowserInteractiveModifier = 'Control' | 'Meta' | 'Alt' | 'Shift';

export interface ManagedBrowserTabSummary {
  id: string;
  url: string;
  title: string;
  active: boolean;
  /** Tab ID of the opener page when opened via `window.open` / target=_blank popup. */
  openerTabId?: string;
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
            clickCount?: 1 | 2 | 3;
            modifiers?: BrowserInteractiveModifier[];
          }
        | {
            kind: 'wheel';
            x: number;
            y: number;
            deltaX: number;
            deltaY: number;
          }
        | { kind: 'text'; text: string }
        | { kind: 'key'; key: string; modifiers?: BrowserInteractiveModifier[] }
        | { kind: 'navigate'; action: 'back' | 'forward' | 'reload' }
        | { kind: 'navigate'; action: 'goto'; url: string }
        | { kind: 'tab'; action: 'activate' | 'close' | 'create'; tabId?: string; url?: string };
    }
  | { type: 'takeover'; browserSessionId?: string; assistanceId?: string }
  | { type: 'heartbeat'; epoch: number }
  | { type: 'release'; epoch?: number }
  | { type: 'handback'; epoch?: number; browserSessionId?: string; assistanceId?: string }
  | { type: 'viewport'; preset: ManagedViewportPreset; epoch?: number }
  | { type: 'stop_task' };

export interface ManagedBrowserOverlayTelemetry {
  phase: 'idle' | 'thinking' | 'acting' | 'needs_user';
  label?: string;
  /** Normalized [0, 1] viewport pointer coordinates. */
  x?: number;
  y?: number;
  /** Normalized [0, 1] viewport bounding box of the active target element. */
  targetRect?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  ripple?: boolean;
  seq: number;
}

export interface ManagedBrowserPendingApproval {
  requestId: string;
  version: number;
  operation: string;
  target: string;
  impact?: string;
  question: string;
  riskTier?: string;
  expiresAt?: number;
  allowedDecisions?: Array<'approve' | 'approve_session' | 'deny'>;
  rememberLabel?: string;
  /** Optional normalized [0, 1] viewport bounding box for target-anchored approval UI. */
  targetRect?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export type ManagedDataChannelServerMessage =
  | { type: 'status'; snapshot: Record<string, unknown> }
  | { type: 'focus'; focus: RemoteFocusInfo }
  | { type: 'overlay'; overlay: ManagedBrowserOverlayTelemetry }
  | { type: 'privacy_pause'; active: boolean; controlOwner?: string }
  | { type: 'takeover_hint'; looksResolved: boolean; url?: string }
  | { type: 'ack'; seq?: number }
  | { type: 'error'; code: string; message: string; seq?: number };
