// Self-contained zero-dependency bridge implementing @xopcai/extension-ui-sdk wire protocol
// across Web iframe (postMessage) and Mobile WebView (window.__XOPC_NATIVE_BRIDGE__).
export function createBridge() {
  let extensionId = '';
  let reqCounter = 0;
  const pending = new Map();
  const listeners = new Map();
  const fallbackStore = new Map();
  let resolveReady;
  const ready = new Promise((r) => { resolveReady = r; });

  function getNative() {
    const n = window.__XOPC_NATIVE_BRIDGE__;
    return n && typeof n.postMessage === 'function' ? n : null;
  }

  function hasHost() {
    return Boolean(getNative()) || (window.parent && window.parent !== window);
  }

  function applyEnv(env) {
    if (!env || !document.documentElement) return;
    const root = document.documentElement;
    if (env.platform) root.dataset.xopcPlatform = env.platform;
    if (env.surface) root.dataset.xopcSurface = env.surface;
    if (env.connectivity) root.dataset.xopcConnectivity = env.connectivity;
    if (env.safeArea) {
      root.style.setProperty('--xopc-safe-top', `${Math.max(0, env.safeArea.top || 0)}px`);
      root.style.setProperty('--xopc-safe-bottom', `${Math.max(0, env.safeArea.bottom || 0)}px`);
    }
    if (typeof env.tabBarInset === 'number') {
      root.style.setProperty('--xopc-tabbar-inset', `${Math.max(0, env.tabBarInset)}px`);
    }
  }

  function applyTheme(theme) {
    if (!theme || !theme.tokens || !document.documentElement) return;
    for (const [k, v] of Object.entries(theme.tokens)) {
      if (typeof v === 'string') document.documentElement.style.setProperty(k, v);
    }
  }

  function handleIncoming(msg) {
    if (!msg || typeof msg !== 'object' || msg.source !== 'xopc-host') return;
    if (msg.type === 'init') {
      extensionId = msg.extensionId || '';
      applyEnv(msg.environment);
      applyTheme(msg.theme);
      resolveReady(msg);
      return;
    }
    if (msg.type === 'response' && msg.requestId && pending.has(msg.requestId)) {
      const entry = pending.get(msg.requestId);
      pending.delete(msg.requestId);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new Error(msg.error.message || 'Host request failed'));
      else entry.resolve(msg.result);
      return;
    }
    if (msg.type === 'event' && msg.event) {
      if (msg.event === 'environment.changed') applyEnv(msg.data);
      if (msg.event === 'theme.changed') applyTheme(msg.data);
      const handlers = listeners.get(msg.event);
      if (handlers) for (const fn of handlers) fn(msg.data);
    }
  }

  window.addEventListener('message', (e) => handleIncoming(e.data));
  window.addEventListener('xopc-native-host-message', (e) => handleIncoming(e.detail));

  function post(msg) {
    const native = getNative();
    if (native) {
      native.postMessage(JSON.stringify(msg));
    } else if (window.parent && window.parent !== window) {
      window.parent.postMessage(msg, '*');
    }
  }

  if (hasHost()) {
    post({ source: 'xopc-extension', extensionId: '', type: 'event', event: 'ui.connect' });
    setTimeout(() => resolveReady({ fallback: true }), 1500);
  } else {
    resolveReady({ fallback: true });
  }

  function request(method, params) {
    if (!hasHost()) return Promise.reject(new Error('standalone'));
    return new Promise((resolve, reject) => {
      const requestId = `req_${++reqCounter}_${Date.now()}`;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error(`Timeout: ${method}`));
      }, 10000);
      pending.set(requestId, { resolve, reject, timer });
      post({ source: 'xopc-extension', extensionId, type: 'request', requestId, method, params });
    });
  }

  function colMap(collection) {
    if (!fallbackStore.has(collection)) fallbackStore.set(collection, new Map());
    return fallbackStore.get(collection);
  }

  return {
    ready,
    async listRecords(collection) {
      try {
        return await request('records.list', { collection });
      } catch {
        return { collection, records: [...colMap(collection).values()], cursorMs: Date.now() };
      }
    },
    async upsertRecord(collection, input) {
      try {
        return await request('records.upsert', { collection, ...input });
      } catch {
        const recordId = input.recordId || `rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const prev = colMap(collection).get(recordId);
        const rec = {
          extensionId: extensionId || 'standalone',
          collection,
          recordId,
          data: input.data,
          version: (prev?.version || 0) + 1,
          updatedAtMs: Date.now(),
          updatedBy: 'user',
        };
        colMap(collection).set(recordId, rec);
        return { record: rec, deduplicated: false };
      }
    },
    async deleteRecord(collection, recordId) {
      try {
        return await request('records.delete', { collection, recordId });
      } catch {
        colMap(collection).delete(recordId);
        return { record: null, deduplicated: false };
      }
    },
    onRecordsDelta(collection, handler) {
      const event = `records.delta.${collection}`;
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(handler);
      return () => listeners.get(event)?.delete(handler);
    },
  };
}
