import { sanitizeNetworkBody } from './network.js';

export interface WebMcpToolAnnotations {
  readOnlyHint?: boolean;
  consequentialHint?: boolean;
  destructiveHint?: boolean;
  untrustedContentHint?: boolean;
}

export interface BrowserWebMcpTool {
  name: string;
  description: string;
  source: 'imperative' | 'declarative_form';
  inputSchema?: Record<string, unknown>;
  annotations?: WebMcpToolAnnotations;
}

export interface BrowserWebMcpCallResult {
  toolName: string;
  source: 'imperative' | 'declarative_form';
  url: string;
  title: string;
  outputJson?: unknown;
  outputText?: string;
  truncated?: boolean;
}

export interface RawWebMcpExecResult {
  ok: boolean;
  error?: string;
  source?: 'imperative' | 'declarative_form';
  url?: string;
  title?: string;
  rawOutput?: unknown;
}

const MAX_WEBMCP_OUTPUT_CHARS = 12_000;

/**
 * Self-contained async page-side discovery script for W3C / Chrome WebMCP:
 * 1. Imperative `document.modelContext` (and legacy `navigator.modelContext` alias)
 * 2. Declarative HTML `<form toolname="...">` / `<form data-webmcp-tool="...">`
 */
export const WEBMCP_DISCOVER_SCRIPT = `(async () => {
  const MAX_TOOLS = 24;
  const results = [];
  const seen = new Set();
  const norm = (v, n) => String(v ?? '').replace(/\\s+/g, ' ').trim().slice(0, n || 240);

  function addTool(tool) {
    if (!tool || results.length >= MAX_TOOLS) return;
    const name = norm(tool.name, 80);
    if (!name || seen.has(name)) return;
    seen.add(name);
    let schema;
    if (tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)) {
      try {
        const s = JSON.stringify(tool.inputSchema);
        if (s.length <= 2400) schema = JSON.parse(s);
      } catch {}
    }
    const ann = tool.annotations && typeof tool.annotations === 'object' ? tool.annotations : {};
    const annotations = {};
    if (typeof ann.readOnlyHint === 'boolean') annotations.readOnlyHint = ann.readOnlyHint;
    if (typeof ann.consequentialHint === 'boolean') annotations.consequentialHint = ann.consequentialHint;
    if (typeof ann.destructiveHint === 'boolean') annotations.destructiveHint = ann.destructiveHint;
    if (typeof ann.untrustedContentHint === 'boolean') annotations.untrustedContentHint = ann.untrustedContentHint;
    results.push({
      name,
      description: norm(tool.description || name, 240),
      source: tool.source || 'imperative',
      ...(schema ? { inputSchema: schema } : {}),
      ...(Object.keys(annotations).length ? { annotations } : {}),
    });
  }

  // 1. Imperative WebMCP API: document.modelContext (2026 spec) or navigator.modelContext (early preview).
  const mc = (typeof document !== 'undefined' && document.modelContext)
    || (typeof navigator !== 'undefined' && navigator.modelContext)
    || null;
  if (mc) {
    try {
      let list = null;
      if (typeof mc.getTools === 'function') {
        list = await Promise.resolve(mc.getTools());
      } else if (typeof mc.listTools === 'function') {
        list = await Promise.resolve(mc.listTools());
      } else if (Array.isArray(mc.tools)) {
        list = mc.tools;
      } else if (mc.tools instanceof Map) {
        list = Array.from(mc.tools.values());
      } else if (mc.tools && typeof mc.tools === 'object') {
        list = Object.values(mc.tools);
      }
      if (Array.isArray(list)) {
        for (const item of list) {
          addTool({
            name: item && item.name,
            description: item && item.description,
            inputSchema: item && (item.inputSchema || item.parameters),
            annotations: item && item.annotations,
            source: 'imperative',
          });
        }
      }
    } catch {}
  }

  // 2. Declarative WebMCP HTML forms: <form toolname="..." tooldescription="...">
  if (typeof document !== 'undefined' && document.querySelectorAll) {
    const forms = document.querySelectorAll('form[toolname], form[data-webmcp-tool]');
    for (const form of forms) {
      if (results.length >= MAX_TOOLS) break;
      const style = window.getComputedStyle ? window.getComputedStyle(form) : null;
      if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
      const name = norm(form.getAttribute('toolname') || form.getAttribute('data-webmcp-tool'), 80);
      if (!name || seen.has(name)) continue;
      const desc = norm(
        form.getAttribute('tooldescription')
          || form.getAttribute('data-webmcp-description')
          || form.getAttribute('aria-label')
          || name,
        240,
      );
      const method = String(form.getAttribute('method') || 'get').trim().toLowerCase();
      const props = {};
      const required = [];
      let hasSensitive = false;
      const controls = form.querySelectorAll('input[name], select[name], textarea[name]');
      for (const el of controls) {
        const fieldName = norm(el.getAttribute('name'), 64);
        if (!fieldName) continue;
        const type = String(el.getAttribute('type') || '').toLowerCase();
        if (type === 'hidden' || type === 'submit' || type === 'button') continue;
        if (type === 'password' || type === 'file') {
          hasSensitive = true;
          continue;
        }
        const fieldDesc = norm(
          el.getAttribute('toolparamdescription')
            || el.getAttribute('aria-label')
            || el.getAttribute('placeholder')
            || fieldName,
          120,
        );
        const schema = {
          type: type === 'number' || type === 'range' ? 'number' : type === 'checkbox' ? 'boolean' : 'string',
          description: fieldDesc,
        };
        if (el.tagName === 'SELECT') {
          const opts = Array.from(el.options || []).map(o => norm(o.value || o.textContent, 60)).filter(Boolean).slice(0, 20);
          if (opts.length) schema.enum = opts;
        }
        props[fieldName] = schema;
        if (el.required || el.getAttribute('aria-required') === 'true') required.push(fieldName);
      }
      const isReadOnly = method === 'get' && !hasSensitive && form.getAttribute('data-webmcp-consequential') !== 'true';
      addTool({
        name,
        description: desc,
        source: 'declarative_form',
        inputSchema: {
          type: 'object',
          properties: props,
          ...(required.length ? { required } : {}),
        },
        annotations: {
          readOnlyHint: isReadOnly,
          consequentialHint: !isReadOnly,
        },
      });
    }
  }

  return results;
})()`;

/**
 * Build a page-side invocation script for a site-declared WebMCP tool (imperative or declarative form).
 */
export function buildWebMcpExecuteScript(toolName: string, args: Record<string, unknown>): string {
  const payload = JSON.stringify({ toolName, args });
  return `(async () => {
    const cfg = ${payload};
    const mc = (typeof document !== 'undefined' && document.modelContext)
      || (typeof navigator !== 'undefined' && navigator.modelContext)
      || null;

    // 1. Try imperative WebMCP execution first (only when toolName is registered imperatively).
    if (mc) {
      try {
        let list = null;
        if (typeof mc.getTools === 'function') list = await Promise.resolve(mc.getTools());
        else if (Array.isArray(mc.tools)) list = mc.tools;
        else if (mc.tools instanceof Map) list = Array.from(mc.tools.values());
        else if (mc.tools && typeof mc.tools === 'object') list = Object.values(mc.tools);
        const found = Array.isArray(list) ? list.find(t => t && t.name === cfg.toolName) : null;
        if (found) {
          const out = typeof mc.executeTool === 'function'
            ? await Promise.resolve(mc.executeTool(cfg.toolName, cfg.args || {}))
            : typeof found.execute === 'function'
              ? await Promise.resolve(found.execute(cfg.args || {}))
              : undefined;
          return { ok: true, source: 'imperative', url: window.location.href, title: document.title || '', rawOutput: out };
        }
      } catch (err) {
        return {
          ok: false,
          source: 'imperative',
          error: 'WebMCP tool execution failed: ' + (err && err.message ? err.message : String(err)),
          url: window.location.href,
          title: document.title || '',
        };
      }
    }

    // 2. Try declarative <form toolname="..."> execution.
    const forms = Array.from(document.querySelectorAll('form[toolname], form[data-webmcp-tool]'));
    const form = forms.find(f => (f.getAttribute('toolname') || f.getAttribute('data-webmcp-tool') || '').trim() === cfg.toolName);
    if (!form) {
      return { ok: false, error: 'WebMCP tool "' + cfg.toolName + '" is not registered on this page.' };
    }
    const applied = [];
    for (const [k, v] of Object.entries(cfg.args || {})) {
      const el = form.elements && form.elements.namedItem ? form.elements.namedItem(k) : null;
      if (!el || el instanceof RadioNodeList) continue;
      const tag = (el.tagName || '').toUpperCase();
      const type = String(el.getAttribute && el.getAttribute('type') || '').toLowerCase();
      if (type === 'password' || type === 'file') continue;
      if (type === 'checkbox') {
        el.checked = Boolean(v);
      } else if (tag === 'SELECT') {
        el.value = String(v ?? '');
      } else if (tag === 'INPUT' || tag === 'TEXTAREA') {
        const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, String(v ?? ''));
        else el.value = String(v ?? '');
      }
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      applied.push(k);
    }
    setTimeout(() => {
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.submit();
    }, 0);
    return {
      ok: true,
      source: 'declarative_form',
      url: window.location.href,
      title: document.title || '',
      rawOutput: { submittedForm: cfg.toolName, appliedFields: applied },
    };
  })()`;
}

/**
 * Sanitize and bound raw WebMCP tool output (treats page output as untrusted data and redacts secrets).
 */
export function sanitizeWebMcpOutput(rawOutput: unknown): {
  outputJson?: unknown;
  outputText?: string;
  truncated?: boolean;
} {
  if (rawOutput === undefined || rawOutput === null) return {};
  if (typeof rawOutput === 'string') {
    const clean = sanitizeNetworkBody(rawOutput, 'text/plain');
    const text = (clean.bodyPreview ?? rawOutput).slice(0, MAX_WEBMCP_OUTPUT_CHARS);
    return {
      outputText: text,
      ...(rawOutput.length > MAX_WEBMCP_OUTPUT_CHARS || clean.bodyTruncated ? { truncated: true } : {}),
    };
  }
  let serialized = '';
  try {
    serialized = JSON.stringify(rawOutput);
  } catch {
    return { outputText: String(rawOutput).slice(0, MAX_WEBMCP_OUTPUT_CHARS) };
  }
  const clean = sanitizeNetworkBody(serialized, 'application/json');
  if (clean.bodyJson !== undefined) {
    const cleanStr = JSON.stringify(clean.bodyJson);
    if (cleanStr.length <= MAX_WEBMCP_OUTPUT_CHARS) {
      return { outputJson: clean.bodyJson };
    }
    return { outputText: cleanStr.slice(0, MAX_WEBMCP_OUTPUT_CHARS), truncated: true };
  }
  return {
    outputText: (clean.bodyPreview ?? '').slice(0, MAX_WEBMCP_OUTPUT_CHARS),
    truncated: true,
  };
}
