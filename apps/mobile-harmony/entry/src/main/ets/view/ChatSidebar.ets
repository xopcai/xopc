import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcMobileRoute } from '../model/home';
import { XopcSessionItem } from '../model/chat';
import { layoutState, XopcLayoutState } from '../service/layoutState';

const SIDEBAR_TAP_SLOP_VP = 8;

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

  @Builder
  sectionHeading(label: Resource) {
    Text(label).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
      .width('100%').padding({ left: 12, top: 10, bottom: 4 })
  }

  @Builder
  historyEntry(item: XopcSessionItem) {
    Button({ type: ButtonType.Normal }) {
      Text(item.name?.trim() || item.title?.trim() || item.displayName?.trim() || $r('app.string.sessions'))
        .fontSize(15).fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        .fontWeight(this.selectedConversationId === item.key ? FontWeight.Medium : FontWeight.Normal)
        .width('100%').textAlign(TextAlign.Start)
    }.id('chat-sidebar-conversation-' + item.key).width('100%').height(44)
      .backgroundColor(this.selectedConversationId === item.key ? this.colors.accentSoft : Color.Transparent)
      .borderRadius(this.colors.corner(10)).padding({ left: 12, right: 12 })
      .accessibilitySelected(this.selectedConversationId === item.key)
      .onClick((): void => { this.onOpenConversation(item.key); }, SIDEBAR_TAP_SLOP_VP)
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
    }.width('100%').height('100%')
      .priorityGesture(PanGesture({ direction: PanDirection.Left, distance: SIDEBAR_TAP_SLOP_VP })
        .onActionUpdate((event: GestureEvent): void => { this.onDismissDrag(event.offsetX); })
        .onActionEnd((event: GestureEvent): void => { this.onDismissEnd(event.offsetX, event.velocityX); })
        .onActionCancel((): void => { this.onDismissEnd(0, 0); }))
      .hitTestBehavior(this.interactive ? HitTestMode.Default : HitTestMode.None)
      .accessibilityLevel(this.interactive ? 'auto' : 'no-hide-descendants')
  }
}
