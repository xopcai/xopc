/**
 * Shared in-page Agent Overlay & Element Picker script builders.
 *
 * Rendered inside a Shadow DOM host so page stylesheets cannot break layout
 * and the overlay works identically in both Electron `WebContentsView` and
 * Chrome Extension tabs.
 */

export const AGENT_OVERLAY_HOST_ID = 'xopc-agent-overlay-host';
export const AGENT_PICKER_HOST_ID = 'xopc-element-picker-host';

/** CDP `Runtime.addBinding` name invoked when the user clicks the in-page Stop pill. */
export const AGENT_OVERLAY_STOP_BINDING = '__xopcAgentOverlayStop';

/** CDP `Runtime.addBinding` name invoked when the user picks an element with the inspector. */
export const AGENT_OVERLAY_PICK_BINDING = '__xopcAgentOverlayPick';

/** DOM CustomEvent dispatched alongside the CDP binding as a content-script fallback. */
export const AGENT_OVERLAY_STOP_EVENT = 'xopc:agent-overlay-stop';
export const AGENT_OVERLAY_PICK_EVENT = 'xopc:agent-overlay-pick';

export type AgentOverlayPhase = 'idle' | 'thinking' | 'acting' | 'needs_user';

export interface AgentOverlayState {
  phase: AgentOverlayPhase;
  /** Short human-readable status text shown inside the cursor pill (e.g. "Thinking...", "Clicking Submit"). */
  label?: string;
  /** Optional viewport-relative cursor X coordinate in CSS pixels. */
  x?: number;
  /** Optional viewport-relative cursor Y coordinate in CSS pixels. */
  y?: number;
  /** When true, emits a crisp click ripple at `(x, y)` on update. */
  ripple?: boolean;
  /** Whether to render the floating bottom-center Stop button (default true for thinking/acting). */
  showStop?: boolean;
  /** Label for the Stop button (defaults to "Stop"). */
  stopLabel?: string;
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
 * Antigravity-style Agent Overlay (viewport glow frame, spring-animated AI
 * cursor with status pill, optional click ripple, and interactive Stop pill).
 */
export function buildAgentOverlayScript(state: AgentOverlayState): string {
  const payload = {
    hostId: AGENT_OVERLAY_HOST_ID,
    stopBinding: AGENT_OVERLAY_STOP_BINDING,
    stopEvent: AGENT_OVERLAY_STOP_EVENT,
    phase: state.phase,
    label: state.label ?? (state.phase === 'thinking' ? 'Thinking...' : state.phase === 'needs_user' ? 'Waiting for you' : 'Working...'),
    x: typeof state.x === 'number' && Number.isFinite(state.x) ? Math.round(state.x) : null,
    y: typeof state.y === 'number' && Number.isFinite(state.y) ? Math.round(state.y) : null,
    ripple: Boolean(state.ripple),
    showStop: state.showStop ?? (state.phase === 'thinking' || state.phase === 'acting'),
    stopLabel: state.stopLabel || 'Stop',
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
        ':host { all: initial; }',
        '@keyframes xopcGlowPulse { 0%, 100% { opacity: 0.72; } 50% { opacity: 1; } }',
        '@keyframes xopcSparkleSpin { 0%, 100% { transform: scale(1) rotate(0deg); opacity: 0.88; } 50% { transform: scale(1.14) rotate(12deg); opacity: 1; } }',
        '@keyframes xopcRippleOut { 0% { transform: translate(-50%, -50%) scale(0.42); opacity: 0.92; } 100% { transform: translate(-50%, -50%) scale(1.9); opacity: 0; } }',
        '.frame { position: fixed; inset: 0; pointer-events: none; transition: box-shadow 220ms ease, opacity 220ms ease; }',
        '.frame[data-phase="thinking"] { box-shadow: inset 0 0 0 2px rgba(59, 130, 246, 0.52), inset 0 0 26px rgba(59, 130, 246, 0.16); animation: xopcGlowPulse 2.4s ease-in-out infinite; }',
        '.frame[data-phase="acting"] { box-shadow: inset 0 0 0 2px rgba(59, 130, 246, 0.72), inset 0 0 22px rgba(59, 130, 246, 0.22); }',
        '.frame[data-phase="needs_user"] { box-shadow: inset 0 0 0 2px rgba(245, 158, 11, 0.7), inset 0 0 20px rgba(245, 158, 11, 0.16); }',
        '.cursor-wrap { position: fixed; left: 0; top: 0; pointer-events: none; will-change: transform, opacity; transition: transform 280ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease; display: flex; align-items: center; gap: 6px; }',
        '.cursor-wrap[data-hidden="1"] { opacity: 0; }',
        '.spark { width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center; filter: drop-shadow(0 2px 5px rgba(15, 23, 42, 0.32)); }',
        '.spark[data-anim="1"] { animation: xopcSparkleSpin 1.8s ease-in-out infinite; }',
        '.pill { display: inline-flex; align-items: center; gap: 6px; max-width: 240px; padding: 5px 12px; border-radius: 9999px; background: rgba(255, 255, 255, 0.94); color: #0f172a; border: 1px solid rgba(15, 23, 42, 0.1); box-shadow: 0 6px 20px rgba(15, 23, 42, 0.22), 0 1px 2px rgba(15, 23, 42, 0.12); font: 500 12px/1.25 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; backdrop-filter: blur(8px); }',
        '.pill[data-phase="needs_user"] { background: rgba(254, 243, 199, 0.96); color: #92400e; border-color: rgba(245, 158, 11, 0.35); }',
        '.stop-wrap { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); pointer-events: none; z-index: 2; }',
        '.stop-btn { pointer-events: auto; cursor: pointer; display: inline-flex; align-items: center; gap: 7px; padding: 8px 16px; border-radius: 9999px; border: 1px solid rgba(255, 255, 255, 0.18); background: rgba(217, 74, 70, 0.94); color: #ffffff; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.35), 0 1px 3px rgba(0, 0, 0, 0.2); font: 600 13px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; letter-spacing: 0.01em; backdrop-filter: blur(8px); transition: transform 140ms ease, background-color 140ms ease, opacity 140ms ease; }',
        '.stop-btn:hover { background: rgba(220, 38, 38, 0.98); transform: scale(1.03); }',
        '.stop-btn:active { transform: scale(0.97); }',
        '.stop-btn:disabled { opacity: 0.72; cursor: default; }',
        '.stop-icon { width: 10px; height: 10px; border-radius: 2px; background: #ffffff; flex-shrink: 0; }',
        '.ripple { position: fixed; width: 26px; height: 26px; border-radius: 9999px; border: 2px solid #3b82f6; background: rgba(59, 130, 246, 0.18); box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.72); pointer-events: none; animation: xopcRippleOut 440ms cubic-bezier(0.22, 1, 0.36, 1) forwards; }',
      ].join('\\n');

      const frame = document.createElement('div');
      frame.id = 'frame';
      frame.className = 'frame';

      const cursorWrap = document.createElement('div');
      cursorWrap.id = 'cursor';
      cursorWrap.className = 'cursor-wrap';

      const spark = document.createElement('span');
      spark.id = 'spark';
      spark.className = 'spark';
      const svgNs = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNs, 'svg');
      svg.setAttribute('width', '16');
      svg.setAttribute('height', '16');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      const path = document.createElementNS(svgNs, 'path');
      path.setAttribute('d', 'M12 2L14.6 9.4L22 12L14.6 14.6L12 22L9.4 14.6L2 12L9.4 9.4L12 2Z');
      path.setAttribute('fill', '#60a5fa');
      path.setAttribute('stroke', '#1e293b');
      path.setAttribute('stroke-width', '1.2');
      path.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(path);
      spark.appendChild(svg);

      const pill = document.createElement('span');
      pill.id = 'pill';
      pill.className = 'pill';

      cursorWrap.appendChild(spark);
      cursorWrap.appendChild(pill);

      const stopWrap = document.createElement('div');
      stopWrap.id = 'stop-wrap';
      stopWrap.className = 'stop-wrap';

      const stopBtn = document.createElement('button');
      stopBtn.id = 'stop-btn';
      stopBtn.type = 'button';
      stopBtn.className = 'stop-btn';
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

      stopWrap.appendChild(stopBtn);
      shadow.appendChild(style);
      shadow.appendChild(frame);
      shadow.appendChild(cursorWrap);
      shadow.appendChild(stopWrap);
      rootTarget.appendChild(host);
    }

    const shadow = host.shadowRoot;
    if (!shadow) return false;
    const frame = shadow.getElementById('frame');
    const cursorWrap = shadow.getElementById('cursor');
    const spark = shadow.getElementById('spark');
    const pill = shadow.getElementById('pill');
    const stopWrap = shadow.getElementById('stop-wrap');
    const stopBtn = shadow.getElementById('stop-btn');
    const stopText = shadow.getElementById('stop-text');

    if (frame) frame.setAttribute('data-phase', cfg.phase);
    if (pill) {
      pill.setAttribute('data-phase', cfg.phase);
      pill.textContent = cfg.label;
    }
    if (spark) {
      spark.setAttribute('data-anim', cfg.phase === 'thinking' ? '1' : '0');
    }

    const vw = Math.max(120, window.innerWidth || 800);
    const vh = Math.max(120, window.innerHeight || 600);
    const prevX = Number(host.dataset.x);
    const prevY = Number(host.dataset.y);
    let targetX = cfg.x !== null ? cfg.x : (Number.isFinite(prevX) && prevX > 0 ? prevX : Math.round(vw * 0.48));
    let targetY = cfg.y !== null ? cfg.y : (Number.isFinite(prevY) && prevY > 0 ? prevY : Math.round(vh * 0.42));
    // Keep the pill comfortably inside the viewport so it never clips off-screen.
    const clampedX = Math.max(14, Math.min(vw - 170, targetX));
    const clampedY = Math.max(14, Math.min(vh - 76, targetY));
    host.dataset.x = String(clampedX);
    host.dataset.y = String(clampedY);

    if (cursorWrap) {
      if (cfg.phase === 'needs_user') {
        cursorWrap.setAttribute('data-hidden', '1');
      } else {
        cursorWrap.setAttribute('data-hidden', '0');
        cursorWrap.style.transform = 'translate3d(' + clampedX + 'px, ' + clampedY + 'px, 0)';
      }
    }

    if (cfg.ripple && cfg.x !== null && cfg.y !== null) {
      const ripple = document.createElement('div');
      ripple.className = 'ripple';
      ripple.style.left = cfg.x + 'px';
      ripple.style.top = cfg.y + 'px';
      shadow.appendChild(ripple);
      setTimeout(() => { if (ripple.isConnected) ripple.remove(); }, 480);
    }

    if (stopWrap && stopBtn && stopText) {
      stopWrap.style.display = cfg.showStop ? 'block' : 'none';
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
