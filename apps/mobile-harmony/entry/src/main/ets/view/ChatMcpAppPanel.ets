import { webview } from '@kit.ArkWeb';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import {
  buildHostThemeVariables,
  buildMcpAppDispatchJs,
  buildMcpAppDocumentHtml,
  clampMcpAppHeight,
  extractMcpFollowUpMessageParams,
  extractMcpModelContextParams,
  isInitialDataHtmlUrl,
  isSafeHttpsUrl,
  isSandboxedWebUrlAllowed,
  MCP_APP_ERROR_APPROVAL_REQUIRED,
  MCP_APP_JSON_RPC_INTERNAL_ERROR,
  MCP_APP_JSON_RPC_INVALID_PARAMS,
  MCP_APP_JSON_RPC_METHOD_NOT_FOUND,
  MCP_APPS_PROTOCOL_VERSION,
  normalizeMcpAppDisplayMode,
  parseMcpAppErrorBody,
  parseMcpAppRpcMessage,
} from '../common/chatRichUi';
import { xopcConfirmDialog, xopcSheetOptions, xopcToast } from '../common/dialogActions';
import { XOPC_GENERATED_RADIUS_LG } from '../common/generatedTokens';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcMcpAppSurface } from '../model/chat';
import { XopcMobileRoute } from '../model/home';
import { gatewaySession } from '../service/gatewaySession';
import { appSettings } from '../service/settings';
import { XopcHttpError } from '../service/transport';
import { XopcMarkdownView } from './MarkdownView';
import { XopcSheetHeader } from './MobileComponents';

interface HydratedMcpMeta {
  toolInput?: Object;
  initialToolInput?: Object;
  toolResult?: Object;
  structuredContent?: Object;
  widgetState?: Object;
}

interface HydratedSurfacePayload {
  conversationId?: string;
  uiMeta?: HydratedMcpMeta | null;
}

interface HydratedSurfaceReply {
  ok?: boolean;
  surface?: HydratedSurfacePayload;
}

interface McpToolCallRequestBody {
  name: string;
  arguments: Object;
}

interface McpToolCallReply {
  ok?: boolean;
  result?: Object;
  code?: string;
  error?: string;
  serverName?: string;
  toolName?: string;
}

interface McpContextUpdateBody {
  kind: string;
  summaryText: string;
  widgetState?: Object;
}

interface McpFollowUpMessageBody {
  kind: string;
  text: string;
  widgetState?: Object;
}

interface McpHostEffect {
  kind?: string;
  text?: string;
}

interface McpContextReply {
  ok?: boolean;
  effect?: McpHostEffect;
}

interface McpSizeChangedParams {
  height?: Object;
}

interface McpDisplayModeParams {
  mode?: Object;
}

interface McpToolCallRpcParams {
  name?: Object;
  arguments?: Object;
}

interface McpOpenLinkParams {
  url?: Object;
}

interface McpJsonRpcResponse {
  jsonrpc: string;
  id: string | number;
  result?: Object;
  error?: McpJsonRpcError;
}

interface McpJsonRpcError {
  code: number;
  message: string;
  data?: McpJsonRpcErrorData;
}

interface McpJsonRpcErrorData {
  code?: string;
  reason?: string;
}

interface McpJsonRpcNotification {
  jsonrpc: string;
  method: string;
  params: Object;
}

interface McpHostStyles {
  variables: Record<string, string>;
}

interface McpHostContextPayload {
  theme: string;
  locale: string;
  displayMode: string;
  availableDisplayModes: string[];
  styles: McpHostStyles;
}

interface McpHostInfo {
  name: string;
  version: string;
}

interface McpEmptyCapability {}

interface McpTextCapability {
  text: McpEmptyCapability;
}

interface McpHostCapabilities {
  serverTools: McpEmptyCapability;
  openLinks: McpEmptyCapability;
  updateModelContext: McpTextCapability;
  message: McpTextCapability;
}

interface McpInitializeResult {
  protocolVersion: string;
  hostInfo: McpHostInfo;
  hostCapabilities: McpHostCapabilities;
  hostContext: McpHostContextPayload;
}

interface McpHeightResult {
  height: number;
}

interface McpDisplayModeResult {
  mode: string;
}

interface McpToolInputNotification {
  arguments: Object;
}

interface McpHostContextDelta {
  theme: string;
  styles: McpHostStyles;
}

interface McpSynthesizedToolResultMeta {
  widgetState?: Object;
}

interface McpSynthesizedToolResult {
  structuredContent?: Object;
  _meta?: McpSynthesizedToolResultMeta;
}

class McpAppJsProxy {
  private receive: (raw: string) => void;
  constructor(receive: (raw: string) => void) { this.receive = receive; }
  postMessage(raw: string): void { this.receive(raw); }
}

const EMPTY_MCP_APP: XopcMcpAppSurface = {
  surfaceId: '',
  serverName: 'mcp',
  toolName: 'view',
  resourceUri: '',
  title: '',
  preferredDisplayMode: 'inline',
  preferredHeight: 440,
  status: 'active',
  fallbackMarkdown: '',
};

@ComponentV2
struct ChatMcpAppWebCanvas {
  @Param surfaceId: string = '';
  @Param serverName: string = 'mcp';
  @Param rawHtml: string = '';
  @Param displayMode: string = 'inline';
  @Param frameHeight: number = 440;
  @Param fillContainer: boolean = false;
  @Param initialToolInput?: Object = undefined;
  @Param initialToolResult?: Object = undefined;
  @Event onMeasuredHeight: (height: number) => void = (_height: number): void => {};
  @Event onRequestDisplayMode: (mode: string) => void = (_mode: string): void => {};
  @Event onFillDraft: (text: string) => void = (_text: string): void => {};
  @Event onOpenSettings: () => void = (): void => {};
  @Event onRenderError: () => void = (): void => {};
  @Local private colors: XopcThemeColors = appThemeColors;
  private controller: webview.WebviewController = new webview.WebviewController();
  private controllerReady: boolean = false;
  private pageLoaded: boolean = false;
  private allowInitialLoad: boolean = false;
  private hasLoadedDoc: boolean = false;
  private loadedSurfaceId: string = '';
  private loadedHtml: string = '';
  private lifetime: number = 0;
  private proxy: McpAppJsProxy = new McpAppJsProxy((raw: string): void => {
    void this.handleIncomingRpc(raw);
  });

  aboutToDisappear(): void {
    this.lifetime++;
    this.controllerReady = false;
    this.pageLoaded = false;
    this.allowInitialLoad = false;
    this.hasLoadedDoc = false;
  }

  private isCurrentDocLoaded(): boolean {
    return this.hasLoadedDoc && this.loadedSurfaceId === this.surfaceId && this.loadedHtml === this.rawHtml;
  }

  private loadDocument(force: boolean = false): void {
    if (!this.controllerReady || !this.rawHtml) return;
    if (!force && this.isCurrentDocLoaded()) return;
    try {
      const html = buildMcpAppDocumentHtml(this.rawHtml, !this.colors.light);
      const bytes = new util.TextEncoder().encodeInto(html);
      const encoded = new util.Base64Helper().encodeToStringSync(bytes);
      this.allowInitialLoad = true;
      this.pageLoaded = false;
      this.hasLoadedDoc = true;
      this.loadedSurfaceId = this.surfaceId;
      this.loadedHtml = this.rawHtml;
      this.controller.loadData(encoded, 'text/html', 'base64');
    } catch (_) {
      this.allowInitialLoad = false;
      this.hasLoadedDoc = false;
      this.onRenderError();
    }
  }

  @Monitor('rawHtml', 'surfaceId')
  onHtmlChanged(): void {
    this.loadDocument(false);
  }

  @Monitor('colors.light')
  onThemeChanged(): void {
    if (!this.pageLoaded) return;
    const theme = this.colors.light ? 'light' : 'dark';
    const delta: McpHostContextDelta = {
      theme,
      styles: { variables: buildHostThemeVariables(!this.colors.light) },
    };
    this.sendNotification('ui/notifications/host-context-changed', delta);
  }

  private dispatchToWeb(payload: Object): void {
    if (!this.controllerReady) return;
    const js = buildMcpAppDispatchJs(payload);
    this.controller.runJavaScript(js).catch((): void => {});
  }

  private sendResult(id: string | number, result: Object): void {
    const response: McpJsonRpcResponse = { jsonrpc: '2.0', id, result };
    this.dispatchToWeb(response);
  }

  private sendError(id: string | number, code: number, message: string, data?: McpJsonRpcErrorData): void {
    const errObj: McpJsonRpcError = { code, message };
    if (data) errObj.data = data;
    const response: McpJsonRpcResponse = { jsonrpc: '2.0', id, error: errObj };
    this.dispatchToWeb(response);
  }

  private sendNotification(method: string, params: Object): void {
    const note: McpJsonRpcNotification = { jsonrpc: '2.0', method, params };
    this.dispatchToWeb(note);
  }

  private async handleIncomingRpc(raw: string): Promise<void> {
    if (!this.controllerReady || !raw || raw.length > 512 * 1024) return;
    const msg = parseMcpAppRpcMessage(raw);
    if (!msg) return;
    const lifetime = this.lifetime;
    const id = msg.id;

    if (msg.method === 'ui/initialize') {
      if (id !== undefined) {
        const theme = this.colors.light ? 'light' : 'dark';
        const locale = appSettings.effectiveLanguage().startsWith('zh') ? 'zh' : 'en';
        const initResult: McpInitializeResult = {
          protocolVersion: MCP_APPS_PROTOCOL_VERSION,
          hostInfo: { name: 'xopc', version: '1.0.0' },
          hostCapabilities: {
            serverTools: {},
            openLinks: {},
            updateModelContext: { text: {} },
            message: { text: {} },
          },
          hostContext: {
            theme,
            locale,
            displayMode: this.displayMode,
            availableDisplayModes: ['inline', 'sidepane', 'modal'],
            styles: { variables: buildHostThemeVariables(!this.colors.light) },
          },
        };
        this.sendResult(id, initResult);
      }
      if (this.initialToolInput !== undefined) {
        const inputNote: McpToolInputNotification = { arguments: this.initialToolInput };
        this.sendNotification('ui/notifications/tool-input', inputNote);
      }
      if (this.initialToolResult !== undefined) {
        this.sendNotification('ui/notifications/tool-result', this.initialToolResult);
      }
      return;
    }

    if (msg.method === 'ui/notifications/initialized') {
      return;
    }

    if (msg.method === 'ui/size-changed' || msg.method === 'ui/notifications/size-changed') {
      const sizeParams = msg.params as McpSizeChangedParams | undefined;
      const rawHeight = sizeParams?.height;
      if (typeof rawHeight !== 'number' || !Number.isFinite(rawHeight)) {
        if (id !== undefined) this.sendError(id, MCP_APP_JSON_RPC_INVALID_PARAMS, 'Invalid height');
        return;
      }
      const clamped = clampMcpAppHeight(rawHeight);
      this.onMeasuredHeight(clamped);
      if (id !== undefined) {
        const res: McpHeightResult = { height: clamped };
        this.sendResult(id, res);
      }
      return;
    }

    if (msg.method === 'ui/request-display-mode') {
      const modeParams = msg.params as McpDisplayModeParams | undefined;
      const rawMode = typeof modeParams?.mode === 'string' ? modeParams.mode : '';
      const normalized = normalizeMcpAppDisplayMode(rawMode);
      if (!normalized) {
        if (id !== undefined) this.sendError(id, MCP_APP_JSON_RPC_INVALID_PARAMS, 'Unsupported display mode');
        return;
      }
      this.onRequestDisplayMode(normalized);
      if (id !== undefined) {
        const res: McpDisplayModeResult = { mode: normalized };
        this.sendResult(id, res);
      }
      return;
    }

    if (msg.method === 'tools/call') {
      const callParams = msg.params as McpToolCallRpcParams | undefined;
      const toolName = typeof callParams?.name === 'string' ? callParams.name.trim() : '';
      const toolArgs: Object = callParams?.arguments && typeof callParams.arguments === 'object' && !Array.isArray(callParams.arguments)
        ? callParams.arguments : new Object();
      if (!toolName) {
        if (id !== undefined) this.sendError(id, MCP_APP_JSON_RPC_INVALID_PARAMS, 'Missing tool name');
        return;
      }
      const path = '/api/mcp-apps/' + encodeURIComponent(this.surfaceId) + '/tools/call';
      const body: McpToolCallRequestBody = { name: toolName, arguments: toolArgs };
      try {
        const rawReply = await gatewaySession.request(path, 'POST', JSON.stringify(body));
        if (this.lifetime !== lifetime) return;
        const reply = JSON.parse(rawReply) as McpToolCallReply;
        if (reply.ok === true) {
          if (id !== undefined) this.sendResult(id, reply.result ?? new Object());
          return;
        }
        if (id !== undefined) {
          const errData: McpJsonRpcErrorData = reply.code ? { code: reply.code } : {};
          this.sendError(id, MCP_APP_JSON_RPC_INTERNAL_ERROR, reply.error || 'Tool call failed', errData);
        }
      } catch (err) {
        if (this.lifetime !== lifetime) return;
        const httpErr = err instanceof XopcHttpError ? err : undefined;
        const parsedErr = parseMcpAppErrorBody(httpErr?.body);
        if (httpErr?.status === 403 && parsedErr.code === 'APPROVAL_REQUIRED') {
          const targetTool = parsedErr.toolName || toolName;
          const targetServer = parsedErr.serverName || this.serverName;
          const openSettings = await xopcConfirmDialog(this.getUIContext(), {
            title: $r('app.string.chat_mcp_app_approval_title'),
            message: $r('app.string.chat_mcp_app_approval_message', targetTool, targetServer),
            cancelLabel: $r('app.string.close'),
            confirmLabel: $r('app.string.chat_mcp_app_open_settings'),
            destructive: parsedErr.destructiveHint === true,
          });
          if (this.lifetime !== lifetime) return;
          if (id !== undefined) {
            this.sendError(id, MCP_APP_ERROR_APPROVAL_REQUIRED, 'Approval required', {
              code: 'APPROVAL_REQUIRED',
              reason: parsedErr.error || 'Tool requires explicit approval',
            });
          }
          if (openSettings) {
            this.onOpenSettings();
          }
          return;
        }
        if (id !== undefined) {
          this.sendError(
            id,
            MCP_APP_JSON_RPC_INTERNAL_ERROR,
            parsedErr.error || (err as Error).message || 'Tool call failed',
            parsedErr.code ? { code: parsedErr.code } : undefined,
          );
        }
      }
      return;
    }

    if (msg.method === 'ui/update-model-context') {
      const extracted = extractMcpModelContextParams(msg.params);
      if (!extracted) {
        if (id !== undefined) this.sendError(id, MCP_APP_JSON_RPC_INVALID_PARAMS, 'Invalid model context payload');
        return;
      }
      const path = '/api/mcp-apps/' + encodeURIComponent(this.surfaceId) + '/context';
      const body: McpContextUpdateBody = {
        kind: 'update_model_context',
        summaryText: extracted.summaryText,
      };
      if (extracted.widgetState !== undefined) body.widgetState = extracted.widgetState;
      try {
        await gatewaySession.request(path, 'POST', JSON.stringify(body));
        if (this.lifetime !== lifetime) return;
        if (id !== undefined) this.sendResult(id, new Object());
      } catch (err) {
        if (this.lifetime !== lifetime) return;
        if (id !== undefined) this.sendError(id, MCP_APP_JSON_RPC_INTERNAL_ERROR, (err as Error).message || 'Context sync failed');
      }
      return;
    }

    if (msg.method === 'ui/message') {
      const extracted = extractMcpFollowUpMessageParams(msg.params);
      if (!extracted) {
        if (id !== undefined) this.sendError(id, MCP_APP_JSON_RPC_INVALID_PARAMS, 'Invalid message payload');
        return;
      }
      const path = '/api/mcp-apps/' + encodeURIComponent(this.surfaceId) + '/context';
      const body: McpFollowUpMessageBody = {
        kind: 'follow_up_message',
        text: extracted.text,
      };
      if (extracted.widgetState !== undefined) body.widgetState = extracted.widgetState;
      try {
        const rawReply = await gatewaySession.request(path, 'POST', JSON.stringify(body));
        if (this.lifetime !== lifetime) return;
        const reply = JSON.parse(rawReply) as McpContextReply;
        if (reply.effect?.kind === 'fill_composer' && reply.effect.text) {
          this.onFillDraft(reply.effect.text);
        }
        if (id !== undefined) this.sendResult(id, new Object());
      } catch (err) {
        if (this.lifetime !== lifetime) return;
        if (id !== undefined) this.sendError(id, MCP_APP_JSON_RPC_INTERNAL_ERROR, (err as Error).message || 'Follow-up message failed');
      }
      return;
    }

    if (msg.method === 'ui/open-link') {
      const linkParams = msg.params as McpOpenLinkParams | undefined;
      const rawUrl = typeof linkParams?.url === 'string' ? linkParams.url.trim() : '';
      if (!isSafeHttpsUrl(rawUrl)) {
        if (id !== undefined) this.sendError(id, MCP_APP_JSON_RPC_INVALID_PARAMS, 'Only https: URLs are permitted');
        return;
      }
      try {
        const confirmed = await xopcConfirmDialog(this.getUIContext(), {
          title: $r('app.string.chat_open_link'),
          message: rawUrl,
          confirmLabel: $r('app.string.open'),
        });
        if (this.lifetime !== lifetime) return;
        if (confirmed) {
          await (this.getUIContext().getHostContext() as common.UIAbilityContext).openLink(rawUrl, { appLinkingOnly: false });
        }
        if (this.lifetime !== lifetime) return;
        if (id !== undefined) this.sendResult(id, new Object());
      } catch (_) {
        if (this.lifetime !== lifetime) return;
        xopcToast(this.getUIContext(), $r('app.string.chat_link_failed'));
        if (id !== undefined) this.sendError(id, MCP_APP_JSON_RPC_INTERNAL_ERROR, 'Unable to open link');
      }
      return;
    }

    if (id !== undefined) {
      this.sendError(id, MCP_APP_JSON_RPC_METHOD_NOT_FOUND, 'Unsupported method: ' + msg.method);
    }
  }

  build() {
    Web({ src: 'about:blank', controller: this.controller })
      .width('100%')
      .height(this.fillContainer ? '100%' : this.frameHeight)
      .backgroundColor(this.colors.panel)
      .javaScriptAccess(true)
      .domStorageAccess(false)
      .databaseAccess(false)
      .fileAccess(false)
      .geolocationAccess(false)
      .multiWindowAccess(false)
      .mixedMode(MixedMode.None)
      .horizontalScrollBarAccess(false)
      .verticalScrollBarAccess(this.fillContainer)
      .javaScriptProxy({
        object: this.proxy,
        name: 'XopcMcpAppBridge',
        methodList: ['postMessage'],
        controller: this.controller,
      })
      .onControllerAttached((): void => {
        this.controllerReady = true;
        this.loadDocument(true);
      })
      .onPageEnd((event?: OnPageEndEvent): void => {
        const url = event?.url ?? '';
        if (url === 'about:blank') {
          this.loadDocument(false);
        } else {
          this.allowInitialLoad = false;
          this.pageLoaded = true;
        }
      })
      .onLoadIntercept((event: OnLoadInterceptEvent): boolean => {
        const url = event.data.getRequestUrl();
        if (event.data.isMainFrame()) {
          const allowed = isSandboxedWebUrlAllowed(url, this.allowInitialLoad);
          if (allowed && isInitialDataHtmlUrl(url)) {
            this.allowInitialLoad = false;
          }
          return !allowed;
        }
        return !isSandboxedWebUrlAllowed(url, false);
      })
      .onRenderExited((): void => {
        this.controllerReady = false;
        this.pageLoaded = false;
        this.allowInitialLoad = false;
        this.hasLoadedDoc = false;
        this.onRenderError();
      })
  }
}

@ComponentV2
export struct ChatMcpAppPanel {
  @Param app: XopcMcpAppSurface = EMPTY_MCP_APP;
  @Param conversationId: string = '';
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Event onFillDraft: (text: string) => void = (_text: string): void => {};
  @Local private colors: XopcThemeColors = appThemeColors;
  @Local private loading: boolean = true;
  @Local private loadFailed: boolean = false;
  @Local private rawHtml: string = '';
  @Local private frameHeight: number = 440;
  @Local private sheetOpen: boolean = false;
  @Local private initialToolInput?: Object = undefined;
  @Local private initialToolResult?: Object = undefined;
  private mountedSurfaceId: string = '';
  private lifetime: number = 0;
  private loadSeq: number = 0;

  aboutToAppear(): void {
    this.mountApp();
  }

  aboutToDisappear(): void {
    this.lifetime++;
    this.loadSeq++;
    this.sheetOpen = false;
  }

  @Monitor('app')
  onAppChanged(): void {
    if (this.app.surfaceId !== this.mountedSurfaceId) {
      this.mountApp();
    }
  }

  private mountApp(): void {
    this.lifetime++;
    this.loadSeq++;
    this.mountedSurfaceId = this.app.surfaceId;
    this.frameHeight = clampMcpAppHeight(this.app.preferredHeight);
    this.loading = true;
    this.loadFailed = false;
    this.rawHtml = '';
    this.initialToolInput = undefined;
    this.initialToolResult = undefined;
    this.sheetOpen = false;
    void this.fetchResource();
  }

  private async fetchResource(): Promise<void> {
    if (!this.app.surfaceId) {
      this.loading = false;
      this.loadFailed = true;
      return;
    }
    const lifetime = this.lifetime;
    const seq = ++this.loadSeq;
    this.loading = true;
    this.loadFailed = false;
    const encodedId = encodeURIComponent(this.app.surfaceId);
    const metaPromise = gatewaySession.request('/api/ui-surfaces/' + encodedId)
      .then((raw: string): void => {
        if (this.lifetime !== lifetime || this.loadSeq !== seq) return;
        const parsed = JSON.parse(raw) as HydratedSurfaceReply;
        if (this.conversationId && parsed.surface?.conversationId && parsed.surface.conversationId !== this.conversationId) {
          return;
        }
        const meta = parsed.surface?.uiMeta;
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return;
        if (meta.toolInput && typeof meta.toolInput === 'object' && !Array.isArray(meta.toolInput)) {
          this.initialToolInput = meta.toolInput;
        } else if (meta.initialToolInput && typeof meta.initialToolInput === 'object' && !Array.isArray(meta.initialToolInput)) {
          this.initialToolInput = meta.initialToolInput;
        }
        if (meta.toolResult && typeof meta.toolResult === 'object' && !Array.isArray(meta.toolResult)) {
          this.initialToolResult = meta.toolResult;
        } else if (meta.structuredContent !== undefined || meta.widgetState !== undefined) {
          const synthesized: McpSynthesizedToolResult = {};
          if (meta.structuredContent !== undefined) synthesized.structuredContent = meta.structuredContent;
          if (meta.widgetState && typeof meta.widgetState === 'object' && !Array.isArray(meta.widgetState)) {
            synthesized._meta = { widgetState: meta.widgetState };
          }
          this.initialToolResult = synthesized;
        }
      })
      .catch((): void => {
        // Hydrated metadata is best-effort; HTML still renders cleanly.
      });

    try {
      const html = await gatewaySession.request(
        '/api/mcp-apps/' + encodedId + '/resource',
        'GET',
        '',
        '',
        { 'Accept': 'text/html' },
      );
      await metaPromise;
      if (this.lifetime !== lifetime || this.loadSeq !== seq) return;
      if (!html || !html.trim()) {
        this.loadFailed = true;
        return;
      }
      this.rawHtml = html;
      this.loadFailed = false;
    } catch (_) {
      if (this.lifetime === lifetime && this.loadSeq === seq) this.loadFailed = true;
    } finally {
      if (this.lifetime === lifetime && this.loadSeq === seq) this.loading = false;
    }
  }

  private displayTitle(): ResourceStr {
    const trimmed = this.app.title.trim();
    return trimmed.length > 0 ? trimmed : $r('app.string.chat_mcp_app_default_title');
  }

  private sourceBadgeText(): string {
    const server = this.app.serverName.trim();
    return server.length > 0 && server.toLowerCase() !== 'mcp' ? server : '';
  }

  private openSettingsRoute(): void {
    this.sheetOpen = false;
    this.onNavigate({ page: 'settings', itemId: '' });
  }

  private handleDisplayModeRequest(mode: string): void {
    this.sheetOpen = mode === 'modal' || mode === 'sidepane';
  }

  @Builder
  private loadingSkeleton() {
    Column({ space: 10 }) {
      Row()
        .width('40%')
        .height(14)
        .borderRadius(7)
        .backgroundColor(this.colors.input)
      Row()
        .width('100%')
        .height(140)
        .borderRadius(this.colors.corner(10))
        .backgroundColor(this.colors.input)
      Row()
        .width('65%')
        .height(14)
        .borderRadius(7)
        .backgroundColor(this.colors.input)
    }
    .width('100%')
    .padding({ top: 6, bottom: 6 })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private appSheet() {
    Column() {
      XopcSheetHeader({
        heading: this.displayTitle(),
        subtitle: this.sourceBadgeText(),
        closeId: 'chat-mcp-app-sheet-close-' + this.app.surfaceId,
        onClose: (): void => { this.sheetOpen = false; },
      })
      Column() {
        if (!this.loading && !this.loadFailed && this.rawHtml.length > 0) {
          ChatMcpAppWebCanvas({
            surfaceId: this.app.surfaceId,
            serverName: this.app.serverName,
            rawHtml: this.rawHtml,
            displayMode: 'modal',
            frameHeight: this.frameHeight,
            fillContainer: true,
            initialToolInput: this.initialToolInput,
            initialToolResult: this.initialToolResult,
            onRequestDisplayMode: (mode: string): void => { this.handleDisplayModeRequest(mode); },
            onFillDraft: this.onFillDraft,
            onOpenSettings: (): void => { this.openSettingsRoute(); },
            onRenderError: (): void => { this.loadFailed = true; this.sheetOpen = false; },
          })
        }
      }
      .width('100%')
      .layoutWeight(1)
      .clip(true)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.colors.panel)
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Column({ space: 2 }) {
          Text(this.displayTitle())
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
          if (this.sourceBadgeText().length > 0) {
            Text(this.sourceBadgeText())
              .fontSize(11)
              .fontColor(this.colors.secondary)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        if (!this.loading && !this.loadFailed && this.rawHtml.length > 0) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 4 }) {
              SymbolGlyph($r('sys.symbol.arrow_up_left_and_arrow_down_right'))
                .fontSize(12)
                .fontColor([this.colors.secondary])
              Text($r('app.string.chat_a2ui_expand'))
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
            }.alignItems(VerticalAlign.Center)
          }
          .id('chat-mcp-app-expand-' + this.app.surfaceId)
          .height(30)
          .padding({ left: 8, right: 8 })
          .backgroundColor(this.colors.input)
          .borderRadius(this.colors.corner(8))
          .clickEffect(xopcClickEffect())
          .onClick((): void => { this.sheetOpen = true; })
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      if (this.loading) {
        this.loadingSkeleton()
      } else if (this.loadFailed || !this.rawHtml.length) {
        Column({ space: 8 }) {
          if (this.app.fallbackMarkdown) {
            XopcMarkdownView({
              content: this.app.fallbackMarkdown,
              conversationId: this.conversationId,
              compactReading: true,
              onNavigate: this.onNavigate,
            })
          }
          Row({ space: 8 }) {
            Text($r('app.string.chat_mcp_app_load_failed'))
              .fontSize(12)
              .fontColor(this.colors.secondary)
              .layoutWeight(1)
            Button($r('app.string.retry'), { type: ButtonType.Normal })
              .id('chat-mcp-app-retry-' + this.app.surfaceId)
              .height(30)
              .padding({ left: 10, right: 10 })
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.accent)
              .backgroundColor(this.colors.accentSoft)
              .borderRadius(this.colors.corner(8))
              .clickEffect(xopcClickEffect())
              .onClick((): void => { void this.fetchResource(); })
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      } else if (this.sheetOpen) {
        Text($r('app.string.chat_mcp_app_opened_in_sheet'))
          .fontSize(13)
          .fontColor(this.colors.secondary)
          .padding({ top: 4, bottom: 4 })
      } else {
        Column() {
          ChatMcpAppWebCanvas({
            surfaceId: this.app.surfaceId,
            serverName: this.app.serverName,
            rawHtml: this.rawHtml,
            displayMode: 'inline',
            frameHeight: this.frameHeight,
            fillContainer: false,
            initialToolInput: this.initialToolInput,
            initialToolResult: this.initialToolResult,
            onMeasuredHeight: (height: number): void => { this.frameHeight = height; },
            onRequestDisplayMode: (mode: string): void => { this.handleDisplayModeRequest(mode); },
            onFillDraft: this.onFillDraft,
            onOpenSettings: (): void => { this.openSettingsRoute(); },
            onRenderError: (): void => { this.loadFailed = true; },
          })
        }
        .width('100%')
        .backgroundColor(this.colors.panel)
        .borderRadius(this.colors.corner(12))
        .clipShape(this.colors.cornerClip(12))
      }
    }
    .id('chat-mcp-app-' + this.app.surfaceId)
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(14)
    .backgroundColor(this.colors.chat.card)
    .borderRadius(this.colors.corner(XOPC_GENERATED_RADIUS_LG))
    .bindSheet($$this.sheetOpen, this.appSheet, xopcSheetOptions('large'))
  }
}
