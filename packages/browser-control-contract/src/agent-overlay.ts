/**
 * Shared in-page Agent Overlay & Element Picker script builders.
 *
 * Rendered inside a Shadow DOM host so page stylesheets cannot break layout
 * and the overlay works identically in both Electron `WebContentsView` and
 * Chrome Extension tabs.
 */

export const AGENT_OVERLAY_HOST_ID = 'xopc-agent-overlay-host';
export const AGENT_PICKER_HOST_ID = 'xopc-element-picker-host';

/** CDP `Runtime.addBinding` name invoked when the user clicks the in-page Stop button. */
export const AGENT_OVERLAY_STOP_BINDING = '__xopcAgentOverlayStop';

/** CDP `Runtime.addBinding` name invoked when the user clicks the in-page Take Over button. */
export const AGENT_OVERLAY_TAKEOVER_BINDING = '__xopcAgentOverlayTakeover';

/** CDP `Runtime.addBinding` name invoked when the user picks an element with the inspector. */
export const AGENT_OVERLAY_PICK_BINDING = '__xopcAgentOverlayPick';

/** DOM CustomEvent dispatched alongside the CDP binding as a content-script fallback. */
export const AGENT_OVERLAY_STOP_EVENT = 'xopc:agent-overlay-stop';
export const AGENT_OVERLAY_TAKEOVER_EVENT = 'xopc:agent-overlay-takeover';
export const AGENT_OVERLAY_PICK_EVENT = 'xopc:agent-overlay-pick';

export type AgentOverlayPhase = 'idle' | 'thinking' | 'acting' | 'needs_user';

export interface AgentOverlayTargetRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AgentOverlayState {
  phase: AgentOverlayPhase;
  /** Short human-readable status text shown inside the cursor pill (e.g. "正在查看账单…", "Clicking Submit"). */
  label?: string;
  /** Optional viewport-relative cursor X coordinate in CSS pixels. */
  x?: number;
  /** Optional viewport-relative cursor Y coordinate in CSS pixels. */
  y?: number;
  /** Optional viewport-relative target element bounding box highlighted during acting. */
  targetRect?: AgentOverlayTargetRect | null;
  /** When true, emits a dual-ring click ripple at `(x, y)` on update. */
  ripple?: boolean;
  /** Whether to render the floating bottom-center control dock with Stop (default true for thinking/acting). */
  showStop?: boolean;
  /** Label for the Stop button (defaults to "停止" / "Stop"). */
  stopLabel?: string;
  /** Whether to include an in-page "Take over" button inside the floating dock. */
  showTakeover?: boolean;
  /** Label for the Take Over button (defaults to "我来操作" / "Take over"). */
  takeoverLabel?: string;
}

export interface PickedBrowserElement {
  tag: string;
  role?: string;
  name?: string;
  selector: string;
  text?: string;
  url: string;
  title: string;
  bounds: { x: number; y: number; width: number; height: number };
}

/**
 * Builds an idempotent IIFE script that mounts or updates the shared in-page
 * calm, minimalist Agent Overlay:
 * - Steady viewport edge ring (calm blue in `thinking`/`acting`, warm amber in
 *   `needs_user`, clean teardown on `idle`; no scan shimmer or pulsing frames)
 * - Crisp DOM target bounding-box highlight (`targetRect`, 180ms GPU transform)
 * - Grounded acting-only vector pointer + compact status pill (hidden in `thinking`
 *   and `needs_user` so no fake cursor drifts across the page)
 * - Single restrained click ring when `ripple` is true
 * - Optional compact floating control pill rendered ONLY when `showStop` or
 *   `showTakeover` is explicitly requested (avoids duplicate controls when an
 *   outer browser shell already hosts Stop / Take over)
 */
export function buildAgentOverlayScript(state: AgentOverlayState): string {
  const isZh = (typeof state.label === 'string' && /[\u4e00-\u9fff]/.test(state.label))
    || (typeof state.stopLabel === 'string' && /[\u4e00-\u9fff]/.test(state.stopLabel))
    || (typeof state.takeoverLabel === 'string' && /[\u4e00-\u9fff]/.test(state.takeoverLabel));
  const rawRect = state.targetRect;
  const targetRect = rawRect
    && Number.isFinite(rawRect.x)
    && Number.isFinite(rawRect.y)
    && Number.isFinite(rawRect.width)
    && Number.isFinite(rawRect.height)
    && rawRect.width > 1
    && rawRect.height > 1
    ? {
        x: Math.round(rawRect.x),
        y: Math.round(rawRect.y),
        width: Math.round(rawRect.width),
        height: Math.round(rawRect.height),
      }
    : null;
  const defaultLabel = state.phase === 'needs_user'
    ? (isZh ? '等待你操作' : 'Waiting for you')
    : '';
  const showStop = Boolean(state.showStop);
  const showTakeover = Boolean(state.showTakeover);
  const payload = {
    hostId: AGENT_OVERLAY_HOST_ID,
    stopBinding: AGENT_OVERLAY_STOP_BINDING,
    stopEvent: AGENT_OVERLAY_STOP_EVENT,
    takeoverBinding: AGENT_OVERLAY_TAKEOVER_BINDING,
    takeoverEvent: AGENT_OVERLAY_TAKEOVER_EVENT,
    phase: state.phase,
    label: state.label ?? defaultLabel,
    x: typeof state.x === 'number' && Number.isFinite(state.x) ? Math.round(state.x) : null,
    y: typeof state.y === 'number' && Number.isFinite(state.y) ? Math.round(state.y) : null,
    targetRect,
    ripple: Boolean(state.ripple),
    showStop,
    showTakeover,
    showDock: showStop || showTakeover,
    stopLabel: state.stopLabel || (isZh ? '停止' : 'Stop'),
    takeoverLabel: state.takeoverLabel || (isZh ? '我来操作' : 'Take over'),
  };

  return `((cfg) => {
  try {
    const rootTarget = document.documentElement || document.body;
    if (!rootTarget) return false;
    let host = document.getElementById(cfg.hostId);

    if (cfg.phase === 'idle') {
      if (host) host.remove();
      return true;
    }

    if (!host) {
      host = document.createElement('div');
      host.id = cfg.hostId;
      host.setAttribute('aria-hidden', 'true');
      host.setAttribute('data-xopc-overlay', '1');
      host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;margin:0;padding:0;overflow:hidden;';

      const shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = [
        ':host { all: initial; --ag-accent: #3868EA; --ag-accent-hover: #2C5CD9; --ag-accent-rgb: 56, 104, 234; --ag-warn-rgb: 217, 119, 6; --ag-surface: rgba(255, 255, 255, 0.94); --ag-fg: #111827; --ag-edge: rgba(15, 23, 42, 0.12); --ag-shadow: 0 6px 20px rgba(15, 23, 42, 0.14), 0 1px 2px rgba(15, 23, 42, 0.06); --ag-danger: #DC2626; --ag-danger-soft: rgba(220, 38, 38, 0.12); --ag-warn-bg: rgba(254, 243, 199, 0.95); --ag-warn-fg: #92400E; }',
        '@media (prefers-color-scheme: dark) { :host { --ag-accent: #769AFF; --ag-accent-hover: #8CA9FF; --ag-accent-rgb: 118, 154, 255; --ag-warn-rgb: 245, 158, 11; --ag-surface: rgba(24, 27, 34, 0.92); --ag-fg: #F3F4F6; --ag-edge: rgba(255, 255, 255, 0.12); --ag-shadow: 0 8px 24px rgba(0, 0, 0, 0.45), 0 1px 2px rgba(0, 0, 0, 0.28); --ag-danger: #F87171; --ag-danger-soft: rgba(248, 113, 113, 0.16); --ag-warn-bg: rgba(66, 42, 10, 0.94); --ag-warn-fg: #FCD34D; } }',
        '@keyframes xopcRippleOut { 0% { transform: translate(-50%, -50%) scale(0.45); opacity: 0.85; } 100% { transform: translate(-50%, -50%) scale(1.65); opacity: 0; } }',
        '.frame { position: fixed; inset: 0; pointer-events: none; transition: box-shadow 200ms ease, opacity 200ms ease; }',
        '.frame[data-phase="thinking"] { box-shadow: inset 0 0 0 2px rgba(var(--ag-accent-rgb), 0.48), inset 0 0 14px rgba(var(--ag-accent-rgb), 0.10); }',
        '.frame[data-phase="acting"] { box-shadow: inset 0 0 0 2px rgba(var(--ag-accent-rgb), 0.68), inset 0 0 16px rgba(var(--ag-accent-rgb), 0.14); }',
        '.frame[data-phase="needs_user"] { box-shadow: inset 0 0 0 2px rgba(var(--ag-warn-rgb), 0.78), inset 0 0 18px rgba(var(--ag-warn-rgb), 0.16); }',
        '.target-box { position: fixed; left: 0; top: 0; box-sizing: border-box; border-radius: 8px; border: 1.5px solid var(--ag-accent); background: rgba(var(--ag-accent-rgb), 0.08); box-shadow: 0 0 0 2px rgba(var(--ag-accent-rgb), 0.14); pointer-events: none; opacity: 0; will-change: transform, width, height, opacity; transition: transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1), width 180ms cubic-bezier(0.2, 0.8, 0.2, 1), height 180ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 140ms ease, background-color 140ms ease; }',
        '.target-box[data-visible="1"] { opacity: 1; }',
        '.target-box[data-clicking="1"] { background: rgba(var(--ag-accent-rgb), 0.18); }',
        '.waiting-chip { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); display: none; align-items: center; gap: 6px; max-width: min(340px, calc(100vw - 32px)); padding: 4px 11px; border-radius: 9999px; background: var(--ag-warn-bg); color: var(--ag-warn-fg); border: 1px solid rgba(var(--ag-warn-rgb), 0.36); box-shadow: 0 4px 12px rgba(15, 23, 42, 0.10); backdrop-filter: blur(8px); font: 600 11.5px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; }',
        '.waiting-chip[data-visible="1"] { display: inline-flex; }',
        '.waiting-dot { width: 6px; height: 6px; border-radius: 9999px; background: rgb(var(--ag-warn-rgb)); flex-shrink: 0; }',
        '.cursor-wrap { position: fixed; left: 0; top: 0; pointer-events: none; will-change: transform, opacity; transition: transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 140ms ease; display: inline-flex; align-items: flex-start; }',
        '.cursor-wrap[data-hidden="1"] { opacity: 0; }',
        '.cursor-head { position: relative; display: inline-flex; transform-origin: 4px 4px; transition: transform 120ms ease-out; filter: drop-shadow(0 2px 5px rgba(15, 23, 42, 0.26)); }',
        '.cursor-wrap[data-clicking="1"] .cursor-head { transform: scale(0.88); }',
        '.pill { position: absolute; left: 18px; top: 14px; display: inline-flex; align-items: center; max-width: 200px; padding: 3px 9px; border-radius: 9999px; background: var(--ag-surface); color: var(--ag-fg); border: 1px solid var(--ag-edge); box-shadow: 0 3px 10px rgba(15, 23, 42, 0.12); font: 500 11px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; backdrop-filter: blur(8px); }',
        '.pill[data-empty="1"] { display: none; }',
        '.cursor-wrap[data-flip="1"] .pill { left: auto; right: 8px; top: 18px; }',
        '.stop-wrap { position: fixed; right: 14px; bottom: 14px; pointer-events: none; z-index: 2; max-width: calc(100vw - 28px); }',
        '.dock { pointer-events: auto; display: inline-flex; align-items: center; gap: 4px; padding: 4px; border-radius: 9999px; background: var(--ag-surface); border: 1px solid var(--ag-edge); box-shadow: var(--ag-shadow); backdrop-filter: blur(10px); font: 500 11.5px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: var(--ag-fg); }',
        '.dock-btn { pointer-events: auto; cursor: pointer; height: 24px; display: inline-flex; align-items: center; gap: 4px; padding: 0 9px; border-radius: 9999px; border: 1px solid transparent; font: 500 11.5px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; white-space: nowrap; transition: background-color 140ms ease, color 140ms ease, transform 120ms ease, opacity 140ms ease; }',
        '.dock-btn:active:not(:disabled) { transform: scale(0.97); }',
        '.dock-btn:disabled { opacity: 0.6; cursor: default; }',
        '.takeover-btn { background: var(--ag-accent); color: #FFFFFF; display: none; }',
        '.takeover-btn[data-visible="1"] { display: inline-flex; }',
        '.takeover-btn:hover:not(:disabled) { background: var(--ag-accent-hover); }',
        '.stop-btn { background: transparent; color: var(--ag-danger); display: inline-flex; }',
        '.stop-btn[data-visible="0"] { display: none; }',
        '.stop-btn:hover:not(:disabled) { background: var(--ag-danger-soft); }',
        '.stop-icon { width: 7px; height: 7px; border-radius: 1.5px; background: currentColor; flex-shrink: 0; }',
        '.ripple { position: fixed; width: 0; height: 0; pointer-events: none; }',
        '.ripple-ring { position: absolute; left: 0; top: 0; width: 28px; height: 28px; border-radius: 9999px; border: 1.5px solid var(--ag-accent); background: rgba(var(--ag-accent-rgb), 0.14); animation: xopcRippleOut 360ms cubic-bezier(0.16, 1, 0.3, 1) forwards; }',
        '@media (prefers-reduced-motion: reduce) { .frame, .ripple-ring { animation: none !important; } .cursor-wrap, .target-box, .cursor-head { transition-duration: 0.01ms !important; } }',
      ].join('\\n');

      const frame = document.createElement('div');
      frame.id = 'frame';
      frame.className = 'frame';

      const targetBox = document.createElement('div');
      targetBox.id = 'target-box';
      targetBox.className = 'target-box';

      const waitingChip = document.createElement('div');
      waitingChip.id = 'waiting-chip';
      waitingChip.className = 'waiting-chip';
      const waitingDot = document.createElement('span');
      waitingDot.className = 'waiting-dot';
      const waitingText = document.createElement('span');
      waitingText.id = 'waiting-text';
      waitingChip.appendChild(waitingDot);
      waitingChip.appendChild(waitingText);

      const cursorWrap = document.createElement('div');
      cursorWrap.id = 'cursor';
      cursorWrap.className = 'cursor-wrap';

      const cursorHead = document.createElement('div');
      cursorHead.className = 'cursor-head';

      const svgNs = 'http://www.w3.org/2000/svg';
      const pointerSvg = document.createElementNS(svgNs, 'svg');
      pointerSvg.setAttribute('width', '20');
      pointerSvg.setAttribute('height', '20');
      pointerSvg.setAttribute('viewBox', '0 0 24 24');
      pointerSvg.setAttribute('fill', 'none');
      const pointerPath = document.createElementNS(svgNs, 'path');
      pointerPath.setAttribute('d', 'M4.5 3.5L18.5 11.2L12.4 13.1L9.6 19.2L4.5 3.5Z');
      pointerPath.setAttribute('fill', 'var(--ag-accent)');
      pointerPath.setAttribute('stroke', '#ffffff');
      pointerPath.setAttribute('stroke-width', '1.8');
      pointerPath.setAttribute('stroke-linejoin', 'round');
      pointerSvg.appendChild(pointerPath);
      cursorHead.appendChild(pointerSvg);

      const pill = document.createElement('span');
      pill.id = 'pill';
      pill.className = 'pill';

      cursorWrap.appendChild(cursorHead);
      cursorWrap.appendChild(pill);

      const stopWrap = document.createElement('div');
      stopWrap.id = 'stop-wrap';
      stopWrap.className = 'stop-wrap';

      const dock = document.createElement('div');
      dock.id = 'dock';
      dock.className = 'dock';

      const takeoverBtn = document.createElement('button');
      takeoverBtn.id = 'takeover-btn';
      takeoverBtn.type = 'button';
      takeoverBtn.className = 'dock-btn takeover-btn';
      const takeoverText = document.createElement('span');
      takeoverText.id = 'takeover-text';
      takeoverBtn.appendChild(takeoverText);

      takeoverBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        takeoverBtn.disabled = true;
        const detail = { reason: 'user_takeover', at: Date.now() };
        try {
          const fn = globalThis[cfg.takeoverBinding];
          if (typeof fn === 'function') fn(JSON.stringify(detail));
        } catch {}
        try {
          window.dispatchEvent(new CustomEvent(cfg.takeoverEvent, { detail }));
        } catch {}
      }, true);

      const stopBtn = document.createElement('button');
      stopBtn.id = 'stop-btn';
      stopBtn.type = 'button';
      stopBtn.className = 'dock-btn stop-btn';
      const stopIcon = document.createElement('span');
      stopIcon.className = 'stop-icon';
      const stopText = document.createElement('span');
      stopText.id = 'stop-text';
      stopBtn.appendChild(stopIcon);
      stopBtn.appendChild(stopText);

      stopBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        stopBtn.disabled = true;
        stopText.textContent = '...';
        const detail = { reason: 'user_stop', at: Date.now() };
        try {
          const fn = globalThis[cfg.stopBinding];
          if (typeof fn === 'function') fn(JSON.stringify(detail));
        } catch {}
        try {
          window.dispatchEvent(new CustomEvent(cfg.stopEvent, { detail }));
        } catch {}
      }, true);

      dock.appendChild(takeoverBtn);
      dock.appendChild(stopBtn);
      stopWrap.appendChild(dock);

      shadow.appendChild(style);
      shadow.appendChild(frame);
      shadow.appendChild(targetBox);
      shadow.appendChild(waitingChip);
      shadow.appendChild(cursorWrap);
      shadow.appendChild(stopWrap);
      rootTarget.appendChild(host);
    }

    const shadow = host.shadowRoot;
    if (!shadow) return false;
    const frame = shadow.getElementById('frame');
    const targetBox = shadow.getElementById('target-box');
    const waitingChip = shadow.getElementById('waiting-chip');
    const waitingText = shadow.getElementById('waiting-text');
    const cursorWrap = shadow.getElementById('cursor');
    const pill = shadow.getElementById('pill');
    const stopWrap = shadow.getElementById('stop-wrap');
    const takeoverBtn = shadow.getElementById('takeover-btn');
    const takeoverText = shadow.getElementById('takeover-text');
    const stopBtn = shadow.getElementById('stop-btn');
    const stopText = shadow.getElementById('stop-text');

    if (frame) frame.setAttribute('data-phase', cfg.phase);
    if (pill) {
      pill.setAttribute('data-phase', cfg.phase);
      pill.textContent = cfg.label;
      pill.setAttribute('data-empty', cfg.label ? '0' : '1');
    }
    if (waitingChip && waitingText) {
      waitingChip.setAttribute('data-visible', cfg.phase === 'needs_user' ? '1' : '0');
      waitingText.textContent = cfg.label;
    }

    const clickSeq = cfg.ripple ? String((Number(host.dataset.clickSeq) || 0) + 1) : (host.dataset.clickSeq || '0');
    if (cfg.ripple) host.dataset.clickSeq = clickSeq;

    if (targetBox) {
      if (cfg.phase === 'acting' && cfg.targetRect) {
        targetBox.setAttribute('data-visible', '1');
        targetBox.setAttribute('data-clicking', cfg.ripple ? '1' : '0');
        targetBox.style.transform = 'translate3d(' + cfg.targetRect.x + 'px, ' + cfg.targetRect.y + 'px, 0)';
        targetBox.style.width = cfg.targetRect.width + 'px';
        targetBox.style.height = cfg.targetRect.height + 'px';
        if (cfg.ripple) {
          setTimeout(() => {
            if (targetBox.isConnected && host.dataset.clickSeq === clickSeq) {
              targetBox.setAttribute('data-clicking', '0');
            }
          }, 180);
        }
      } else {
        targetBox.setAttribute('data-visible', '0');
        targetBox.setAttribute('data-clicking', '0');
      }
    }

    const vw = Math.max(120, window.innerWidth || 800);
    const vh = Math.max(120, window.innerHeight || 600);
    const hasGroundedPoint = cfg.x !== null && cfg.y !== null;
    const groundedX = hasGroundedPoint
      ? cfg.x
      : cfg.targetRect
        ? Math.round(cfg.targetRect.x + cfg.targetRect.width / 2)
        : null;
    const groundedY = hasGroundedPoint
      ? cfg.y
      : cfg.targetRect
        ? Math.round(cfg.targetRect.y + cfg.targetRect.height / 2)
        : null;

    if (cursorWrap) {
      // Show pointer ONLY when acting on a concrete grounded target; never show a fake cursor while thinking or waiting.
      if (cfg.phase !== 'acting' || groundedX === null || groundedY === null) {
        cursorWrap.setAttribute('data-hidden', '1');
      } else {
        const clampedX = Math.max(10, Math.min(vw - 24, groundedX));
        const clampedY = Math.max(10, Math.min(vh - 54, groundedY));
        host.dataset.x = String(clampedX);
        host.dataset.y = String(clampedY);
        cursorWrap.setAttribute('data-hidden', '0');
        cursorWrap.setAttribute('data-flip', clampedX > vw * 0.56 ? '1' : '0');
        cursorWrap.style.transform = 'translate3d(' + clampedX + 'px, ' + clampedY + 'px, 0)';
        if (cfg.ripple) {
          cursorWrap.setAttribute('data-clicking', '1');
          setTimeout(() => {
            if (cursorWrap.isConnected && host.dataset.clickSeq === clickSeq) {
              cursorWrap.setAttribute('data-clicking', '0');
            }
          }, 180);
        }
      }
    }

    if (cfg.phase === 'acting' && cfg.ripple && groundedX !== null && groundedY !== null) {
      const ripple = document.createElement('div');
      ripple.className = 'ripple';
      ripple.style.left = groundedX + 'px';
      ripple.style.top = groundedY + 'px';
      const ring = document.createElement('span');
      ring.className = 'ripple-ring';
      ripple.appendChild(ring);
      shadow.appendChild(ripple);
      setTimeout(() => { if (ripple.isConnected) ripple.remove(); }, 400);
    }

    if (takeoverBtn && takeoverText) {
      takeoverBtn.setAttribute('data-visible', cfg.showTakeover ? '1' : '0');
      if (cfg.showTakeover) {
        takeoverBtn.disabled = false;
        takeoverText.textContent = cfg.takeoverLabel;
      }
    }
    if (stopWrap && stopBtn && stopText) {
      stopWrap.style.display = cfg.showDock ? 'block' : 'none';
      stopBtn.setAttribute('data-visible', cfg.showStop ? '1' : '0');
      if (cfg.showStop) {
        stopBtn.disabled = false;
        stopText.textContent = cfg.stopLabel;
      }
    }

    host.style.display = 'block';
    return true;
  } catch {
    return false;
  }
})(${JSON.stringify(payload)})`;
}

/**
 * Reads the viewport-relative bounding boxes of the floating dock buttons
 * (`#takeover-btn` and `#stop-btn`) from the Shadow DOM host so Electron
 * `before-mouse-event` readOnly hit-testing is pixel-exact across locales.
 */
export function buildAgentOverlayDockRectsScript(): string {
  return `(() => {
  try {
    const host = document.getElementById(${JSON.stringify(AGENT_OVERLAY_HOST_ID)});
    const shadow = host && host.shadowRoot;
    if (!shadow) return null;
    const stopWrap = shadow.getElementById('stop-wrap');
    if (!stopWrap || stopWrap.style.display === 'none') return null;
    const read = (id) => {
      const el = shadow.getElementById(id);
      if (!el || el.getAttribute('data-visible') === '0') return undefined;
      if (id === 'takeover-btn' && el.getAttribute('data-visible') !== '1') return undefined;
      const r = el.getBoundingClientRect();
      if (!r || r.width <= 0 || r.height <= 0) return undefined;
      return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
    };
    const takeover = read('takeover-btn');
    const stop = read('stop-btn');
    return takeover || stop ? { takeover, stop } : null;
  } catch {
    return null;
  }
})()`;
}

/**
 * Temporarily hides or restores the Agent Overlay (and any legacy overlays)
 * around screenshot capture so vision models never see the agent UI chrome.
 */
export function buildAgentOverlayVisibilityScript(visible: boolean): string {
  return `(() => {
  const display = ${visible ? "'block'" : "'none'"};
  for (const id of [${JSON.stringify(AGENT_OVERLAY_HOST_ID)}, 'xopc-managed-agent-pill', 'xopc-managed-action-ripple']) {
    const el = document.getElementById(id);
    if (el) el.style.display = display;
  }
  return true;
})()`;
}

/**
 * Builds an interactive DOM element picker script ("Inspect to Chat").
 * Hovering highlights the element under the cursor; clicking captures a concise
 * descriptor and delivers it via `AGENT_OVERLAY_PICK_BINDING` and
 * `AGENT_OVERLAY_PICK_EVENT`, then tears down automatically. Pressing Escape cancels.
 */
export function buildElementPickerScript(active: boolean): string {
  const cfg = {
    hostId: AGENT_PICKER_HOST_ID,
    overlayId: AGENT_OVERLAY_HOST_ID,
    pickBinding: AGENT_OVERLAY_PICK_BINDING,
    pickEvent: AGENT_OVERLAY_PICK_EVENT,
    active,
  };

  return `((cfg) => {
  try {
    const stateKey = '__xopcElementPickerCleanup';
    if (typeof globalThis[stateKey] === 'function') {
      globalThis[stateKey]();
      globalThis[stateKey] = null;
    }
    const existing = document.getElementById(cfg.hostId);
    if (existing) existing.remove();
    if (!cfg.active) return true;

    const rootTarget = document.documentElement || document.body;
    if (!rootTarget) return false;

    const host = document.createElement('div');
    host.id = cfg.hostId;
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;margin:0;padding:0;';
    const shadow = host.attachShadow({ mode: 'open' });

    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;display:none;box-sizing:border-box;border:2px solid #2563eb;background:rgba(37,99,235,0.12);border-radius:4px;pointer-events:none;transition:all 60ms ease;';
    const tag = document.createElement('div');
    tag.style.cssText = 'position:absolute;left:-2px;top:-22px;background:#1e293b;color:#f8fafc;padding:2px 7px;border-radius:4px;font:600 11px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 8px rgba(0,0,0,0.25);';
    box.appendChild(tag);
    shadow.appendChild(box);
    rootTarget.appendChild(host);

    const buildSelector = (el) => {
      if (el.id && /^[A-Za-z][\\w-]*$/.test(el.id)) return '#' + el.id;
      const testId = el.getAttribute && (el.getAttribute('data-testid') || el.getAttribute('data-test-id'));
      if (testId) return '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
      const parts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && parts.length < 4) {
        let part = cur.tagName.toLowerCase();
        if (cur.id && /^[A-Za-z][\\w-]*$/.test(cur.id)) {
          parts.unshift('#' + cur.id);
          break;
        }
        const parent = cur.parentElement;
        if (parent) {
          const sameTag = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
          if (sameTag.length > 1) {
            part += ':nth-of-type(' + (sameTag.indexOf(cur) + 1) + ')';
          }
        }
        parts.unshift(part);
        cur = parent;
      }
      return parts.join(' > ');
    };

    const describeEl = (el) => {
      const rect = el.getBoundingClientRect();
      const role = el.getAttribute('role') || undefined;
      const aria = el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || '';
      const rawText = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 240);
      return {
        tag: el.tagName.toLowerCase(),
        ...(role ? { role } : {}),
        ...(aria ? { name: aria.trim().slice(0, 160) } : {}),
        selector: buildSelector(el),
        ...(rawText ? { text: rawText } : {}),
        url: location.href,
        title: document.title || '',
        bounds: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
      };
    };

    let currentEl = null;
    const updateHighlight = (el) => {
      if (!el || el === host || el.id === cfg.overlayId || el.id === cfg.hostId) {
        box.style.display = 'none';
        currentEl = null;
        return;
      }
      currentEl = el;
      const r = el.getBoundingClientRect();
      box.style.display = 'block';
      box.style.left = Math.round(r.left) + 'px';
      box.style.top = Math.round(r.top) + 'px';
      box.style.width = Math.max(2, Math.round(r.width)) + 'px';
      box.style.height = Math.max(2, Math.round(r.height)) + 'px';
      const label = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.getAttribute('role') ? '[' + el.getAttribute('role') + ']' : '');
      tag.textContent = label;
      tag.style.top = r.top < 28 ? (Math.round(r.height) + 4) + 'px' : '-22px';
    };

    const onMove = (ev) => {
      const target = document.elementFromPoint(ev.clientX, ev.clientY);
      updateHighlight(target);
    };

    const deliver = (payload) => {
      cleanup();
      try {
        const fn = globalThis[cfg.pickBinding];
        if (typeof fn === 'function') fn(JSON.stringify(payload));
      } catch {}
      try {
        window.dispatchEvent(new CustomEvent(cfg.pickEvent, { detail: payload }));
      } catch {}
    };

    const onClick = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      const target = currentEl || document.elementFromPoint(ev.clientX, ev.clientY);
      if (!target || target === host) {
        deliver(null);
        return;
      }
      deliver(describeEl(target));
    };

    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        deliver(null);
      }
    };

    const prevCursor = document.documentElement.style.cursor;
    document.documentElement.style.cursor = 'crosshair';

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('keydown', onKeyDown, true);
      document.documentElement.style.cursor = prevCursor;
      if (host.isConnected) host.remove();
      globalThis[stateKey] = null;
    };

    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('keydown', onKeyDown, true);
    globalThis[stateKey] = cleanup;
    return true;
  } catch {
    return false;
  }
})(${JSON.stringify(cfg)})`;
}
