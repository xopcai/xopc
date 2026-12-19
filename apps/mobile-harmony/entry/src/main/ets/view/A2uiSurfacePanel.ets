import { CatalogFactory, SurfaceController, SurfaceControllerFactory, SurfaceErrorCode,
  ThemeMode, UIRendererComponent } from '@arkui-genius/genui';
import {
  a2uiShouldRenderDrawerLauncher,
  a2uiStatusBadgeKind,
  chatA2uiPacketsMatch,
  formatA2uiReceiptSummary,
  formatA2uiSubmissionTime,
  normalizeA2uiDisplayMode,
  parseA2uiLockedError,
  parseA2uiSubmissionReceipt,
  themedChatA2uiPacket,
  XopcA2uiStatusBadgeKind,
} from '../common/chatA2ui';
import { xopcSheetOptions } from '../common/dialogActions';
import { XOPC_GENERATED_RADIUS_LG } from '../common/generatedTokens';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors, xopcThemePreview } from '../common/themePalette';
import { XopcA2uiPacket, XopcA2uiSurface, XopcUiSurfaceSubmissionReceipt } from '../model/chat';
import { XopcMobileRoute } from '../model/home';
import { gatewaySession } from '../service/gatewaySession';
import { XopcHttpError } from '../service/transport';
import { XopcMarkdownView } from './MarkdownView';
import { XopcSheetHeader } from './MobileComponents';

interface A2uiSnapshot {
  surfaceId: string;
  conversationId: string;
  title?: string;
  preferredDisplayMode?: string;
  revision: number;
  status: string;
  closeReason?: string | null;
  fallbackMarkdown?: string;
  lastSubmission?: XopcUiSurfaceSubmissionReceipt | null;
  messagesV09: XopcA2uiPacket[];
}
interface A2uiSnapshotReply { surface: A2uiSnapshot; }
interface A2uiAction { surfaceId: string; }
interface A2uiActionEnvelope { version: string; action: A2uiAction; }
interface A2uiActionReply {
  surfaceId: string;
  revision: number;
  status: string;
  closeReason?: string | null;
  lastSubmission?: XopcUiSurfaceSubmissionReceipt | null;
  messages?: XopcA2uiPacket[];
}

const EMPTY_A2UI_SURFACE: XopcA2uiSurface = {
  surfaceId: '',
  title: '',
  preferredDisplayMode: 'inline',
  fallbackMarkdown: '',
  status: 'active',
  closeReason: null,
  lastSubmission: null,
  messages: [],
};

@ComponentV2
export struct A2uiSurfacePanel {
  @Param surface: XopcA2uiSurface = EMPTY_A2UI_SURFACE;
  @Param conversationId: string = '';
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Local private renderers: SurfaceController[] = [];
  @Local private title: string = '';
  @Local private preferredDisplayMode: string = 'inline';
  @Local private fallbackMarkdown: string = '';
  @Local private status: string = 'active';
  @Local private closeReason: string | null = null;
  @Local private lastSubmission: XopcUiSurfaceSubmissionReceipt | null = null;
  @Local private sheetOpen: boolean = false;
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
    this.sheetOpen = false;
    this.title = this.surface.title || '';
    this.preferredDisplayMode = normalizeA2uiDisplayMode(this.surface.preferredDisplayMode);
    this.fallbackMarkdown = this.surface.fallbackMarkdown || '';
    this.status = this.surface.status || 'active';
    this.closeReason = this.surface.closeReason ?? null;
    this.lastSubmission = this.surface.lastSubmission ?? null;
    const opened = this.surface.update?.operation === 'open' ? this.surface.update : undefined;
    if (this.surface.update?.title && !this.title) this.title = this.surface.update.title;
    if (this.surface.update?.closeReason !== undefined) this.closeReason = this.surface.update.closeReason ?? null;
    if (this.surface.update?.lastSubmission !== undefined) this.lastSubmission = this.surface.update.lastSubmission ?? null;
    const messages = opened?.messagesV09 ?? this.surface.messages;
    if (messages.length) this.renderSnapshot(messages, opened?.revision ?? 0, opened?.status ?? this.status);
    if (!opened) void this.hydrate();
  }

  aboutToDisappear(): void {
    this.lifetime++;
    this.sheetOpen = false;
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
    if (this.surface.title && !this.title) this.title = this.surface.title;
    if (this.surface.fallbackMarkdown && !this.fallbackMarkdown) this.fallbackMarkdown = this.surface.fallbackMarkdown;
    const nextDisplayMode = normalizeA2uiDisplayMode(this.surface.preferredDisplayMode);
    if (nextDisplayMode !== 'inline' && this.preferredDisplayMode === 'inline') {
      this.preferredDisplayMode = nextDisplayMode;
    }
    const update = this.surface.update;
    if (!update) {
      if (this.surface.status && this.surface.status !== 'active' && this.status === 'active') {
        this.status = this.surface.status;
        if (this.surface.closeReason !== undefined) this.closeReason = this.surface.closeReason ?? null;
        if (this.surface.lastSubmission !== undefined) {
          this.lastSubmission = parseA2uiSubmissionReceipt(this.surface.lastSubmission);
        }
        if (this.status === 'closed') this.disposeRenderer();
      }
      return;
    }
    if (update.revision <= this.revision) return;
    if (update.title) this.title = update.title;
    if (update.closeReason !== undefined) this.closeReason = update.closeReason ?? null;
    if (update.lastSubmission !== undefined) {
      this.lastSubmission = parseA2uiSubmissionReceipt(update.lastSubmission);
    }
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
    if (this.revision === 0 || revision !== this.revision + 1 ||
      !chatA2uiPacketsMatch(messages, this.surface.surfaceId)) return false;
    if (status === 'closed') {
      this.revision = revision;
      this.status = 'closed';
      this.disposeRenderer();
      return true;
    }
    if (!this.controller) return false;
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
      if (!saved || this.lifetime !== lifetime || saved.surfaceId !== this.surface.surfaceId ||
        saved.conversationId !== this.conversationId || saved.revision < this.revision) return;
      if (saved.title) this.title = saved.title.trim();
      if (saved.preferredDisplayMode) this.preferredDisplayMode = normalizeA2uiDisplayMode(saved.preferredDisplayMode);
      if (saved.fallbackMarkdown) this.fallbackMarkdown = saved.fallbackMarkdown;
      if (saved.closeReason !== undefined) this.closeReason = saved.closeReason ?? null;
      if (saved.lastSubmission !== undefined) {
        this.lastSubmission = parseA2uiSubmissionReceipt(saved.lastSubmission);
      }
      this.renderSnapshot(saved.messagesV09 ?? [], saved.revision, saved.status);
      const update = this.surface.update;
      if (update && update.revision > this.revision) {
        if (update.closeReason !== undefined) this.closeReason = update.closeReason ?? null;
        if (update.lastSubmission !== undefined) {
          this.lastSubmission = parseA2uiSubmissionReceipt(update.lastSubmission);
        }
        this.applyUpdate(update.messagesV09 ?? [], update.revision, update.status ?? this.status);
      }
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
      if (envelope.version !== 'v0.9' || !envelope.action || envelope.action.surfaceId !== this.surface.surfaceId) return;
      const result = JSON.parse(await gatewaySession.request(this.path + '/actions', 'POST', raw)) as A2uiActionReply;
      if (this.lifetime !== lifetime || result.surfaceId !== this.surface.surfaceId) return;
      if (result.revision >= this.revision) {
        if (result.closeReason !== undefined) this.closeReason = result.closeReason ?? null;
        if (result.lastSubmission !== undefined) {
          this.lastSubmission = parseA2uiSubmissionReceipt(result.lastSubmission);
        }
      }
      if (!this.applyUpdate(result.messages ?? [], result.revision, result.status)) {
        if (result.revision >= this.revision && result.status) {
          this.status = result.status;
          if (this.status === 'closed') this.disposeRenderer();
        }
        await this.hydrate();
      }
    } catch (err) {
      if (this.lifetime !== lifetime) return;
      const httpErr = err instanceof XopcHttpError ? err : undefined;
      if (httpErr?.status === 409) {
        const locked = parseA2uiLockedError(httpErr.body, this.surface.surfaceId);
        if (locked) {
          if (locked.revision === undefined || locked.revision >= this.revision) {
            if (locked.status) this.status = locked.status;
            if (locked.closeReason !== undefined) this.closeReason = locked.closeReason;
            if (locked.lastSubmission !== undefined) this.lastSubmission = locked.lastSubmission;
            if (this.status === 'closed') this.disposeRenderer();
          }
          this.actionFailed = false;
          void this.hydrate();
          return;
        }
      }
      this.actionFailed = true;
    } finally {
      if (this.lifetime === lifetime) this.pending = false;
    }
  }

  private displayTitle(): ResourceStr {
    const trimmed = this.title.trim();
    return trimmed.length > 0 ? trimmed : $r('app.string.chat_a2ui_default_title');
  }

  private badgeKind(): XopcA2uiStatusBadgeKind {
    return a2uiStatusBadgeKind(this.status, this.closeReason);
  }

  private hasLiveRenderer(): boolean {
    return this.renderers.length > 0 && this.status !== 'closed' && !this.renderFailed;
  }

  private shouldShowDrawerLauncher(): boolean {
    return this.hasLiveRenderer() && a2uiShouldRenderDrawerLauncher(this.preferredDisplayMode, this.status);
  }

  private receiptSummaryResource(): ResourceStr {
    const summary = formatA2uiReceiptSummary(this.lastSubmission, '');
    return summary.length > 0 ? summary : $r('app.string.chat_a2ui_status_submitted');
  }

  private receiptTimeText(): string {
    return formatA2uiSubmissionTime(this.lastSubmission?.submittedAtMs);
  }

  @Builder
  private statusBadge() {
    if (this.badgeKind() === 'submitted') {
      Text($r('app.string.chat_a2ui_status_submitted'))
        .fontSize(11)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.success)
        .backgroundColor(this.colors.successSoft)
        .padding({ left: 8, right: 8, top: 3, bottom: 3 })
        .borderRadius(999)
        .flexShrink(0)
    } else if (this.badgeKind() === 'superseded') {
      Text($r('app.string.chat_a2ui_status_superseded'))
        .fontSize(11)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.secondary)
        .backgroundColor(this.colors.input)
        .padding({ left: 8, right: 8, top: 3, bottom: 3 })
        .borderRadius(999)
        .flexShrink(0)
    } else if (this.badgeKind() === 'closed') {
      Text($r('app.string.chat_a2ui_status_closed'))
        .fontSize(11)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.secondary)
        .backgroundColor(this.colors.input)
        .padding({ left: 8, right: 8, top: 3, bottom: 3 })
        .borderRadius(999)
        .flexShrink(0)
    }
  }

  @Builder
  private receiptBar() {
    if (this.status === 'submitted') {
      Row({ space: 8 }) {
        SymbolGlyph($r('sys.symbol.checkmark_circle_fill'))
          .fontSize(15)
          .fontColor([this.colors.success])
          .flexShrink(0)
        Text(this.receiptSummaryResource())
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.success)
          .layoutWeight(1)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.receiptTimeText().length > 0) {
          Text(this.receiptTimeText())
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .flexShrink(0)
        }
      }
      .id('chat-a2ui-receipt-' + this.surface.surfaceId)
      .width('100%')
      .padding({ left: 10, right: 10, top: 8, bottom: 8 })
      .borderRadius(this.colors.corner(10))
      .backgroundColor(this.colors.successSoft)
      .alignItems(VerticalAlign.Center)
    }
  }

  @Builder
  private liveRendererBody(suffix: string) {
    Column() {
      ForEach(this.renderers, (renderer: SurfaceController) => {
        UIRendererComponent({ surfaceController: renderer })
      }, (_renderer: SurfaceController): string => this.mountedSurfaceId + ':' + this.rendererGeneration + ':' + suffix)
    }
    .width('100%')
    .enabled(this.status === 'active' && !this.pending)
    .hitTestBehavior(this.status === 'active' && !this.pending ? HitTestMode.Default : HitTestMode.None)
    .opacity(this.status !== 'active' ? 0.72 : 1)
  }

  @Builder
  private fallbackBody() {
    Column() {
      XopcMarkdownView({
        content: this.fallbackMarkdown,
        conversationId: this.conversationId,
        compactReading: true,
        onNavigate: this.onNavigate,
      })
    }
    .width('100%')
    .enabled(this.status === 'active')
    .hitTestBehavior(this.status === 'active' ? HitTestMode.Default : HitTestMode.None)
    .opacity(this.status !== 'active' ? 0.72 : 1)
  }

  @Builder
  private surfaceSheet() {
    Column() {
      XopcSheetHeader({
        heading: this.displayTitle(),
        closeId: 'chat-a2ui-sheet-close-' + this.surface.surfaceId,
        onClose: (): void => { this.sheetOpen = false; },
      })
      Scroll() {
        Column({ space: 12 }) {
          if (this.badgeKind() !== 'active') {
            Row() {
              this.statusBadge()
            }.width('100%')
          }
          if (this.hasLiveRenderer()) {
            this.liveRendererBody('sheet')
          } else if (this.fallbackMarkdown) {
            this.fallbackBody()
          }
          this.receiptBar()
          if (this.actionFailed) {
            Text($r('app.string.chat_a2ui_action_failed'))
              .fontSize(13)
              .fontColor(this.colors.danger)
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 4, bottom: 24 })
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .layoutWeight(1)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.colors.panel)
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text(this.displayTitle())
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        this.statusBadge()
        if (this.hasLiveRenderer() && !this.shouldShowDrawerLauncher()) {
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
          .id('chat-a2ui-expand-' + this.surface.surfaceId)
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

      if (this.sheetOpen) {
        Text($r('app.string.chat_a2ui_opened_in_sheet'))
          .fontSize(13)
          .fontColor(this.colors.secondary)
          .padding({ top: 4, bottom: 4 })
      } else if (this.shouldShowDrawerLauncher()) {
        Column({ space: 10 }) {
          Text(this.fallbackMarkdown || $r('app.string.chat_a2ui_drawer_hint'))
            .fontSize(13)
            .fontColor(this.colors.secondary)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
          Button($r('app.string.chat_a2ui_open_drawer'), { type: ButtonType.Normal })
            .id('chat-a2ui-open-drawer-' + this.surface.surfaceId)
            .width('100%')
            .height(40)
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
            .backgroundColor(this.colors.accent)
            .borderRadius(this.colors.corner(10))
            .clipShape(this.colors.cornerClip(10))
            .clickEffect(xopcClickEffect())
            .onClick((): void => { this.sheetOpen = true; })
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      } else if (this.hasLiveRenderer()) {
        this.liveRendererBody('inline')
      } else if (this.fallbackMarkdown) {
        this.fallbackBody()
      }

      this.receiptBar()

      if (this.actionFailed) {
        Text($r('app.string.chat_a2ui_action_failed'))
          .fontSize(13)
          .fontColor(this.colors.danger)
      }
    }
    .id('chat-a2ui-' + this.surface.surfaceId)
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(14)
    .backgroundColor(this.colors.chat.card)
    .borderRadius(this.colors.corner(XOPC_GENERATED_RADIUS_LG))
    .bindSheet($$this.sheetOpen, this.surfaceSheet, xopcSheetOptions('large'))
  }
}
