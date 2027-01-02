import { webview } from '@kit.ArkWeb';
import { util } from '@kit.ArkTS';
import {
  buildChatPreviewDocumentHtml,
  clampChatPreviewHeight,
  isInitialDataHtmlUrl,
  isSandboxedWebUrlAllowed,
} from '../common/chatRichUi';
import { xopcToast } from '../common/dialogActions';
import { XOPC_GENERATED_RADIUS_LG } from '../common/generatedTokens';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatPreviewSurface } from '../model/chat';
import { gatewaySession } from '../service/gatewaySession';
import { XopcSheetHeader } from './MobileComponents';

interface ChatPreviewRevisionPayload {
  previewId: string;
  sourceHash: string;
  markup: string;
  styles: string;
  script: string;
  createdAt?: number;
}

interface ChatPreviewRevisionReply {
  revision: ChatPreviewRevisionPayload;
}

interface ChatPreviewPromoteBody {
  sourceHash: string;
}

interface ChatPreviewSubmitBody {
  summary: string;
}

interface ChatPreviewPromotedApp {
  id: string;
  title?: string;
}

interface ChatPreviewPromoteReply {
  app: ChatPreviewPromotedApp;
}

interface ChatPreviewBridgeMessage {
  type?: string;
  height?: number;
}

class ChatPreviewJsProxy {
  private receive: (raw: string) => void;
  constructor(receive: (raw: string) => void) { this.receive = receive; }
  postMessage(raw: string): void { this.receive(raw); }
}

const EMPTY_PREVIEW: XopcChatPreviewSurface = {
  id: '',
  title: '',
  sourceHash: '',
  preferredHeight: 480,
};

@ComponentV2
struct ChatPreviewWebCanvas {
  @Param markup: string = '';
  @Param styles: string = '';
  @Param script: string = '';
  @Param frameHeight: number = 480;
  @Param fillContainer: boolean = false;
  @Event onMeasuredHeight: (height: number) => void = (_height: number): void => {};
  @Event onRenderError: () => void = (): void => {};
  @Local private colors: XopcThemeColors = appThemeColors;
  private controller: webview.WebviewController = new webview.WebviewController();
  private controllerReady: boolean = false;
  private allowInitialLoad: boolean = false;
  private hasLoadedDoc: boolean = false;
  private loadedDark: boolean = false;
  private loadedMarkup: string = '';
  private loadedStyles: string = '';
  private loadedScript: string = '';
  private proxy: ChatPreviewJsProxy = new ChatPreviewJsProxy((raw: string): void => {
    this.handleBridgeMessage(raw);
  });

  private handleBridgeMessage(raw: string): void {
    if (!this.controllerReady || !raw || raw.length > 16384) return;
    try {
      const msg = JSON.parse(raw) as ChatPreviewBridgeMessage;
      if (msg.type === 'resize' && typeof msg.height === 'number' && Number.isFinite(msg.height)) {
        this.onMeasuredHeight(clampChatPreviewHeight(msg.height));
      }
    } catch (_) {}
  }

  private isCurrentDocLoaded(): boolean {
    return this.hasLoadedDoc
      && this.loadedDark === !this.colors.light
      && this.loadedMarkup === this.markup
      && this.loadedStyles === this.styles
      && this.loadedScript === this.script;
  }

  private loadDocument(force: boolean = false): void {
    if (!this.controllerReady) return;
    if (!force && this.isCurrentDocLoaded()) return;
    try {
      const dark = !this.colors.light;
      const html = buildChatPreviewDocumentHtml(this.markup, this.styles, this.script, dark);
      const bytes = new util.TextEncoder().encodeInto(html);
      const encoded = new util.Base64Helper().encodeToStringSync(bytes);
      this.allowInitialLoad = true;
      this.hasLoadedDoc = true;
      this.loadedDark = dark;
      this.loadedMarkup = this.markup;
      this.loadedStyles = this.styles;
      this.loadedScript = this.script;
      this.controller.loadData(encoded, 'text/html', 'base64');
    } catch (_) {
      this.allowInitialLoad = false;
      this.hasLoadedDoc = false;
      this.onRenderError();
    }
  }

  @Monitor('markup', 'styles', 'script', 'colors.light')
  onContentOrThemeChanged(): void {
    this.loadDocument(false);
  }

  aboutToDisappear(): void {
    this.controllerReady = false;
    this.allowInitialLoad = false;
    this.hasLoadedDoc = false;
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
      .onlineImageAccess(false)
      .mixedMode(MixedMode.None)
      .horizontalScrollBarAccess(false)
      .verticalScrollBarAccess(this.fillContainer)
      .javaScriptProxy({
        object: this.proxy,
        name: 'XopcChatPreviewBridge',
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
        this.allowInitialLoad = false;
        this.hasLoadedDoc = false;
        this.onRenderError();
      })
  }
}

@ComponentV2
export struct ChatPreviewPanel {
  @Param preview: XopcChatPreviewSurface = EMPTY_PREVIEW;
  @Local private colors: XopcThemeColors = appThemeColors;
  @Local private loading: boolean = true;
  @Local private loadFailed: boolean = false;
  @Local private markup: string = '';
  @Local private styles: string = '';
  @Local private script: string = '';
  @Local private frameHeight: number = 480;
  @Local private sheetOpen: boolean = false;
  @Local private promoting: boolean = false;
  @Local private promotedAppId: string = '';
  @Local private promoteFailed: boolean = false;
  @Local private submitting: boolean = false;
  @Local private completed: boolean = false;
  private mountedKey: string = '';
  private lifetime: number = 0;
  private loadSeq: number = 0;

  aboutToAppear(): void {
    this.mountPreview();
  }

  aboutToDisappear(): void {
    this.lifetime++;
    this.loadSeq++;
    this.sheetOpen = false;
  }

  @Monitor('preview')
  onPreviewChanged(): void {
    const nextKey = this.preview.id + ':' + this.preview.sourceHash;
    if (nextKey !== this.mountedKey) {
      this.mountPreview();
    }
  }

  private mountPreview(): void {
    this.lifetime++;
    this.loadSeq++;
    this.mountedKey = this.preview.id + ':' + this.preview.sourceHash;
    this.frameHeight = clampChatPreviewHeight(this.preview.preferredHeight);
    this.sheetOpen = false;
    this.loading = true;
    this.loadFailed = false;
    this.markup = '';
    this.styles = '';
    this.script = '';
    this.promoting = false;
    this.promotedAppId = '';
    this.promoteFailed = false;
    this.submitting = false;
    this.completed = false;
    void this.fetchRevision();
  }

  private async fetchRevision(): Promise<void> {
    if (!this.preview.id || !this.preview.sourceHash) {
      this.loading = false;
      this.loadFailed = true;
      return;
    }
    const lifetime = this.lifetime;
    const seq = ++this.loadSeq;
    this.loading = true;
    this.loadFailed = false;
    const path = '/api/chat-previews/' + encodeURIComponent(this.preview.id)
      + '/revisions/' + encodeURIComponent(this.preview.sourceHash);
    try {
      const reply = JSON.parse(await gatewaySession.request(path)) as ChatPreviewRevisionReply;
      if (this.lifetime !== lifetime || this.loadSeq !== seq) return;
      const rev = reply.revision;
      if (!rev || typeof rev.markup !== 'string') {
        this.loadFailed = true;
        return;
      }
      this.markup = rev.markup;
      this.styles = typeof rev.styles === 'string' ? rev.styles : '';
      this.script = typeof rev.script === 'string' ? rev.script : '';
      this.loadFailed = false;
    } catch (_) {
      if (this.lifetime === lifetime && this.loadSeq === seq) this.loadFailed = true;
    } finally {
      if (this.lifetime === lifetime && this.loadSeq === seq) this.loading = false;
    }
  }

  private async promoteToApp(): Promise<void> {
    if (this.promoting || this.promotedAppId.length > 0 || !this.preview.id || !this.preview.sourceHash) return;
    const lifetime = this.lifetime;
    this.promoting = true;
    this.promoteFailed = false;
    const path = '/api/chat-previews/' + encodeURIComponent(this.preview.id) + '/promote';
    const body: ChatPreviewPromoteBody = { sourceHash: this.preview.sourceHash };
    try {
      const reply = JSON.parse(await gatewaySession.request(path, 'POST', JSON.stringify(body))) as ChatPreviewPromoteReply;
      if (this.lifetime !== lifetime) return;
      this.promotedAppId = reply.app?.id || 'saved';
      xopcToast(this.getUIContext(), $r('app.string.chat_preview_saved_as_app'));
    } catch (_) {
      if (this.lifetime === lifetime) this.promoteFailed = true;
    } finally {
      if (this.lifetime === lifetime) this.promoting = false;
    }
  }

  private async completePreview(): Promise<void> {
    if (this.submitting || this.completed || !this.preview.id) return;
    const lifetime = this.lifetime;
    this.submitting = true;
    const path = '/api/chat-previews/' + encodeURIComponent(this.preview.id) + '/submit';
    const title = this.preview.title.trim() || 'Interactive preview';
    const body: ChatPreviewSubmitBody = { summary: 'Completed "' + title + '".' };
    try {
      await gatewaySession.request(path, 'POST', JSON.stringify(body));
      if (this.lifetime !== lifetime) return;
      this.completed = true;
      this.sheetOpen = false;
      xopcToast(this.getUIContext(), $r('app.string.chat_preview_completed'));
    } catch (_) {
      // Keep preview open if submission fails transiently.
    } finally {
      if (this.lifetime === lifetime) this.submitting = false;
    }
  }

  private displayTitle(): ResourceStr {
    const trimmed = this.preview.title.trim();
    return trimmed.length > 0 ? trimmed : $r('app.string.chat_preview_default_title');
  }

  @Builder
  private loadingSkeleton() {
    Column({ space: 10 }) {
      Row()
        .width('45%')
        .height(14)
        .borderRadius(7)
        .backgroundColor(this.colors.input)
      Row()
        .width('100%')
        .height(120)
        .borderRadius(this.colors.corner(10))
        .backgroundColor(this.colors.input)
      Row()
        .width('70%')
        .height(14)
        .borderRadius(7)
        .backgroundColor(this.colors.input)
    }
    .width('100%')
    .padding({ top: 6, bottom: 6 })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private promoteActionRow(idSuffix: string) {
    Row({ space: 8 }) {
      if (this.completed) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.checkmark_circle_fill'))
            .fontSize(14)
            .fontColor([this.colors.success])
          Text($r('app.string.chat_preview_completed'))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.success)
        }
        .id('chat-preview-completed-' + this.preview.id + '-' + idSuffix)
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .borderRadius(999)
        .backgroundColor(this.colors.successSoft)
        .alignItems(VerticalAlign.Center)
      } else {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            if (this.submitting) {
              LoadingProgress().width(14).height(14).color(this.colors.onAccent)
            } else {
              SymbolGlyph($r('sys.symbol.checkmark_circle'))
                .fontSize(13)
                .fontColor([this.colors.onAccent])
            }
            Text($r('app.string.chat_preview_complete'))
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.onAccent)
          }.alignItems(VerticalAlign.Center)
        }
        .id('chat-preview-complete-' + this.preview.id + '-' + idSuffix)
        .height(36)
        .padding({ left: 12, right: 12 })
        .backgroundColor(this.colors.accent)
        .borderRadius(this.colors.corner(10))
        .clipShape(this.colors.cornerClip(10))
        .enabled(!this.submitting && !this.loading && !this.loadFailed)
        .clickEffect(xopcClickEffect())
        .onClick((): void => { void this.completePreview(); })
      }
      if (this.promotedAppId.length > 0) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.checkmark_circle_fill'))
            .fontSize(14)
            .fontColor([this.colors.success])
          Text($r('app.string.chat_preview_saved_as_app'))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.success)
        }
        .id('chat-preview-saved-' + this.preview.id + '-' + idSuffix)
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .borderRadius(999)
        .backgroundColor(this.colors.successSoft)
        .alignItems(VerticalAlign.Center)
      } else {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            if (this.promoting) {
              LoadingProgress().width(14).height(14).color(this.colors.accent)
            } else {
              SymbolGlyph($r('sys.symbol.plus'))
                .fontSize(13)
                .fontColor([this.colors.accent])
            }
            Text(this.promoting
              ? $r('app.string.chat_preview_saving_app')
              : $r('app.string.chat_preview_save_as_app'))
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.accent)
          }.alignItems(VerticalAlign.Center)
        }
        .id('chat-preview-promote-' + this.preview.id + '-' + idSuffix)
        .height(34)
        .padding({ left: 12, right: 12 })
        .backgroundColor(this.colors.accentSoft)
        .borderRadius(this.colors.corner(10))
        .clipShape(this.colors.cornerClip(10))
        .enabled(!this.promoting && !this.loading && !this.loadFailed)
        .clickEffect(xopcClickEffect())
        .onClick((): void => { void this.promoteToApp(); })
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  private previewSheet() {
    Column({ space: 0 }) {
      Row({ space: 8 }) {
        XopcSheetHeader({
          heading: this.displayTitle(),
          closeId: 'chat-preview-sheet-close-' + this.preview.id,
          onClose: (): void => { this.sheetOpen = false; },
        })
          .layoutWeight(1)
        Button($r('app.string.chat_preview_reload'), { type: ButtonType.Normal })
          .id('chat-preview-sheet-reload-' + this.preview.id)
          .height(32)
          .padding({ left: 10, right: 10 })
          .margin({ right: 12 })
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.secondary)
          .backgroundColor(this.colors.input)
          .borderRadius(this.colors.corner(8))
          .clickEffect(xopcClickEffect())
          .onClick((): void => { void this.fetchRevision(); })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      Column() {
        if (!this.loading && !this.loadFailed && !this.completed) {
          ChatPreviewWebCanvas({
            markup: this.markup,
            styles: this.styles,
            script: this.script,
            frameHeight: this.frameHeight,
            fillContainer: true,
            onRenderError: (): void => { this.loadFailed = true; },
          })
        }
      }
      .width('100%')
      .layoutWeight(1)
      .clip(true)

      if (this.promoteFailed) {
        Text($r('app.string.chat_preview_save_failed'))
          .fontSize(12)
          .fontColor(this.colors.danger)
          .padding({ left: 16, right: 16, top: 6 })
      }
      Row() {
        this.promoteActionRow('sheet')
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 10, bottom: 16 })
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.colors.panel)
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 8 }) {
        Text(this.displayTitle())
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (!this.loading && !this.loadFailed && !this.completed) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.arrow_clockwise'))
              .fontSize(14)
              .fontColor([this.colors.secondary])
          }
          .id('chat-preview-reload-' + this.preview.id)
          .width(32)
          .height(32)
          .padding(0)
          .backgroundColor(this.colors.input)
          .responseRegion({ x: -6, y: -6, width: 44, height: 44 })
          .accessibilityText($r('app.string.chat_preview_reload'))
          .clickEffect(xopcClickEffect())
          .onClick((): void => { void this.fetchRevision(); })
          Button({ type: ButtonType.Normal }) {
            Row({ space: 4 }) {
              SymbolGlyph($r('sys.symbol.arrow_up_left_and_arrow_down_right'))
                .fontSize(12)
                .fontColor([this.colors.accent])
              Text($r('app.string.chat_preview_fullscreen'))
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.accent)
            }.alignItems(VerticalAlign.Center)
          }
          .id('chat-preview-expand-' + this.preview.id)
          .height(32)
          .padding({ left: 10, right: 10 })
          .backgroundColor(this.colors.accentSoft)
          .borderRadius(999)
          .clickEffect(xopcClickEffect())
          .onClick((): void => { this.sheetOpen = true; })
        }
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      .alignItems(VerticalAlign.Center)

      Row().width('100%').height(0.5).backgroundColor(this.colors.border)

      if (this.loading) {
        Column() {
          this.loadingSkeleton()
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 6, bottom: 6 })
      } else if (this.loadFailed) {
        Column({ space: 8 }) {
          Text($r('app.string.chat_preview_load_failed'))
            .fontSize(13)
            .fontColor(this.colors.secondary)
          Button($r('app.string.retry'), { type: ButtonType.Normal })
            .id('chat-preview-retry-' + this.preview.id)
            .height(34)
            .padding({ left: 12, right: 12 })
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
            .backgroundColor(this.colors.accentSoft)
            .borderRadius(this.colors.corner(8))
            .clickEffect(xopcClickEffect())
            .onClick((): void => { void this.fetchRevision(); })
        }
        .width('100%')
        .padding(12)
        .alignItems(HorizontalAlign.Start)
      } else if (this.sheetOpen) {
        Text($r('app.string.chat_preview_opened_in_sheet'))
          .fontSize(13)
          .fontColor(this.colors.secondary)
          .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      } else {
        Column() {
          ChatPreviewWebCanvas({
            markup: this.markup,
            styles: this.styles,
            script: this.script,
            frameHeight: this.frameHeight,
            fillContainer: false,
            onMeasuredHeight: (height: number): void => { this.frameHeight = height; },
            onRenderError: (): void => { this.loadFailed = true; },
          })
        }
        .width('100%')
        .backgroundColor(this.colors.panel)
      }

      if (!this.loading && !this.loadFailed) {
        Row().width('100%').height(0.5).backgroundColor(this.colors.border)
        Column({ space: 6 }) {
          this.promoteActionRow('inline')
          if (this.promoteFailed) {
            Text($r('app.string.chat_preview_save_failed'))
              .fontSize(12)
              .fontColor(this.colors.danger)
          }
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
        .alignItems(HorizontalAlign.Start)
      } else if (this.promoteFailed) {
        Text($r('app.string.chat_preview_save_failed'))
          .fontSize(12)
          .fontColor(this.colors.danger)
          .padding({ left: 12, right: 12, bottom: 10 })
      }
    }
    .id('chat-preview-' + this.preview.id)
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .backgroundColor(this.colors.chat.card)
    .borderRadius(this.colors.corner(XOPC_GENERATED_RADIUS_LG))
    .clipShape(this.colors.cornerClip(XOPC_GENERATED_RADIUS_LG))
    .bindContentCover($$this.sheetOpen, this.previewSheet, {
      modalTransition: ModalTransition.DEFAULT,
      enableSafeArea: true,
      onWillDismiss: (_action: DismissContentCoverAction): void => { this.sheetOpen = false; },
    })
  }
}
