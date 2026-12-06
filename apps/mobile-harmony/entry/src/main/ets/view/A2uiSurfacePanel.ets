import { CatalogFactory, SurfaceController, SurfaceControllerFactory, SurfaceErrorCode,
  ThemeMode, UIRendererComponent } from '@arkui-genius/genui';
import { chatA2uiPacketsMatch, themedChatA2uiPacket } from '../common/chatA2ui';
import { XOPC_GENERATED_RADIUS_LG } from '../common/generatedTokens';
import { appThemeColors, XopcThemeColors, xopcThemePreview } from '../common/themePalette';
import { XopcA2uiPacket, XopcA2uiSurface } from '../model/chat';
import { XopcMobileRoute } from '../model/home';
import { gatewaySession } from '../service/gatewaySession';
import { XopcMarkdownView } from './MarkdownView';

interface A2uiSnapshot {
  surfaceId: string;
  conversationId: string;
  revision: number;
  status: string;
  messagesV09: XopcA2uiPacket[];
}
interface A2uiSnapshotReply { surface: A2uiSnapshot; }
interface A2uiAction { surfaceId: string; }
interface A2uiActionEnvelope { version: string; action: A2uiAction; }
interface A2uiActionReply { surfaceId: string; revision: number; status: string; messages: XopcA2uiPacket[]; }

@ComponentV2
export struct A2uiSurfacePanel {
  @Param surface: XopcA2uiSurface = { surfaceId: '', fallbackMarkdown: '', status: 'active', messages: [] };
  @Param conversationId: string = '';
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Local private renderers: SurfaceController[] = [];
  @Local private status: string = 'active';
  @Local private renderFailed: boolean = false;
  @Local private actionFailed: boolean = false;
  @Local private pending: boolean = false;
  @Local private colors: XopcThemeColors = appThemeColors;
  private revision: number = 0;
  private rendererGeneration: number = 0;
  private mountedSurfaceId: string = '';
  private mountedConversationId: string = '';
  private controller: SurfaceController | null = null;
  private lifetime: number = 0;
  private hydrating: boolean = false;

  aboutToAppear(): void {
    this.mountSurface();
  }

  private mountSurface(): void {
    this.lifetime++;
    this.mountedSurfaceId = this.surface.surfaceId;
    this.mountedConversationId = this.conversationId;
    this.disposeRenderer();
    this.revision = 0;
    this.hydrating = false;
    this.pending = false;
    this.actionFailed = false;
    this.status = this.surface.status;
    const opened = this.surface.update?.operation === 'open' ? this.surface.update : undefined;
    const messages = opened?.messagesV09 ?? this.surface.messages;
    if (messages.length) this.renderSnapshot(messages, opened?.revision ?? 0, opened?.status ?? this.status);
    if (!opened) void this.hydrate();
  }

  aboutToDisappear(): void {
    this.lifetime++;
    this.disposeRenderer();
    this.revision = 0;
    this.hydrating = false;
    this.pending = false;
  }

  @Monitor('surface', 'conversationId')
  onSurfaceUpdate(): void {
    if (this.surface.surfaceId !== this.mountedSurfaceId || this.conversationId !== this.mountedConversationId) {
      this.mountSurface();
      return;
    }
    const update = this.surface.update;
    if (!update || update.revision <= this.revision) return;
    const status = update.status ?? (update.operation === 'close' ? 'closed' : this.status);
    if (update.operation === 'open' && update.messagesV09?.length) {
      this.renderSnapshot(update.messagesV09, update.revision, status);
    } else if (!this.applyUpdate(update.messagesV09 ?? [], update.revision, status)) {
      void this.hydrate();
    }
  }

  private disposeRenderer(): void {
    this.controller?.destroy();
    this.controller = null;
    this.renderers = [];
  }

  @Monitor('colors.light')
  onColorModeChange(): void {
    this.controller?.updateThemeMode(this.colors.light ? ThemeMode.LIGHT : ThemeMode.DARK);
  }

  private renderSnapshot(messages: XopcA2uiPacket[], revision: number, status: string): void {
    this.disposeRenderer();
    this.revision = revision;
    this.status = status;
    this.renderFailed = false;
    if (status === 'closed' || !messages.length || !chatA2uiPacketsMatch(messages, this.surface.surfaceId)) return;
    const controller = SurfaceControllerFactory.createSurfaceController({
      uiContext: this.getUIContext(), catalog: CatalogFactory.basic(),
    });
    controller.registerErrorCallback((code: SurfaceErrorCode, _message: string): void => {
      console.warn(`A2UI surface SDK error ${code}`);
      if (code === SurfaceErrorCode.FALLBACK_WARNING || code === SurfaceErrorCode.SCHEMA_WARNING ||
        code === SurfaceErrorCode.DYNAMIC_VALUE_RESOLVE_FAILED) return;
      this.renderFailed = true;
    });
    controller.registerActionReceiver((raw: string): void => { void this.sendAction(raw); });
    this.controller = controller;
    this.rendererGeneration++;
    this.onColorModeChange();
    const manager = this.getUIContext().getHostContext()?.resourceManager;
    const light = manager?.getColorSync(xopcThemePreview(this.colors.scheme, false).accent.id);
    const dark = manager?.getColorSync(xopcThemePreview(this.colors.scheme, true).accent.id);
    const apply = (packet: XopcA2uiPacket): void => controller.handleMessage(light !== undefined && dark !== undefined
      ? themedChatA2uiPacket(packet, light, dark) : JSON.stringify(packet));
    // The initial model must be available when GenUI first resolves component bindings.
    const create = messages[0];
    const components = messages[1];
    const model = messages[2];
    if (create.createSurface && components?.updateComponents && model?.updateDataModel?.path === '/') {
      apply(create);
      apply(model);
      apply(components);
      for (const packet of messages.slice(3)) apply(packet);
    } else {
      for (const packet of messages) apply(packet);
    }
    this.renderers = [controller];
  }

  private applyUpdate(messages: XopcA2uiPacket[], revision: number, status: string): boolean {
    if (revision <= this.revision) return true;
    if (!this.controller || this.revision === 0 || revision !== this.revision + 1 ||
      !chatA2uiPacketsMatch(messages, this.surface.surfaceId)) return false;
    this.revision = revision;
    this.status = status;
    for (const packet of messages) this.controller.handleMessage(JSON.stringify(packet));
    return true;
  }

  private get path(): string { return '/api/ui-surfaces/' + encodeURIComponent(this.surface.surfaceId); }

  private async hydrate(): Promise<void> {
    if (this.hydrating) return;
    const lifetime = this.lifetime;
    this.hydrating = true;
    try {
      const response = JSON.parse(await gatewaySession.request(this.path + '?version=v0.9')) as A2uiSnapshotReply;
      const saved = response.surface;
      if (this.lifetime !== lifetime || saved.surfaceId !== this.surface.surfaceId ||
        saved.conversationId !== this.conversationId || saved.revision < this.revision) return;
      this.renderSnapshot(saved.messagesV09, saved.revision, saved.status);
      const update = this.surface.update;
      if (update) this.applyUpdate(update.messagesV09 ?? [], update.revision, update.status ?? this.status);
    } catch (_) {
      // An embedded v0.9 delivery remains visible if the snapshot is temporarily unavailable.
    } finally {
      if (this.lifetime === lifetime) this.hydrating = false;
    }
  }

  private async sendAction(raw: string): Promise<void> {
    if (this.pending || this.status !== 'active') return;
    const lifetime = this.lifetime;
    this.pending = true;
    this.actionFailed = false;
    try {
      const envelope = JSON.parse(raw) as A2uiActionEnvelope;
      if (envelope.version !== 'v0.9' || envelope.action.surfaceId !== this.surface.surfaceId) return;
      const result = JSON.parse(await gatewaySession.request(this.path + '/actions', 'POST', raw)) as A2uiActionReply;
      if (this.lifetime !== lifetime || result.surfaceId !== this.surface.surfaceId) return;
      if (!this.applyUpdate(result.messages, result.revision, result.status)) await this.hydrate();
    } catch (_) {
      if (this.lifetime === lifetime) this.actionFailed = true;
    } finally {
      if (this.lifetime === lifetime) this.pending = false;
    }
  }

  build() {
    Column({ space: 4 }) {
      if (this.renderers.length && this.status !== 'closed' && !this.renderFailed) {
        Column() {
          ForEach(this.renderers, (renderer: SurfaceController) => {
            UIRendererComponent({ surfaceController: renderer })
          }, (_renderer: SurfaceController): string => this.mountedSurfaceId + ':' + this.rendererGeneration)
        }.width('100%').enabled(this.status === 'active' && !this.pending)
      } else if (this.surface.fallbackMarkdown) {
        XopcMarkdownView({ content: this.surface.fallbackMarkdown, conversationId: this.conversationId,
          compactReading: true, onNavigate: this.onNavigate })
      }
      if (this.actionFailed) Text($r('app.string.chat_a2ui_action_failed')).fontColor(this.colors.danger)
    }.id('chat-a2ui-' + this.surface.surfaceId).width('100%').alignItems(HorizontalAlign.Start)
      .padding(14).backgroundColor(this.colors.chat.card).borderRadius(this.colors.corner(XOPC_GENERATED_RADIUS_LG))
  }
}
