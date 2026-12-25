import {
  CHAT_PREVIEW_RUNTIME_SOURCE,
  CHAT_PREVIEW_RUNTIME_VERSION,
  ChatPreviewRuntimeMessageSchema,
  type ChatPreviewBridgeResponse,
  type ChatPreviewExportFileInput,
  type ChatPreviewRevision,
  type ChatPreviewRuntimeMessage,
} from '@xopcai/gateway-contract';

function escapeClosingTag(value: string, tag: 'script' | 'style'): string {
  return value.replace(new RegExp(`</${tag}`, 'gi'), `<\\/${tag}`);
}

export function parseChatPreviewRuntimeMessage(value: unknown): ChatPreviewRuntimeMessage | null {
  const parsed = ChatPreviewRuntimeMessageSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export interface ChatPreviewTheme {
  mode: 'light' | 'dark';
  variables?: Readonly<Record<string, string>>;
}

function buildThemeCss(theme?: ChatPreviewTheme): string {
  const mode = theme?.mode === 'dark' ? 'dark' : 'light';
  const defaultBg = mode === 'dark' ? '#1B1F26' : '#FFFFFF';
  const defaultFg = mode === 'dark' ? '#F4F6F8' : '#111827';
  const vars: string[] = [];
  if (theme?.variables) {
    for (const [key, rawValue] of Object.entries(theme.variables)) {
      if (!/^--[a-z0-9-]+$/i.test(key)) continue;
      const sanitized = rawValue.replace(/[{}<>;"\\]/g, '').trim();
      if (sanitized) vars.push(`${key}:${sanitized}`);
    }
  }
  const rootVars = vars.length > 0 ? `:root{color-scheme:${mode};${vars.join(';')}}` : `:root{color-scheme:${mode}}`;
  return `${rootVars}html,body{margin:0;min-height:100%;background:var(--color-surface-panel,${defaultBg});color:var(--color-fg,${defaultFg});font-family:var(--font-sans,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif)}*{box-sizing:border-box}`;
}

export function buildChatPreviewSrcDoc(
  revision: ChatPreviewRevision,
  channel: string,
  theme?: ChatPreviewTheme,
): string {
  const runtime = `(() => {
    const channel = ${JSON.stringify(channel)};
    const bufferedErrors = [];
    const pendingBridge = new Map();
    let bridgeSeq = 0;
    const send = (type, detail = {}) => parent.postMessage({
      source: ${JSON.stringify(CHAT_PREVIEW_RUNTIME_SOURCE)},
      version: ${CHAT_PREVIEW_RUNTIME_VERSION}, channel, type, ...detail
    }, '*');
    const requestBridge = (op, detail = {}) => new Promise((resolve, reject) => {
      const requestId = 'req_' + (++bridgeSeq) + '_' + Math.random().toString(36).slice(2, 8);
      const timer = setTimeout(() => {
        pendingBridge.delete(requestId);
        reject(new Error('xopc bridge request timed out'));
      }, 10000);
      pendingBridge.set(requestId, { resolve, reject, timer });
      send('bridge_req', { requestId, op, ...detail });
    });
    addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.source !== ${JSON.stringify(CHAT_PREVIEW_RUNTIME_SOURCE)} || msg.channel !== channel) return;
      if (msg.type !== 'bridge_res' || typeof msg.requestId !== 'string') return;
      const entry = pendingBridge.get(msg.requestId);
      if (!entry) return;
      pendingBridge.delete(msg.requestId);
      clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg.data);
      else entry.reject(new Error(String(msg.error || 'xopc bridge error')));
    });
    Object.defineProperty(window, 'xopc', {
      value: Object.freeze({
        version: 1,
        getState: () => requestBridge('state.get'),
        setState: (state) => requestBridge('state.set', { state }),
        submit: (summary, data) => requestBridge('submit', data !== undefined ? { summary, data } : { summary }),
        exportFile: (file) => requestBridge('file.export', { file }),
      }),
      writable: false,
      configurable: false,
    });
    const resize = () => send('resize', { height: Math.max(120, Math.min(2000,
      Math.ceil(document.documentElement.getBoundingClientRect().height))) });
    const report = (diagnostic) => { bufferedErrors.push(diagnostic); send('error', { diagnostic }); };
    addEventListener('error', (event) => report({
      kind: 'script_error', message: String(event.message || 'Script error'),
      filename: event.filename || undefined, line: event.lineno || undefined,
      column: event.colno || undefined
    }));
    addEventListener('unhandledrejection', (event) => report({
      kind: 'unhandled_rejection', message: String(event.reason?.message || event.reason || 'Unhandled rejection')
    }));
    addEventListener('DOMContentLoaded', () => {
      resize(); new ResizeObserver(resize).observe(document.documentElement);
      setTimeout(() => {
        send('ready');
        bufferedErrors.forEach((diagnostic) => send('error', { diagnostic }));
      }, 100);
    });
  })();`;
  return `<!doctype html>
<html data-theme="${theme?.mode === 'dark' ? 'dark' : 'light'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
<style>${buildThemeCss(theme)}${escapeClosingTag(revision.styles, 'style')}</style>
</head><body>${revision.markup}
<script>${escapeClosingTag(runtime, 'script')}</script>
<script>${escapeClosingTag(revision.script, 'script')}</script>
</body></html>`;
}

export function attachChatPreviewChannel(
  iframe: HTMLIFrameElement,
  channel: string,
  onMessage: (message: ChatPreviewRuntimeMessage) => void,
): () => void {
  const listener = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow) return;
    const message = parseChatPreviewRuntimeMessage(event.data);
    if (!message || message.channel !== channel) return;
    onMessage(message);
  };
  window.addEventListener('message', listener);
  return () => window.removeEventListener('message', listener);
}

export function sendChatPreviewBridgeResponse(
  iframe: HTMLIFrameElement | null,
  channel: string,
  response: Omit<ChatPreviewBridgeResponse, 'source' | 'version' | 'channel' | 'type'>,
): void {
  const target = iframe?.contentWindow;
  if (!target) return;
  const payload: ChatPreviewBridgeResponse = {
    source: CHAT_PREVIEW_RUNTIME_SOURCE,
    version: CHAT_PREVIEW_RUNTIME_VERSION,
    channel,
    type: 'bridge_res',
    ...response,
  };
  target.postMessage(payload, '*');
}

export function downloadChatPreviewFile(file: ChatPreviewExportFileInput): void {
  const blob = new Blob([file.content], { type: file.mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
