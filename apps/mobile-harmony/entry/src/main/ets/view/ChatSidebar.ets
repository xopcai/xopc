import { deviceInfo } from '@kit.BasicServicesKit';
import { vibrator } from '@kit.SensorServiceKit';
import { xopcConfirmDialog, xopcSheetOptions } from '../common/dialogActions';
import { XOPC_MOTION_EXIT_MS, XOPC_MOTION_MICRO_MS, xopcClickEffect, xopcStandardCurve } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcConversationUnreadItem } from '../model/assistant';
import { XopcMobileRoute } from '../model/home';
import { XopcSessionItem } from '../model/chat';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { resolveSessionRowActiveRun, resolveSessionRowUnreadCount } from '../viewmodel/assistantViewModel';
import { XopcConversationShare } from './ConversationShare';
import { XopcSessionRenameForm } from './SessionRenameForm';

const SIDEBAR_TAP_SLOP_VP = 8;

class XopcSidebarMenuAccessibility implements AttributeModifier<ButtonAttribute> {
  private open: () => void;

  constructor(open: () => void) {
    this.open = open;
  }

  applyNormalAttribute(button: ButtonAttribute): void {
    if (deviceInfo.sdkApiVersion >= 26) {
      button.accessibilityCustomActions([{ name: $r('app.string.sidebar_conversation_actions'), onAction: this.open }]);
    }
  }
}

@ComponentV2
export struct XopcChatSidebar {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param reveal: number = 1;
  @Param drawerWidth: number = 0;
  @Param interactive: boolean = false;
  @Param recentConversations: XopcSessionItem[] = [];
  @Param selectedConversationId: string = '';
  @Param recentLoading: boolean = false;
  @Param recentHasMore: boolean = false;
  @Param recentError: boolean = false;
  @Param actionsBusy: boolean = false;
  @Param actionError: string = '';
  @Param dismissMenuRevision: number = 0;
  @Param unreadByConversation: Map<string, XopcConversationUnreadItem> = new Map<string, XopcConversationUnreadItem>();
  @Param unreadVersion: number = 0;
  @Param unreadSummaryLoaded: boolean = false;
  @Event onMarkRead: (id: string, transcriptId: string, seq: number) => void =
    (_id: string, _transcriptId: string, _seq: number): void => {};
  @Event onRename: (id: string, name: string) => Promise<boolean> =
    async (_id: string, _name: string): Promise<boolean> => false;
  @Event onMutate: (item: XopcSessionItem, action: string) => void =
    (_item: XopcSessionItem, _action: string): void => {};
  @Event onMenuVisibilityChange: (open: boolean) => void = (_open: boolean): void => {};
  @Local menuConversation: XopcSessionItem | undefined = undefined;
  @Local menuClosing: boolean = false;
  @Local menuOffsetX: number = 0;
  @Local menuOffsetY: number = 0;
  @Local menuWidth: number = 220;
  @Local menuHeight: number = 0;
  @Local renameOpen: boolean = false;
  @Local shareOpen: boolean = false;
  @Local renameText: string = '';
  @Local renameAttempted: boolean = false;
  @Local actionItemKey: string = '';
  @Event onOpenConversation: (id: string) => void = (_id: string): void => {};
  @Event onLoadMore: () => void = (): void => {};
  @Event onRetry: () => void = (): void => {};
  @Event onClose: () => void = (): void => {};
  @Event onDismissDrag: (offset: number) => void = (_offset: number): void => {};
  @Event onDismissEnd: (offset: number, velocity: number) => void = (_offset: number, _velocity: number): void => {};
  @Event onNew: () => void = (): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};

  private go(page: string): void {
    this.onNavigate({ page, itemId: '' });
  }

  private titleFor(item: XopcSessionItem): string {
    return item.name?.trim() || item.title?.trim() || item.displayName?.trim() || '';
  }

  private unreadFor(item: XopcSessionItem): XopcConversationUnreadItem | undefined {
    const _version = this.unreadVersion;
    return this.unreadByConversation.get(item.key);
  }

  private unreadCountFor(item: XopcSessionItem): number {
    return resolveSessionRowUnreadCount(this.unreadFor(item), item.unreadCount, this.unreadSummaryLoaded);
  }

  private unreadDescriptionFor(item: XopcSessionItem): string {
    const count = this.unreadCountFor(item);
    if (count <= 0) return '';
    return this.getUIContext().getHostContext()?.resourceManager
      .getStringSync($r('app.string.assistant_unread_messages').id, count) ?? '';
  }

  private canMarkRead(item: XopcSessionItem): boolean {
    const live = this.unreadFor(item);
    return !!(live?.transcriptId || item.transcriptId) &&
      resolveSessionRowUnreadCount(live, item.unreadCount, this.unreadSummaryLoaded) > 0;
  }

  private canDelete(item: XopcSessionItem): boolean {
    return !resolveSessionRowActiveRun(this.unreadFor(item), item.hasActiveRun, this.unreadSummaryLoaded);
  }

  private openMenu(item: XopcSessionItem, haptic: boolean = false): void {
    if (!this.interactive || this.menuConversation || this.menuClosing || this.actionsBusy) return;
    const context = this.getUIContext();
    const components = context.getComponentUtils();
    const host = components.getRectangleById('chat-sidebar-layer');
    const list = components.getRectangleById('chat-sidebar-list');
    const row = components.getRectangleById('chat-sidebar-conversation-' + item.key);
    if (!host.size.width || !list.size.height || !row.size.height) return;
    const width = context.px2vp(list.size.width);
    const top = context.px2vp(list.windowOffset.y - host.windowOffset.y);
    const bottom = top + context.px2vp(list.size.height);
    const rowTop = context.px2vp(row.windowOffset.y - host.windowOffset.y);
    const below = rowTop + context.px2vp(row.size.height) + 6;
    this.menuWidth = Math.min(220, width);
    this.menuHeight = Math.min(this.canMarkRead(item) ? 276 : 232, bottom - top);
    const above = rowTop - this.menuHeight - 6;
    this.menuOffsetX = context.px2vp(list.windowOffset.x - host.windowOffset.x);
    this.menuOffsetY = Math.max(top, Math.min(bottom - this.menuHeight,
      below + this.menuHeight <= bottom || above < top ? below : above));
    this.menuConversation = item;
    this.onMenuVisibilityChange(true);
    if (haptic) {
      vibrator.startVibration({ type: 'time', duration: 12 }, { id: 0, usage: 'touch' }).catch((): void => {});
    }
  }

  @Monitor('dismissMenuRevision')
  onDismissMenuRequest(): void {
    this.dismissMenu();
  }

  private dismissMenu(action: string = ''): void {
    const item = this.menuConversation;
    if (!item || this.menuClosing) return;
    this.menuClosing = true;
    this.menuConversation = undefined;
    const immediate = action === 'mark-read' || action === 'pin' || action === 'unpin' || action === 'archive';
    if (immediate) void this.performMenuAction(item, action);
    const delay = this.layout.reduceMotion ? 0 : XOPC_MOTION_MICRO_MS;
    setTimeout((): void => {
      this.menuClosing = false;
      this.onMenuVisibilityChange(false);
      if (action && !immediate) void this.performMenuAction(item, action);
    }, delay);
  }

  private menuTransition(): TransitionEffect {
    if (this.layout.reduceMotion) return TransitionEffect.IDENTITY;
    return TransitionEffect.asymmetric(
      TransitionEffect.opacity(0).combine(TransitionEffect.scale({ x: 0.97, y: 0.97 }))
        .animation({ duration: XOPC_MOTION_EXIT_MS, curve: xopcStandardCurve() }),
      TransitionEffect.opacity(0).combine(TransitionEffect.scale({ x: 0.97, y: 0.97 }))
        .animation({ duration: XOPC_MOTION_MICRO_MS, curve: xopcStandardCurve() }),
    );
  }

  private async performMenuAction(item: XopcSessionItem, action: string): Promise<void> {
    if (!this.interactive || this.actionsBusy || !action) return;
    if (action === 'mark-read') {
      const live = this.unreadFor(item);
      const transcript = live?.transcriptId || item.transcriptId || '';
      if (transcript) this.onMarkRead(item.key, transcript, live?.lastSeq ?? item.lastSeq ?? 0);
      return;
    }
    if (action === 'share' || action === 'rename') {
      this.actionItemKey = item.key;
      if (action === 'share') this.shareOpen = true;
      else {
        this.renameText = this.titleFor(item);
        this.renameAttempted = false;
        this.renameOpen = true;
      }
      return;
    }
    if (action === 'delete') {
      if (!this.canDelete(item)) return;
      const confirmed = await xopcConfirmDialog(this.getUIContext(), {
        title: $r('app.string.delete'),
        message: $r('app.string.sidebar_delete_conversation', this.titleFor(item)),
        confirmLabel: $r('app.string.delete'),
        destructive: true,
      });
      if (!confirmed || !this.interactive || !this.canDelete(item)) return;
    }
    this.onMutate(item, action);
  }

  @Builder
  menuItem(action: string, label: Resource, icon: Resource, allowed: boolean = true) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 10 }) {
        SymbolGlyph(icon).fontSize(19)
          .fontColor([action === 'delete' ? this.colors.danger : this.colors.foreground])
          .accessibilityLevel('no')
        Text(label).fontSize(16).fontColor(action === 'delete' ? this.colors.danger : this.colors.foreground)
      }.width('100%').alignItems(VerticalAlign.Center)
    }.id('chat-sidebar-action-' + action).height(44).width('100%')
      .padding({ left: 14, right: 14 }).borderRadius(0)
      .backgroundColor(Color.Transparent).accessibilityText(label)
      .enabled(allowed)
      .opacity(allowed ? 1 : 0.38)
      .onClick((): void => { this.dismissMenu(action); })
  }

  @Builder
  conversationMenu(item: XopcSessionItem) {
    Scroll() {
      Column() {
        if (this.canMarkRead(item)) {
          this.menuItem('mark-read', $r('app.string.sessions_mark_read'), $r('sys.symbol.checkmark_circle'))
        }
        if (item.status === 'pinned') {
          this.menuItem('unpin', $r('app.string.unpin'), $r('sys.symbol.pin'))
        } else {
          this.menuItem('pin', $r('app.string.pin'), $r('sys.symbol.pin'))
        }
        this.menuItem('rename', $r('app.string.sessions_rename'), $r('sys.symbol.pencil_line'))
        this.menuItem('share', $r('app.string.chat_share'), $r('sys.symbol.share'))
        this.menuItem('archive', $r('app.string.archive'), $r('sys.symbol.archivebox'))
        this.menuItem('delete', $r('app.string.delete'), $r('sys.symbol.trash'), this.canDelete(item))
      }.width('100%').padding({ top: 6, bottom: 6 })
    }.id('chat-sidebar-conversation-menu').width(this.menuWidth).height(this.menuHeight)
      .backgroundColor(this.colors.panel).scrollBar(BarState.Off)
      .borderRadius(this.colors.corner(18)).clip(true)
      .position({ x: this.menuOffsetX, y: this.menuOffsetY })
      .transition(this.menuTransition())
  }

  @Builder
  renameSheet() {
    XopcSessionRenameForm({
      name: this.renameText, busy: this.actionsBusy, error: this.renameAttempted ? this.actionError : '',
      onChange: (name: string): void => { this.renameText = name; },
      onCancel: (): void => { this.renameOpen = false; },
      onSave: async (): Promise<void> => {
        this.renameAttempted = true;
        if (await this.onRename(this.actionItemKey, this.renameText)) this.renameOpen = false;
      },
    })
  }

  @Builder
  shareSheet() {
    XopcConversationShare({ conversationId: this.actionItemKey, onClose: (): void => { this.shareOpen = false; } })
  }

  @Builder
  sectionHeading(label: Resource) {
    Text(label).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
      .width('100%').padding({ left: 12, top: 10, bottom: 4 })
  }

  @Builder
  historyEntry(item: XopcSessionItem) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 8 }) {
        Text(this.titleFor(item) || $r('app.string.sessions'))
          .fontSize(15).fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          .fontWeight(this.selectedConversationId === item.key ? FontWeight.Medium : FontWeight.Normal)
          .layoutWeight(1).textAlign(TextAlign.Start)
        if (this.unreadCountFor(item) > 0) {
          Circle().width(7).height(7).fill(this.colors.accent).accessibilityLevel('no')
        }
      }.width('100%').alignItems(VerticalAlign.Center)
    }.id('chat-sidebar-conversation-' + item.key).width('100%').height(44)
      .backgroundColor(this.menuConversation?.key === item.key ? this.colors.active
        : this.selectedConversationId === item.key ? this.colors.accentSoft : Color.Transparent)
      .borderRadius(this.colors.corner(10)).padding({ left: 12, right: 12 })
      .accessibilitySelected(this.selectedConversationId === item.key)
      .accessibilityDescription(this.unreadDescriptionFor(item))
      .attributeModifier(new XopcSidebarMenuAccessibility((): void => { this.openMenu(item); }))
      .onClick((): void => { this.onOpenConversation(item.key); }, SIDEBAR_TAP_SLOP_VP)
      .onMouse((event: MouseEvent): void => {
        if (event.button === MouseButton.Right && event.action === MouseAction.Release) {
          event.stopPropagation();
          this.openMenu(item);
        }
      })
      .gesture(LongPressGesture({ duration: 300, repeat: false }).onAction((): void => { this.openMenu(item, true); }))
  }

  @Builder
  sidebarIcon(icon: Resource, label: Resource, id: string, action: () => void) {
    Button({ type: ButtonType.Circle }) {
      Image(icon).width(22).height(22)
        .fillColor(this.colors.foreground)
        .accessibilityLevel('no')
    }.id(id).width(44).height(44).padding(0).backgroundColor(Color.Transparent)
      .accessibilityText(label).clickEffect(xopcClickEffect())
      .onClick((): void => { action(); }, SIDEBAR_TAP_SLOP_VP)
  }

  build() {
    Stack({ alignContent: Alignment.Start }) {
      Column().width('100%').height('100%').backgroundColor(this.colors.scrim)
        .opacity(this.reveal)
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.BOTTOM])
        .accessibilityLevel('no').onClick((): void => { this.onClose(); })
      Column() {
        Row() {
          Text($r('app.string.sessions')).fontSize(22).fontWeight(FontWeight.Bold)
            .fontColor(this.colors.foreground).layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          this.sidebarIcon($r('app.media.sidebar_history'), $r('app.string.sidebar_all_conversations'), 'chat-sidebar-history',
            (): void => { this.go('sessions'); })
          this.sidebarIcon($r('app.media.chat_dock_more'), $r('app.string.more'), 'chat-sidebar-more',
            (): void => { this.go('more'); })
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize(17).fontColor([this.colors.foreground])
          }.id('chat-sidebar-close').width(44).height(44).padding(0).backgroundColor(Color.Transparent)
            .clickEffect(xopcClickEffect()).accessibilityText($r('app.string.chat_close_drawer'))
            .onClick((): void => { this.onClose(); })
        }.width('100%').padding({ left: 10, bottom: 8 })
        List({ space: 2 }) {
          if (this.recentConversations.some((item: XopcSessionItem): boolean => item.status === 'pinned')) {
            ListItem() { this.sectionHeading($r('app.string.sessions_pinned')) }
            ForEach(this.recentConversations.filter((item: XopcSessionItem): boolean => item.status === 'pinned'),
              (item: XopcSessionItem): void => { ListItem() { this.historyEntry(item) } },
              (item: XopcSessionItem): string => item.key)
          }
          if (this.recentConversations.some((item: XopcSessionItem): boolean => item.status !== 'pinned')) {
            ListItem() { this.sectionHeading($r('app.string.sessions_recent')) }
            ForEach(this.recentConversations.filter((item: XopcSessionItem): boolean => item.status !== 'pinned'),
              (item: XopcSessionItem): void => { ListItem() { this.historyEntry(item) } },
              (item: XopcSessionItem): string => item.key)
          }
          if (this.recentLoading) {
            ListItem() {
              Row() {
                LoadingProgress().width(22).height(22).color(this.colors.secondary)
              }.id('chat-sidebar-loading').width('100%').height(44).justifyContent(FlexAlign.Center)
            }
          } else if (this.recentHasMore || this.recentError) {
            ListItem() {
              Button(this.recentError ? $r('app.string.retry') : $r('app.string.load_more'))
                .id('chat-sidebar-load-more').width('100%').height(44)
                .fontColor(this.colors.accent).backgroundColor(Color.Transparent)
                .onClick((): void => {
                  if (this.recentError) this.onRetry();
                  else this.onLoadMore();
                })
            }
          } else if (this.recentConversations.length === 0) {
            ListItem() {
              Text($r('app.string.sidebar_no_conversations')).fontSize(14).fontColor(this.colors.secondary)
                .width('100%').padding({ left: 12, right: 12, top: 14 })
            }
          }
        }.id('chat-sidebar-list').layoutWeight(1).width('100%').scrollBar(BarState.Off)
          .onReachEnd((): void => {
            if (this.interactive && this.recentHasMore && !this.recentLoading && !this.recentError) this.onLoadMore();
          })
        Row({ space: 12 }) {
          Button({ type: ButtonType.Capsule }) {
            Row({ space: 8 }) {
              Image($r('app.media.sidebar_compose')).width(20).height(20)
                .fillColor(this.colors.accent)
                .accessibilityLevel('no')
              Text($r('app.string.sidebar_new_action')).fontSize(14).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.accent).maxLines(1)
            }
          }.id('chat-sidebar-new').constraintSize({ minHeight: 44, minWidth: 44 })
            .padding({ left: 14, right: 14 }).backgroundColor(this.colors.accentSoft)
            .accessibilityText($r('app.string.new_chat')).clickEffect(xopcClickEffect())
            .onClick((): void => { this.onNew(); }, SIDEBAR_TAP_SLOP_VP)
          Blank().layoutWeight(1)
          Row() {
            this.sidebarIcon($r('app.media.sidebar_search'), $r('app.string.sessions_search'), 'chat-sidebar-search',
              (): void => { this.go('sessions-search'); })
            this.sidebarIcon($r('app.media.sidebar_settings'), $r('app.string.settings'), 'chat-sidebar-settings',
              (): void => { this.go('settings'); })
          }.padding({ left: 4, right: 4 }).backgroundColor(this.colors.grouped)
            .borderRadius(22)
        }.id('chat-sidebar-toolbar').width('100%').margin({ top: 8, bottom: 8 })
      }.id('chat-sidebar').width('84%').constraintSize({ maxWidth: 350 }).height('100%')
        .padding({ left: 14, right: 14, top: this.getUIContext().px2vp(this.layout.systemTopInsetPx) + 8 })
        .alignItems(HorizontalAlign.Start).backgroundColor(this.colors.panel)
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.BOTTOM])
        .translate({ x: (this.reveal - 1) * this.drawerWidth })
        .accessibilityLevel(this.menuConversation ? 'no-hide-descendants' : 'auto')
      if (this.menuConversation || this.menuClosing) {
        Column().width('100%').height('100%').backgroundColor(Color.Transparent)
          .accessibilityLevel('no').onClick((): void => { this.dismissMenu(); })
      }
      if (this.menuConversation) {
        this.conversationMenu(this.menuConversation)
      }
      Column().width(0).height(0)
        .bindSheet($$this.renameOpen, this.renameSheet, xopcSheetOptions('compact'))
      Column().width(0).height(0)
        .bindSheet($$this.shareOpen, this.shareSheet, xopcSheetOptions('immersive', { backgroundColor: this.colors.panel }))
    }.id('chat-sidebar-layer').width('100%').height('100%')
      .priorityGesture(PanGesture({ direction: PanDirection.Left, distance: SIDEBAR_TAP_SLOP_VP })
        .onActionUpdate((event: GestureEvent): void => {
          if (!this.menuConversation && !this.menuClosing) this.onDismissDrag(event.offsetX);
        })
        .onActionEnd((event: GestureEvent): void => {
          if (!this.menuConversation && !this.menuClosing) this.onDismissEnd(event.offsetX, event.velocityX);
        })
        .onActionCancel((): void => {
          if (!this.menuConversation && !this.menuClosing) this.onDismissEnd(0, 0);
        }))
      .hitTestBehavior(this.interactive ? HitTestMode.Default : HitTestMode.None)
      .accessibilityLevel(this.interactive ? 'auto' : 'no-hide-descendants')
  }
}
