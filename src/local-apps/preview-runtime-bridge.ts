import { createHash } from 'node:crypto';

import type { LocalAppAcceptanceConfig } from './acceptance.js';
import { encodeLocalAppAcceptanceConfig } from './acceptance.js';

export const LOCAL_APP_RUNTIME_BRIDGE_SCRIPT = `(() => {
  let hostPort = null;
  let runId = '';
  let started = false;
  const hosted = new URLSearchParams(location.search).get('xopcHostRun') === '1';
  const latest = new Map();
  const send = (type, detail) => {
    const message = { source: 'xopc-local-app-preview', version: 1, type, detail, ...(runId ? { runId } : {}) };
    latest.set(type, message);
    hostPort?.postMessage(message);
  };
  let inspectActive = false;
  let inspectOverlay = null;
  const ensureInspectOverlay = () => {
    if (inspectOverlay || !document.body) return inspectOverlay;
    const el = document.createElement('div');
    el.setAttribute('data-xopc-inspect-overlay', '1');
    el.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #2563eb;background:rgba(37,99,235,0.12);border-radius:6px;display:none;transition:all 60ms ease;';
    document.body.appendChild(el);
    inspectOverlay = el;
    return el;
  };
  const hideInspectOverlay = () => { if (inspectOverlay) inspectOverlay.style.display = 'none'; };
  const describeElement = (el) => {
    const testId = el.getAttribute('data-xopc-test-id') || '';
    const parts = [];
    let cur = el;
    for (let depth = 0; cur && cur instanceof Element && cur !== document.body && depth < 3; depth++) {
      let seg = cur.tagName.toLowerCase();
      if (cur.id) { seg += '#' + cur.id; parts.unshift(seg); break; }
      const tid = cur.getAttribute('data-xopc-test-id');
      if (tid) { seg += '[data-xopc-test-id="' + tid + '"]'; parts.unshift(seg); break; }
      const cls = typeof cur.className === 'string' ? cur.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2) : [];
      if (cls.length) seg += '.' + cls.join('.');
      parts.unshift(seg);
      cur = cur.parentElement;
    }
    const rect = el.getBoundingClientRect();
    return {
      selector: parts.join(' > ') || el.tagName.toLowerCase(),
      tag: el.tagName.toLowerCase(),
      testId: testId || undefined,
      textPreview: text(el.textContent || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().replace(/\\s+/g, ' ').slice(0, 80),
      rect: { top: Math.round(rect.top), left: Math.round(rect.left), width: Math.round(rect.width), height: Math.round(rect.height) },
    };
  };
  addEventListener('pointermove', (event) => {
    if (!inspectActive) return;
    const node = event.target instanceof Element ? event.target : null;
    if (!node || node === inspectOverlay || node === document.documentElement || node === document.body) { hideInspectOverlay(); return; }
    const box = ensureInspectOverlay();
    if (!box) return;
    const rect = node.getBoundingClientRect();
    box.style.display = 'block';
    box.style.top = rect.top + 'px';
    box.style.left = rect.left + 'px';
    box.style.width = rect.width + 'px';
    box.style.height = rect.height + 'px';
  }, true);
  addEventListener('click', (event) => {
    if (!inspectActive) return;
    const node = event.target instanceof Element ? event.target : null;
    if (!node || node === inspectOverlay) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    send('element_picked', describeElement(node));
  }, true);
  const connect = (event) => {
    const message = event.data;
    if (event.source !== parent || message?.source !== 'xopc-local-app-host' || message?.version !== 1 || message?.type !== 'connect' || !event.ports[0]) return;
    event.stopImmediatePropagation();
    hostPort?.close();
    hostPort = event.ports[0];
    hostPort.onmessage = (event) => {
      if (event.data?.type === 'tick') checkWaiters();
      if (event.data?.type === 'inspect_mode') {
        inspectActive = Boolean(event.data.enabled);
        if (!inspectActive) hideInspectOverlay();
      }
      if (event.data?.type === 'run' && typeof event.data.runId === 'string' && !started) {
        started = true; runId = event.data.runId;
        void runCriteria().then(runAcceptance);
      }
    };
    hostPort.start();
    for (const message of latest.values()) hostPort.postMessage(message);
  };
  addEventListener('message', connect, true);
  const text = (value) => String(value ?? '').slice(0, 500);
  let runtimeFailure = '';
  const visible = (element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0 || rect.width <= 0 || rect.height <= 0) return false;
    for (let cur = element.parentElement; cur && cur !== document.documentElement; cur = cur.parentElement) {
      if (cur.hasAttribute('hidden')) return false;
      const parentStyle = getComputedStyle(cur);
      if (parentStyle.display === 'none' || parentStyle.visibility === 'hidden' || Number(parentStyle.opacity) === 0) return false;
    }
    return true;
  };
  const isInertOrDisabled = (element) => {
    if (element.disabled || element.getAttribute('aria-disabled') === 'true') return true;
    try { if (element.matches(':disabled')) return true; } catch {}
    if (element.closest('[inert], [hidden]')) return true;
    try {
      const modal = document.querySelector('dialog:modal');
      if (modal && !modal.contains(element)) return true;
    } catch {}
    return false;
  };
  const isSemanticallyFocusable = (element) => {
    if (element.hasAttribute('tabindex')) {
      const parsed = Number.parseInt(element.getAttribute('tabindex') || '', 10);
      return Number.isFinite(parsed) && parsed >= 0;
    }
    const tag = element.tagName;
    if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'SUMMARY') return true;
    if (tag === 'INPUT') return (element.getAttribute('type') || '').toLowerCase() !== 'hidden';
    if (tag === 'A' || tag === 'AREA') return element.hasAttribute('href');
    if (element.isContentEditable) return true;
    const editable = element.getAttribute('contenteditable');
    return editable === '' || editable === 'true';
  };
  const describeControl = (element) => {
    const info = describeElement(element);
    const role = element.getAttribute('role');
    const roleSuffix = role ? ' role="' + role + '"' : '';
    const textSuffix = info.textPreview ? ' "' + info.textPreview.slice(0, 40) + '"' : '';
    return ('<' + info.selector + roleSuffix + '>' + textSuffix).slice(0, 140);
  };
  const canFrameReceiveProgrammaticFocus = () => {
    if (!document.body) return false;
    const probe = document.createElement('button');
    probe.type = 'button';
    probe.setAttribute('data-xopc-focus-probe', '1');
    probe.setAttribute('aria-hidden', 'true');
    probe.textContent = 'probe';
    probe.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;border:0;padding:0;';
    document.body.appendChild(probe);
    try {
      probe.focus({ preventScroll: true });
      return document.activeElement === probe;
    } catch {
      return false;
    } finally {
      probe.remove();
    }
  };
  const accessibleName = (element) => {
    const labelledBy = text(element.getAttribute('aria-labelledby'));
    const labelledText = labelledBy.split(/\\s+/).map((id) => document.getElementById(id)?.textContent).filter(Boolean).join(' ');
    return text(element.getAttribute('aria-label') || labelledText || element.labels?.[0]?.textContent || element.textContent || element.getAttribute('alt') || element.getAttribute('title') || element.getAttribute('placeholder') || element.getAttribute('name')).trim();
  };
  const target = (id) => Array.from(document.querySelectorAll('[data-xopc-test-id]'))
    .find((element) => element.getAttribute('data-xopc-test-id') === id);
  const waiters = new Set();
  let deadline = 0;
  const checkWaiters = () => {
    for (const waiter of Array.from(waiters)) {
      try {
        if (runtimeFailure) throw new Error(runtimeFailure);
        const result = waiter.check();
        if (result) { waiters.delete(waiter); waiter.resolve(result); }
        else if (Date.now() >= deadline) { waiters.delete(waiter); waiter.reject(new Error(waiter.message)); }
      } catch (error) { waiters.delete(waiter); waiter.reject(error); }
    }
  };
  new MutationObserver(checkWaiters).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const waitFor = (check, message) => new Promise((resolve, reject) => {
    const waiter = { check, message, resolve, reject };
    waiters.add(waiter); checkWaiters();
    const poll = () => { if (!waiters.has(waiter)) return; checkWaiters(); setTimeout(poll, 25); };
    setTimeout(poll, 25);
  });
  const control = (id) => {
    const element = target(id);
    return element instanceof HTMLElement && visible(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true' ? element : null;
  };
  const readCriteria = () => {
    const encoded = document.querySelector('meta[name="xopc-local-app-acceptance"]')?.content;
    if (!encoded) return { schemaVersion: 1, scenarios: [] };
    const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  };
  addEventListener('error', (event) => {
    runtimeFailure = text(event.message || 'A preview resource failed to load');
    send('error', {
      kind: 'script_error',
      message: runtimeFailure,
      filename: text(event.filename),
      line: Number(event.lineno) || undefined,
      column: Number(event.colno) || undefined,
    });
  }, true);
  addEventListener('unhandledrejection', (event) => {
    runtimeFailure = text(event.reason instanceof Error ? event.reason.message : event.reason);
    send('error', { kind: 'unhandled_rejection', message: runtimeFailure });
  });
  const runAcceptance = () => {
    const checks = [];
    const bodyReady = Boolean(document.body);
    checks.push({ id: 'document', status: bodyReady ? 'passed' : 'failed', message: bodyReady ? 'Preview document loaded' : 'Preview document has no body' });
    const contentNodes = bodyReady ? Array.from(document.body.querySelectorAll('*')).slice(0, 300) : [];
    const hasVisibleContent = contentNodes.some((element) => visible(element) && (text(element.textContent).trim() || /^(IMG|SVG|CANVAS|VIDEO)$/.test(element.tagName)));
    checks.push({ id: 'content', status: hasVisibleContent ? 'passed' : 'failed', message: hasVisibleContent ? 'Visible content rendered' : 'No visible content was rendered' });
    const controls = bodyReady
      ? Array.from(document.body.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [tabindex]:not([tabindex="-1"])'))
        .filter((element) => !element.hasAttribute('data-xopc-inspect-overlay') && !element.hasAttribute('data-xopc-focus-probe') && visible(element) && !isInertOrDisabled(element))
      : [];
    const unnamed = controls.filter((element) => !accessibleName(element));
    const unfocusable = controls.filter((element) => !isSemanticallyFocusable(element));
    let interactionStatus = controls.length ? 'passed' : 'skipped';
    let interactionMessage = controls.length ? controls.length + ' interactive control(s) are discoverable' : 'No interactive controls to exercise';
    if (unnamed.length) {
      interactionStatus = 'failed';
      interactionMessage = text(unnamed.length + ' interactive control(s) need an accessible name (first: ' + describeControl(unnamed[0]) + ')');
    } else if (unfocusable.length) {
      interactionStatus = 'failed';
      interactionMessage = text(unfocusable.length + ' interactive control(s) are not keyboard-focusable (first: ' + describeControl(unfocusable[0]) + '; use <button type="button"> or add tabindex="0")');
    } else if (controls.length) {
      const previous = document.activeElement;
      const candidate = controls[0];
      candidate.focus({ preventScroll: true });
      if (document.activeElement !== candidate) {
        const activeAfter = document.activeElement instanceof Element ? describeElement(document.activeElement).selector : 'none';
        if (canFrameReceiveProgrammaticFocus()) {
          interactionStatus = 'failed';
          interactionMessage = text('Interactive control ' + describeControl(candidate) + ' could not receive focus (activeElement remained ' + activeAfter + ')');
        } else {
          interactionStatus = 'passed';
          interactionMessage = text(controls.length + ' interactive control(s) are discoverable and keyboard-focusable (runtime focus deferred by frame policy)');
        }
      }
      if (previous && previous !== document.body && typeof previous.focus === 'function') previous.focus({ preventScroll: true });
      else if (document.activeElement === candidate) candidate.blur();
    }
    checks.push({ id: 'interaction', status: interactionStatus, message: interactionMessage });
    const mobileCheckRequested = new URLSearchParams(location.search).get('xopcMobileCheck') === '1' || window.innerWidth <= 430;
    if (mobileCheckRequested && bodyReady) {
      const overflowPx = Math.round(document.documentElement.scrollWidth - window.innerWidth);
      const smallControls = controls.filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width < 36 || rect.height < 36;
      });
      if (overflowPx > 2) {
        checks.push({
          id: 'mobile_viewport',
          status: 'failed',
          message: 'Mobile viewport overflows horizontally by ' + overflowPx + 'px at ' + window.innerWidth + 'px width',
        });
      } else if (smallControls.length > 0) {
        checks.push({
          id: 'mobile_viewport',
          status: 'failed',
          message: text(smallControls.length + ' interactive control(s) are smaller than the 36px minimum mobile touch target (first: ' + describeControl(smallControls[0]) + ')'),
        });
      } else {
        checks.push({
          id: 'mobile_viewport',
          status: 'passed',
          message: 'Mobile viewport (' + window.innerWidth + 'px) passed overflow and touch-target checks',
        });
      }
    }
    send('acceptance', {
      status: checks.some((check) => check.status === 'failed') ? 'failed' : 'passed',
      checks,
      interactiveCount: controls.length,
    });
  };
  const runCriteria = async () => {
    const params = new URLSearchParams(location.search);
    if (params.get('xopcAcceptance') !== '1') return;
    let config;
    try {
      config = readCriteria();
    } catch (error) {
      send('criteria', { status: 'failed', scenarioCount: 0, scenarios: [{ id: 'config', name: 'Acceptance config', status: 'failed', message: text(error instanceof Error ? error.message : error) }] });
      return;
    }
    const requestedScenario = params.get('xopcScenario');
    const selectedScenarios = requestedScenario
      ? (config.scenarios || []).filter((scenario) => scenario.id === requestedScenario)
      : config.scenarios || [];
    if (requestedScenario && !selectedScenarios.length) {
      send('criteria', { status: 'failed', scenarioCount: 1, scenarios: [{ id: requestedScenario, name: requestedScenario, status: 'failed', message: 'Requested scenario was not found' }] });
      return;
    }
    const scenarios = [];
    for (const scenario of selectedScenarios) {
      deadline = Date.now() + 8000;
      let failure = '';
      for (let index = 0; index < scenario.steps.length; index += 1) {
        const step = scenario.steps[index];
        try {
          if (step.action === 'click') {
            const element = await waitFor(() => control(step.target), 'Target "' + step.target + '" was not ready');
            element.click();
          } else if (step.action === 'fill') {
            const element = await waitFor(() => control(step.target), 'Target "' + step.target + '" was not ready');
            if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)) throw new Error('Target "' + step.target + '" cannot be filled');
            const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
            if (setter) setter.call(element, step.value);
            else element.value = step.value;
            element.dispatchEvent(new Event('input', { bubbles: true }));
            element.dispatchEvent(new Event('change', { bubbles: true }));
          } else if (step.assert === 'text_visible') {
            await waitFor(() => Array.from(document.body.querySelectorAll('*')).some((element) => visible(element) && text(element.textContent).includes(step.text)), 'Visible text was not found: "' + step.text + '"');
          } else if (step.assert === 'element_exists') {
            await waitFor(() => target(step.target), 'Target "' + step.target + '" was not found');
          } else if (step.assert === 'value_equals') {
            await waitFor(() => { const element = target(step.target); return element && 'value' in element && element.value === step.value; }, 'Target "' + step.target + '" does not have the expected value');
          }
          if (runtimeFailure) throw new Error(runtimeFailure);
        } catch (error) {
          failure = 'Step ' + (index + 1) + ': ' + text(error instanceof Error ? error.message : error);
          break;
        }
      }
      scenarios.push({ id: scenario.id, name: scenario.name, status: failure ? 'failed' : 'passed', message: failure || 'Scenario passed' });
    }
    send('criteria', {
      status: scenarios.some((scenario) => scenario.status === 'failed') ? 'failed' : 'passed',
      scenarioCount: scenarios.length,
      scenarios,
    });
  };
  const loaded = () => {
    send('ready', { readyState: document.readyState });
    // Defer past all load listeners. Hosted runs start only after the SDK/data bridge is ready.
    if (!hosted) setTimeout(() => { if (started) return; started = true; void runCriteria().then(runAcceptance); }, 0);
  };
  if (document.readyState === 'complete') queueMicrotask(loaded);
  else addEventListener('load', loaded, { once: true });
})();`;

export const LOCAL_APP_RUNTIME_BRIDGE_HASH = createHash('sha256')
  .update(LOCAL_APP_RUNTIME_BRIDGE_SCRIPT)
  .digest('base64');

export function injectLocalAppRuntimeBridge(
  html: string,
  acceptance?: LocalAppAcceptanceConfig,
): string {
  const meta = acceptance
    ? `<meta name="xopc-local-app-acceptance" content="${encodeLocalAppAcceptanceConfig(acceptance)}">`
    : '';
  const script = `<script data-xopc-runtime-bridge>${LOCAL_APP_RUNTIME_BRIDGE_SCRIPT}</script>`;
  const additions = [meta, script].filter(Boolean).join('\n');
  if (/<head(?:\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}\n${additions}`);
  }
  return `${additions}\n${html}`;
}
