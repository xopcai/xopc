import { agentDisplayDescription, agentDisplayName } from '../common/agentPresentation';
import { nameCapabilityPrompt } from '../common/capabilityText';
import { XOPC_PAGE_PADDING_X, xopcMoreIcon } from '../common/designTokens';
import { ROOT_DOCK_CONTROL_HEIGHT_VP } from '../common/composerLayout';
import { xopcSheetOptions, xopcToast } from '../common/dialogActions';
import {
  XOPC_MOTION_MICRO_MS,
  xopcClickEffect,
  xopcMotionDuration,
} from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatAttachment, XopcChatAgent } from '../model/chat';
import { XopcAssistantRecord } from '../model/assistant';
import { loadCapabilities, XopcCapabilityItem, XopcCapabilityPage } from '../repository/capabilitiesRepository';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { CAPABILITY_CARD_CORNER, CAPABILITY_CARD_GAP, CAPABILITY_CARD_HEIGHT, CAPABILITY_CARD_PADDING,
  XopcCapabilityCardText } from './CapabilityCard';
import { XopcCapabilityLogo } from './CapabilityLogo';
import { capabilityDrawerHeight, XopcCapabilityPanelView } from './CapabilityPanelView';
import { XopcDeviceConnectionsView } from './DeviceConnectionsView';
import {
  XOPC_PAGE_HEADER_HEIGHT_VP,
  XopcActiveSearchChip,
  XopcBottomActionSearchBar,
  XopcDockCreateButton,
  XopcEmptyHint,
  XopcErrorState,
  XopcInlineBanner,
  XopcListSkeleton,
  XopcPageBottomSearchBar,
  XopcPageHeader,
  XopcPaginationFooter,
  XopcUndoBar,
} from './MobileComponents';
import {
  hasMoreSkillStorePages,
  loadSkillStore,
  mergeSkillStorePage,
  setSkillEnabled,
  SkillCategory,
  SkillStorePage,
} from '../repository/skillLibrary';
import { SEGMENTED_PAGE_TAP_SLOP_VP } from './SegmentedTabs';
import {
  AgentStoreCategorySection,
  buildAgentStoreElevatorSections,
  buildConnectionElevatorSections,
  buildSkillStoreElevatorSections,
  CapabilityCategorySection,
  ElevatorTab,
  resolveElevatorActiveSection,
} from '../viewmodel/capabilityElevator';
import {
  hasMoreAgentStorePages,
  loadAgentStoreCatalog,
  markAgentStoreItemInstalled,
  mergeAgentStorePage,
  StoreAgentCatalogItem,
  StoreAgentCatalogPage,
} from '../repository/agentStore';
import { XopcAgentStoreSheet } from './AgentStoreSheet';
import { appSettings } from '../service/settings';
import { XopcAssistantAvatar } from './AssistantAvatar';

const categories: string[] = ['skills', 'connections', 'devices', 'agents', 'channels'];
const groups: string[] = ['attention', 'assistant', 'expert', 'connected', 'installed', 'configured', 'disabled', 'available'];

@ComponentV2
export struct XopcCapabilitiesView {
  @Param assistant: XopcAssistantRecord | null = null;
  @Param initialCategory: string = '';
  @Event onExit: () => void = (): void => {};
  @Event onBackHandler: (handler?: () => boolean) => void = (_handler?: () => boolean): void => {};
  @Event onOpenAgent: (id: string, isAssistant: boolean) => void = (_id: string, _isAssistant: boolean): void => {};
  @Event onAssistantChanged: () => void = (): void => {};
  @Event onSetupChat: (prompt: string, agentSetup: boolean) => void = (_prompt: string, _agentSetup: boolean): void => {};
  @Event onDeviceChat: (id: string) => void = (_id: string): void => {};
  @Event onDeviceFile: (attachment: XopcChatAttachment) => Promise<void> = async (_attachment: XopcChatAttachment): Promise<void> => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local category: string = 'skills';
  @Local query: string = '';
  @Local loading: boolean = false;
  @Local failed: boolean = false;
  @Local catalog?: XopcCapabilityPage;
  @Local detail?: XopcCapabilityItem;
  @Local detailOpen: boolean = false;
  @Local detailExpanded: boolean = false;
  @Local hoveredItemId: string = '';
  @Local searchOpen: boolean = false;
  @Local market: boolean = false;
  @Local marketFilter: string = '';
  @Local marketPage: number = 1;
  @Local marketResult?: SkillStorePage;
  @Local marketLoading: boolean = false;
  @Local marketLoadingMore: boolean = false;
  @Local marketFailed: boolean = false;
  @Local marketLoadMoreFailed: boolean = false;
  @Local marketHasMore: boolean = false;
  @Local agentStore: boolean = false;
  @Local agentStorePage: number = 1;
  @Local agentStoreResult?: StoreAgentCatalogPage;
  @Local agentStoreLoading: boolean = false;
  @Local agentStoreLoadingMore: boolean = false;
  @Local agentStoreFailed: boolean = false;
  @Local agentStoreLoadMoreFailed: boolean = false;
  @Local agentStoreHasMore: boolean = false;
  @Local activeAgentStoreSection: string = '';
  @Local agentStoreDetail?: StoreAgentCatalogItem;
  @Local agentStoreDetailOpen: boolean = false;
  private agentStoreRevision: number = 0;
  private agentStoreTimer: number = -1;
  @Local savingSkill: boolean = false;
  @Local undoSkill?: XopcCapabilityItem;
  private undoTimer: number = -1;
  @Local skillRowRevision: number = 0;
  private searchTimer: number = -1;
  private marketRevision: number = 0;
  private pendingChatPrompt: string = '';
  private scroller: Scroller = new Scroller();
  private elevatorChipScroller: Scroller = new Scroller();
  @Local activeConnectionSection: string = '';
  @Local activeMarketSection: string = '';
  private elevatorJumping: boolean = false;
  private elevatorJumpTimer: number = -1;
  private active: boolean = false;
  private generation: number = 0;

  @Computed get supportsSearch(): boolean {
    return this.category !== 'devices';
  }

  aboutToAppear(): void {
    this.active = true;
    this.onBackHandler((): boolean => this.handleBack());
    const requested = this.initialCategory && categories.includes(this.initialCategory) ? this.initialCategory : '';
    this.category = requested || 'skills';
    void this.load();
    if (this.market) this.scheduleMarket();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.onBackHandler();
    clearTimeout(this.undoTimer);
    clearTimeout(this.searchTimer);
    clearTimeout(this.agentStoreTimer);
    clearTimeout(this.elevatorJumpTimer);
    this.elevatorJumping = false;
    this.undoSkill = undefined;
    this.marketRevision++;
    this.marketLoading = false;
    this.marketLoadingMore = false;
    this.agentStoreRevision++;
    this.agentStoreLoading = false;
    this.agentStoreLoadingMore = false;
    this.savingSkill = false;
    this.generation++;
    this.loading = false;
  }

  private handleBack(): boolean {
    if (this.supportsSearch && (this.searchOpen || this.query.trim().length > 0)) {
      this.closeSearch();
      return true;
    }
    if (this.category === 'skills' && this.market) {
      this.selectMarket(false);
      return true;
    }
    if (this.category === 'agents' && this.agentStore) {
      this.selectAgentStore(false);
      return true;
    }
    return false;
  }

  private async load(refresh: boolean = false): Promise<void> {
    if (!this.active || this.category === 'devices' || this.loading || (!refresh && (this.catalog !== undefined || this.failed))) return;
    const generation = this.generation;
    const targetCategory = this.category;
    this.loading = true;
    this.failed = false;
    try {
      const result = await loadCapabilities(targetCategory);
      if (generation === this.generation && this.category === targetCategory) this.catalog = result;
    } catch (_) {
      if (generation === this.generation && this.category === targetCategory) this.failed = true;
    } finally {
      if (generation === this.generation && this.category === targetCategory) this.loading = false;
    }
  }

  private collapseSearch(): void {
    if (this.searchOpen) this.getUIContext().getFocusController().clearFocus();
    if (!this.query.trim()) this.updateQuery('');
    this.searchOpen = false;
  }

  private closeSearch(): void {
    if (this.searchOpen) this.getUIContext().getFocusController().clearFocus();
    this.searchOpen = false;
    if (this.query) this.updateQuery('');
  }

  private updateQuery(value: string): void {
    if (this.query === value) return;
    this.query = value;
    this.activeConnectionSection = '';
    this.activeMarketSection = '';
    this.activeAgentStoreSection = '';
    this.elevatorJumping = false;
    clearTimeout(this.elevatorJumpTimer);
    if (this.category === 'skills' && this.market) this.scheduleMarket(350);
    if (this.category === 'agents' && this.agentStore) this.scheduleAgentStore(300);
    this.scroller.scrollTo({ xOffset: 0, yOffset: 0 });
  }

  private title(category: string): Resource {
    if (category === 'connections') return $r('app.string.capability_connections');
    if (category === 'devices') return $r('app.string.device_connection_devices');
    if (category === 'agents') return $r('app.string.capability_agents');
    if (category === 'channels') return $r('app.string.capability_channels');
    return $r('app.string.capability_skills');
  }

  private groupTitle(group: string): Resource {
    if (group === 'assistant') return $r('app.string.capability_my_assistants');
    if (group === 'expert') return $r('app.string.capability_experts');
    if (group === 'connected') return $r('app.string.capability_connected');
    if (group === 'installed') return $r('app.string.capability_installed');
    if (group === 'configured') return $r('app.string.capability_configured');
    if (group === 'attention') return $r('app.string.capability_attention');
    if (group === 'disabled') return $r('app.string.capability_disabled');
    return $r('app.string.capability_available');
  }

  private getLabel(value: ResourceStr): string {
    if (typeof value === 'string') return value;
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(value.id) ?? '';
  }

  private openSkillMarket(): void {
    this.getUIContext().getFocusController().clearFocus();
    this.detail = { id: 'marketplace:search', name: this.getLabel($r('app.string.cap_native_skill')), group: 'available' };
    this.detailExpanded = false;
    this.detailOpen = true;
  }

  private searchLabel(): Resource {
    if (this.category === 'skills') {
      return this.market ? $r('app.string.skill_search_store') : $r('app.string.capability_search_installed_skills');
    }
    if (this.category === 'agents' && this.agentStore) {
      return $r('app.string.agent_search_store');
    }
    return $r('app.string.capability_search', this.getLabel(this.title(this.category)));
  }

  private setupLabel(): Resource {
    if (this.category === 'agents') return $r('app.string.capability_create_agent');
    if (this.category === 'skills') return $r('app.string.capability_create_skill');
    return $r('app.string.cap_native_mcp');
  }

  private startSetup(): void {
    if (this.category === 'connections') {
      this.showDetail({ id: 'mcp:setup', name: this.getLabel(this.setupLabel()), group: 'available' });
      return;
    }
    this.getUIContext().getFocusController().clearFocus();
    const prompt = this.category === 'agents' ? $r('app.string.capability_agent_setup_prompt')
      : $r('app.string.capability_skill_setup_prompt');
    this.onSetupChat(this.getLabel(prompt), this.category === 'agents');
  }

  private matches(): XopcCapabilityItem[] {
    if (!this.catalog) return [];
    let rows = this.catalog.items;
    const assistant = this.assistant;
    if (this.category === 'agents') {
      rows = rows.map((item: XopcCapabilityItem): XopcCapabilityItem => {
        const agent: XopcChatAgent = { id: item.id, name: item.name, description: item.description, avatar: item.avatar };
        return { id: item.id, name: this.getLabel(agentDisplayName(agent)),
          description: this.getLabel(agentDisplayDescription(agent)), group: item.group, avatar: item.avatar, iconUrl: item.iconUrl };
      });
    }
    if (this.category === 'agents' && assistant?.state === 'ready') {
      const own: XopcCapabilityItem = { id: assistant.agentId, name: assistant.displayName,
        description: this.getLabel($r('app.string.capability_assistant_description')), group: 'assistant' };
      rows = [own].concat(rows.filter((item: XopcCapabilityItem): boolean => item.id !== own.id));
    }
    const query = this.query.trim().toLowerCase();
    return rows.filter((item: XopcCapabilityItem): boolean =>
      [item.name, item.id, item.description ?? '', item.storeCategoryLabel ?? '']
        .some((value: string): boolean => value.toLowerCase().includes(query)));
  }

  private rows(group: string): XopcCapabilityItem[] {
    return this.matches().filter((item: XopcCapabilityItem): boolean => item.group === group);
  }

  @Builder
  icon(item: XopcCapabilityItem) {
    if (this.category === 'agents') {
      XopcAssistantAvatar({ agentId: item.id, extent: 48, compact: true, activePage: false,
        appearance: this.assistant?.agentId === item.id ? this.assistant?.appearance ?? 'loopi' : 'configured',
        revision: this.assistant?.agentId === item.id ? this.assistant?.revision ?? 0 : 0,
        avatarReference: item.avatar ?? '', fallbackLabel: item.name })
    } else {
      XopcCapabilityLogo({ category: this.category, iconUrl: item.iconUrl ?? '', label: item.name })
    }
  }

  private showDetail(item: XopcCapabilityItem): void {
    this.getUIContext().getFocusController().clearFocus();
    this.searchOpen = false;
    if (this.category === 'skills') {
      this.undoSkill = undefined;
    }
    this.detail = item;
    this.detailExpanded = false;
    this.detailOpen = true;
  }

  private effectiveStatus(item: XopcCapabilityItem): string {
    if (this.category === 'agents') return '';
    if (item.status) return item.status;
    if (item.group === 'connected' || item.group === 'installed') return 'ready';
    if (item.group === 'attention') return this.category === 'connections' ? 'auth_expired' : 'account_missing';
    if (item.group === 'configured') return 'account_missing';
    if (item.group === 'disabled') return 'disabled';
    if (item.group === 'available') return 'account_missing';
    return '';
  }

  private badgeLabel(status: string): ResourceStr {
    if (status === 'ready') return $r('app.string.capability_state_ready');
    if (status === 'auth_expired') return $r('app.string.capability_state_auth_expired');
    if (status === 'device_offline') return $r('app.string.capability_state_offline');
    if (status === 'account_missing') return $r('app.string.capability_state_account_missing');
    if (status === 'not_installed') return $r('app.string.capability_state_not_installed');
    if (status === 'disabled') return $r('app.string.capability_disabled');
    return '';
  }

  private badgeTone(status: string): string {
    if (status === 'ready') return 'ready';
    if (status === 'auth_expired' || status === 'device_offline') return 'warning';
    return 'neutral';
  }

  private actionLabel(item: XopcCapabilityItem): ResourceStr {
    if (this.category !== 'connections' && this.category !== 'channels') return '';
    const status = this.effectiveStatus(item);
    if (status === 'auth_expired') return $r('app.string.capability_action_renew');
    if (status === 'account_missing') return $r('app.string.capability_action_connect');
    if (status === 'not_installed') return $r('app.string.capability_action_install');
    if (status === 'device_offline') return $r('app.string.capability_action_inspect');
    return '';
  }

  @Builder
  private itemContent(item: XopcCapabilityItem) {
    this.icon(item)
    XopcCapabilityCardText({
      title: item.name,
      description: item.description ?? '',
      badgeText: this.badgeLabel(this.effectiveStatus(item)),
      badgeTone: this.badgeTone(this.effectiveStatus(item)),
    }).layoutWeight(1)
  }

  @Builder
  itemRow(item: XopcCapabilityItem) {
    Row() {
      Button({ type: ButtonType.Normal }) {
        Row({ space: CAPABILITY_CARD_GAP }) {
          this.itemContent(item)
          if (this.actionLabel(item)) {
            Row({ space: 4 }) {
              Text(this.actionLabel(item)).fontSize(14).fontColor(this.colors.chat.action)
              SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
            }
          } else if (this.category !== 'agents') {
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.tertiary])
          }
        }.width('100%').constraintSize({ minHeight: CAPABILITY_CARD_HEIGHT }).padding(CAPABILITY_CARD_PADDING)
      }.layoutWeight(1).padding(0)
        .backgroundColor(this.hoveredItemId === item.id && (this.category !== 'agents' || item.group !== 'disabled')
          ? this.colors.hoverOverlay : Color.Transparent)
        .animation({ duration: xopcMotionDuration(XOPC_MOTION_MICRO_MS, this.layout.reduceMotion), curve: Curve.EaseOut })
        .id('capability-row-' + item.id)
        .borderRadius(this.colors.corner(CAPABILITY_CARD_CORNER)).clipShape(this.colors.cornerClip(CAPABILITY_CARD_CORNER))
        .hoverEffect(HoverEffect.None).stateEffect(true).clickEffect(xopcClickEffect())
        .onHover((hovering: boolean): void => {
          if (hovering) this.hoveredItemId = item.id;
          else if (this.hoveredItemId === item.id) this.hoveredItemId = '';
        })
        .enabled(this.category !== 'agents' || item.group !== 'disabled')
        .onClick((): void => {
          if (this.category === 'agents') {
            this.getUIContext().getFocusController().clearFocus();
            this.searchOpen = false;
            this.onOpenAgent(item.id, item.id === this.assistant?.agentId);
          } else this.showDetail(item);
        })
      if (this.category === 'agents') {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(xopcMoreIcon()).fontSize(20).fontColor([this.colors.secondary])
        }.width(44).height(44).padding(0).margin({ right: 8 }).backgroundColor(Color.Transparent)
          .id('capability-settings-' + item.id)
          .accessibilityText(this.getLabel($r('app.string.settings')) + ' · ' + item.name)
          .clickEffect(xopcClickEffect())
          .stateEffect(true).onClick((): void => {
            this.showDetail(item);
          })
      }
    }.width('100%').backgroundColor(this.colors.panel).borderRadius(this.colors.corner(CAPABILITY_CARD_CORNER))
      .clipShape(this.colors.cornerClip(CAPABILITY_CARD_CORNER))
  }

  @Builder
  detailSheet() {
    if (this.detail) {
      XopcCapabilityPanelView({ category: this.category, itemId: this.detail.targetId && this.category !== 'connections'
        ? this.detail.targetId : this.detail.id, itemName: this.detail.name, description: this.detail.description ?? '',
        iconUrl: this.detail.iconUrl ?? '', avatarReference: this.detail.avatar ?? '',
        appearance: this.detail.id === this.assistant?.agentId ? this.assistant?.appearance ?? 'loopi' : 'configured',
        avatarRevision: this.detail.id === this.assistant?.agentId ? this.assistant?.revision ?? 0 : 0,
        onClose: (): void => { this.detailOpen = false; },
        onExpandedChange: (expanded: boolean): void => { this.detailExpanded = expanded; },
        onChanged: (): void => {
          if (this.market && this.detail?.group === 'available') this.selectMarket(false);
          else if (this.market) this.scheduleMarket();
          void this.load(true);
          if (this.detail?.id && this.detail.id === this.assistant?.agentId) this.onAssistantChanged();
        },
        onUseInChat: (prompt: string): void => {
          this.pendingChatPrompt = this.detail ? nameCapabilityPrompt(prompt, this.detail.id, this.detail.name) : prompt;
          this.detailOpen = false;
        } })
    }
  }

  @Builder
  header() {
    XopcPageHeader({
      heading: this.category === 'skills' && this.market ? $r('app.string.skill_market_tab')
        : this.category === 'agents' && this.agentStore ? $r('app.string.agent_store_tab')
        : this.title(this.category),
      showStaticTitle: true,
      backVisible: true,
      backId: 'capability-back',
      onBack: (): void => {
        if (!this.handleBack()) this.onExit();
      },
    })
  }

  private headerClearance(): number {
    return XOPC_PAGE_HEADER_HEIGHT_VP;
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Column() {
        if (this.category === 'devices') {
          Column() {
            XopcDeviceConnectionsView({ laneActive: true,
              topInset: XOPC_PAGE_HEADER_HEIGHT_VP,
              onUseChat: (id: string): void => { this.onDeviceChat(id); },
              onShareFile: (attachment: XopcChatAttachment): Promise<void> => this.onDeviceFile(attachment),
              onLocalTool: (tool: string): void => {
                const prompt = tool === 'mobile.contacts.pick' ? $r('app.string.device_connection_contact_prompt')
                  : tool === 'mobile.calendar.query_events' ? $r('app.string.device_connection_calendar_prompt')
                  : $r('app.string.device_connection_location_prompt');
                this.onSetupChat(this.getLabel(prompt), false);
              } })
          }.layoutWeight(1).width('100%')
        } else if (this.category === 'skills') {
          this.skillLibrary()
        } else if (this.category === 'agents' && this.agentStore) {
          this.agentStoreLibrary()
        } else {
          this.catalogList()
        }
      }.id('capability-catalog-' + this.category).width('100%').height('100%')
        .padding({ left: XOPC_PAGE_PADDING_X, right: XOPC_PAGE_PADDING_X })
      Column() {
        this.header()
      }.width('100%').backgroundColor(Color.Transparent).hitTestBehavior(HitTestMode.None)
      if (this.category === 'skills' || this.category === 'connections' || this.category === 'agents') {
        Column() {
          XopcBottomActionSearchBar({
            searchLabel: this.searchLabel(),
            expanded: this.searchOpen,
            query: this.query,
            searchButtonId: 'capability-open-search',
            inputId: 'capability-search',
            clearId: 'capability-search-clear',
            closeButtonId: 'capability-open-search-close',
            onOpen: (): void => { this.searchOpen = true; },
            onChange: (value: string): void => { this.updateQuery(value); },
            onSubmit: (): void => { this.collapseSearch(); },
            onCollapse: (): void => { this.collapseSearch(); },
            onClose: (): void => { this.closeSearch(); },
            actions: (): void => { this.capabilityDockAction(); },
          })
        }.width('100%').position({ x: 0, y: '100%' }).markAnchor({ x: 0, y: '100%' }).hitTestBehavior(HitTestMode.None)
      } else if (this.supportsSearch) {
        Column() {
          XopcPageBottomSearchBar({
            searchLabel: this.searchLabel(),
            expanded: this.searchOpen,
            query: this.query,
            openId: 'capability-open-search',
            inputId: 'capability-search',
            clearId: 'capability-search-clear',
            closeId: 'capability-open-search-close',
            onOpen: (): void => { this.searchOpen = true; },
            onChange: (value: string): void => { this.updateQuery(value); },
            onSubmit: (): void => { this.getUIContext().getFocusController().clearFocus(); },
            onCollapse: (): void => { this.collapseSearch(); },
            onClose: (): void => { this.closeSearch(); },
          })
        }.width('100%').position({ x: 0, y: '100%' }).markAnchor({ x: 0, y: '100%' }).hitTestBehavior(HitTestMode.None)
      }
    }.width('100%').height('100%').backgroundColor(this.colors.surface)
      .bindSheet($$this.detailOpen, this.detailSheet, xopcSheetOptions('large', {
        height: capabilityDrawerHeight(this.detailExpanded),
        backgroundColor: this.colors.surface,
        onDisappear: (): void => {
          const prompt = this.pendingChatPrompt;
          this.pendingChatPrompt = '';
          if (prompt) this.onSetupChat(prompt, false);
        },
      }))
      .bindSheet($$this.agentStoreDetailOpen, this.agentStoreDetailSheet, xopcSheetOptions('large', {
        backgroundColor: this.colors.surface,
      }))
  }

  @Builder
  private agentStoreDetailSheet() {
    XopcAgentStoreSheet({
      item: this.agentStoreDetail,
      onClose: (): void => { this.agentStoreDetailOpen = false; },
      onInstalled: (packageName: string, agentId: string): void => {
        this.agentStoreResult = markAgentStoreItemInstalled(this.agentStoreResult, packageName, agentId);
        void this.load(true);
        this.onAssistantChanged();
      },
      onViewInstalled: (): void => {
        this.agentStoreDetailOpen = false;
        this.selectAgentStore(false);
      },
      onStartChat: (agentId: string): void => {
        this.agentStoreDetailOpen = false;
        this.onOpenAgent(agentId, false);
      },
    })
  }

  private selectAgentStore(open: boolean, keepQuery: boolean = false): void {
    if (open === this.agentStore) return;
    this.collapseSearch();
    this.agentStore = open;
    if (!keepQuery) this.query = '';
    this.activeAgentStoreSection = '';
    this.elevatorJumping = false;
    clearTimeout(this.elevatorJumpTimer);
    clearTimeout(this.agentStoreTimer);
    this.agentStorePage = 1;
    this.agentStoreResult = undefined;
    this.agentStoreLoading = false;
    this.agentStoreLoadingMore = false;
    this.agentStoreFailed = false;
    this.agentStoreLoadMoreFailed = false;
    this.agentStoreHasMore = false;
    this.agentStoreRevision++;
    this.scroller.scrollTo({ xOffset: 0, yOffset: 0 });
    if (open) this.scheduleAgentStore();
  }

  private scheduleAgentStore(delay: number = 0): void {
    const revision = ++this.agentStoreRevision;
    clearTimeout(this.agentStoreTimer);
    this.agentStorePage = 1;
    this.agentStoreLoading = true;
    this.agentStoreLoadingMore = false;
    this.agentStoreFailed = false;
    this.agentStoreLoadMoreFailed = false;
    this.agentStoreHasMore = false;
    this.scroller.scrollTo({ xOffset: 0, yOffset: 0 });
    this.agentStoreTimer = setTimeout((): void => { void this.fetchAgentStore(revision, 1, false); }, delay);
  }

  private loadMoreAgentStore(): void {
    if (!this.agentStore || !this.agentStoreHasMore || this.agentStoreLoading || this.agentStoreLoadingMore || this.agentStoreFailed) return;
    const revision = this.agentStoreRevision;
    const nextPage = this.agentStorePage + 1;
    this.agentStoreLoadingMore = true;
    this.agentStoreLoadMoreFailed = false;
    void this.fetchAgentStore(revision, nextPage, true);
  }

  private async fetchAgentStore(revision: number, page: number, append: boolean): Promise<void> {
    if (!this.active || revision !== this.agentStoreRevision) return;
    const search = this.query.trim();
    try {
      const result = await loadAgentStoreCatalog(search, page);
      if (!this.active || revision !== this.agentStoreRevision) return;
      this.agentStorePage = page;
      this.agentStoreResult = mergeAgentStorePage(this.agentStoreResult, result, page);
      this.agentStoreHasMore = hasMoreAgentStorePages(result, page);
    } catch (_) {
      if (!this.active || revision !== this.agentStoreRevision) return;
      if (append) this.agentStoreLoadMoreFailed = true;
      else this.agentStoreFailed = true;
    } finally {
      if (this.active && revision === this.agentStoreRevision) {
        if (append) this.agentStoreLoadingMore = false;
        else this.agentStoreLoading = false;
      }
    }
  }

  private selectMarket(market: boolean, keepQuery: boolean = false): void {
    if (market === this.market) return;
    this.collapseSearch();
    clearTimeout(this.undoTimer);
    this.undoSkill = undefined;
    this.market = market;
    if (!keepQuery) this.query = '';
    this.marketFilter = '';
    this.marketPage = 1;
    this.marketResult = undefined;
    this.marketLoading = false;
    this.marketLoadingMore = false;
    this.marketFailed = false;
    this.marketLoadMoreFailed = false;
    this.marketHasMore = false;
    this.marketRevision++;
    clearTimeout(this.searchTimer);
    this.scroller.scrollTo({ xOffset: 0, yOffset: 0 });
    if (market) this.scheduleMarket();
  }

  private scheduleMarket(delay: number = 0): void {
    const revision = ++this.marketRevision;
    clearTimeout(this.searchTimer);
    this.marketPage = 1;
    this.marketLoading = true;
    this.marketLoadingMore = false;
    this.marketFailed = false;
    this.marketLoadMoreFailed = false;
    this.marketHasMore = false;
    this.scroller.scrollTo({ xOffset: 0, yOffset: 0 });
    this.searchTimer = setTimeout((): void => { void this.fetchMarket(revision, 1, false); }, delay);
  }

  private loadMoreMarket(): void {
    if (!this.market || !this.marketHasMore || this.marketLoading || this.marketLoadingMore || this.marketFailed) return;
    const revision = this.marketRevision;
    const nextPage = this.marketPage + 1;
    this.marketLoadingMore = true;
    this.marketLoadMoreFailed = false;
    void this.fetchMarket(revision, nextPage, true);
  }

  private async fetchMarket(revision: number, page: number, append: boolean): Promise<void> {
    if (!this.active || revision !== this.marketRevision) return;
    const filter = this.marketFilter;
    const search = this.query.trim();
    try {
      const result = await loadSkillStore(filter, search, page);
      if (!this.active || revision !== this.marketRevision) return;
      this.marketPage = page;
      this.marketResult = mergeSkillStorePage(this.marketResult, result, page);
      this.marketHasMore = hasMoreSkillStorePages(result, page);
    } catch (_) {
      if (!this.active || revision !== this.marketRevision) return;
      if (append) this.marketLoadMoreFailed = true;
      else this.marketFailed = true;
    } finally {
      if (this.active && revision === this.marketRevision) {
        if (append) this.marketLoadingMore = false;
        else this.marketLoading = false;
      }
    }
  }

  private async saveSkill(item: XopcCapabilityItem, revert: boolean = false): Promise<void> {
    if (this.savingSkill || !this.active) return;
    const generation = this.generation;
    this.savingSkill = true;
    this.undoSkill = undefined;
    clearTimeout(this.undoTimer);
    try {
      await setSkillEnabled(item.id, (item.group === 'disabled') !== revert);
      if (generation !== this.generation) return;
      if (!revert) this.undoSkill = item;
    } catch (_) {
      if (generation === this.generation) xopcToast(this.getUIContext(), $r('app.string.skill_save_failed'));
    } finally {
      if (generation === this.generation) {
        await this.load(true);
        if (generation === this.generation) {
          this.savingSkill = false;
          this.skillRowRevision++;
          if (this.undoSkill) {
            this.undoTimer = setTimeout((): void => { this.undoSkill = undefined; }, 5000);
          }
        }
      }
    }
  }

  @Builder
  private skillRow(item: XopcCapabilityItem) {
    Row() {
      Button({ type: ButtonType.Normal }) {
        Row({ space: CAPABILITY_CARD_GAP }) {
          this.icon(item)
          XopcCapabilityCardText({ title: item.name, description: item.description ?? '' }).layoutWeight(1)
          if (this.market) {
            Text(item.group === 'available' ? $r('app.string.capability_action_install') : $r('app.string.capability_installed'))
              .fontSize(14).fontColor(this.colors.chat.action)
          }
        }.width('100%').constraintSize({ minHeight: CAPABILITY_CARD_HEIGHT }).padding(CAPABILITY_CARD_PADDING)
      }.layoutWeight(1).padding(0).backgroundColor(Color.Transparent).enabled(!this.savingSkill)
        .id('capability-row-' + item.id).onClick((): void => { this.showDetail(item); })
      if (!this.market) {
        Toggle({ type: ToggleType.Switch, isOn: item.group !== 'disabled' })
          .id('skill-toggle-' + item.id).accessibilityText(item.name).margin({ right: 12 })
          .enabled(!this.loading && !this.savingSkill).selectedColor(this.colors.chat.action)
          .onChange((value: boolean): void => {
            if (value !== (item.group !== 'disabled')) void this.saveSkill(item);
          })
      }
    }.width('100%').backgroundColor(this.colors.panel).borderRadius(this.colors.corner(CAPABILITY_CARD_CORNER))
  }

  @Builder
  private skillChip(id: string, label: ResourceStr) {
    Button(label).height(36).padding({ left: 14, right: 14 }).fontSize(14)
      .backgroundColor(id === this.marketFilter ? this.colors.foreground : this.colors.grouped)
      .fontColor(id === this.marketFilter ? this.colors.panel : this.colors.foreground)
      .onClick((): void => {
        if (id !== this.marketFilter) { this.marketFilter = id; this.scheduleMarket(); }
      })
  }

  @Builder
  private capabilityDockAction() {
    Row({ space: 4 }) {
      if (this.category === 'skills') {
        if (!this.market) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              SymbolGlyph($r('sys.symbol.square_grid_2x2')).fontSize(17).fontColor([this.colors.secondary])
              Text($r('app.string.skill_market_tab')).fontSize(14).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.justifyContent(FlexAlign.Center)
          }.id('cap-native-open-skills').height(ROOT_DOCK_CONTROL_HEIGHT_VP - 8).padding({ left: 12, right: 12 })
            .borderRadius(20).backgroundColor(Color.Transparent)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.skill_market_tab'))
            .onClick((): void => {
              this.selectMarket(true);
            }, SEGMENTED_PAGE_TAP_SLOP_VP)
        }
        XopcDockCreateButton({
          label: $r('app.string.skill_create'),
          accessibleLabel: $r('app.string.skill_create'),
          onCreate: (): void => { this.startSetup(); },
        }).id('capability-chat-setup-skills')
      } else if (this.category === 'connections') {
        XopcDockCreateButton({
          label: $r('app.string.connect_apps_create'),
          accessibleLabel: $r('app.string.connect_apps_create'),
          onCreate: (): void => { this.startSetup(); },
        }).id('capability-add-mcp')
      } else {
        if (!this.agentStore) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              SymbolGlyph($r('sys.symbol.square_grid_2x2')).fontSize(17).fontColor([this.colors.secondary])
              Text($r('app.string.agent_store_tab')).fontSize(14).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.justifyContent(FlexAlign.Center)
          }.id('capability-open-agent-store').height(ROOT_DOCK_CONTROL_HEIGHT_VP - 8).padding({ left: 12, right: 12 })
            .borderRadius(20).backgroundColor(Color.Transparent)
            .clickEffect(xopcClickEffect())
            .accessibilityText($r('app.string.agent_store_tab'))
            .onClick((): void => {
              this.selectAgentStore(true);
            }, SEGMENTED_PAGE_TAP_SLOP_VP)
        }
        XopcDockCreateButton({
          label: $r('app.string.automation_new_short'),
          accessibleLabel: $r('app.string.capability_create_agent'),
          onCreate: (): void => { this.startSetup(); },
        }).id('capability-chat-setup-agents')
      }
    }.height(ROOT_DOCK_CONTROL_HEIGHT_VP).padding(4)
      .borderRadius(ROOT_DOCK_CONTROL_HEIGHT_VP / 2).backgroundColor(this.colors.panel)
  }

  @Computed get skillItems(): XopcCapabilityItem[] {
    return this.market ? (this.marketResult?.items ?? []) : this.matches();
  }

  @Computed get skillBusy(): boolean {
    return this.market ? this.marketLoading : !this.catalog && !this.failed;
  }

  @Computed get skillError(): boolean {
    return this.market ? this.marketFailed : this.failed;
  }

  @Computed get enabledCount(): number {
    return this.skillItems.filter((item: XopcCapabilityItem): boolean => item.group !== 'disabled').length;
  }

  private fallbackCategoryTitle(): string {
    return appSettings.effectiveLanguage().startsWith('zh') ? '其他' : 'Other';
  }

  private connectionSections(): CapabilityCategorySection[] {
    if (this.category !== 'connections') return [];
    return buildConnectionElevatorSections(
      this.matches(),
      true,
      this.getLabel($r('app.string.connect_apps_mine')),
      this.fallbackCategoryTitle(),
    );
  }

  private connectionSectionPrefixCount(): number {
    let count = 0;
    if (!this.searchOpen && this.query.trim().length > 0) count++;
    if (!this.failed && !this.catalog) count++;
    if (this.failed || this.catalog?.incomplete) count++;
    if (this.catalog && !this.loading && !this.failed && !this.matches().length) count++;
    return count;
  }

  private connectionSectionStartIndices(sections: CapabilityCategorySection[]): Map<string, number> {
    const map: Map<string, number> = new Map<string, number>();
    let cursor = this.connectionSectionPrefixCount();
    for (const section of sections) {
      map.set(section.id, cursor);
      cursor += 1 + section.items.length;
    }
    return map;
  }

  private connectionTotalItemCount(sections: CapabilityCategorySection[]): number {
    let total = this.connectionSectionPrefixCount();
    for (const section of sections) {
      total += 1 + section.items.length;
    }
    return total;
  }

  private marketSections(): CapabilityCategorySection[] {
    if (!this.market || this.skillBusy || this.skillError || !this.marketResult) return [];
    return buildSkillStoreElevatorSections(
      this.marketResult.items,
      this.marketResult.categories,
      this.fallbackCategoryTitle(),
    );
  }

  private marketSectionPrefixCount(): number {
    let count = 0;
    if (!this.searchOpen && this.query.trim()) count++;
    if (this.skillBusy) return count;
    if (this.skillError || (this.market && this.marketResult?.incomplete)) count++;
    if (!this.skillItems.length && !this.skillError) count++;
    return count;
  }

  private marketSectionStartIndices(sections: CapabilityCategorySection[]): Map<string, number> {
    const map: Map<string, number> = new Map<string, number>();
    if (this.skillBusy) return map;
    let cursor = this.marketSectionPrefixCount();
    for (const section of sections) {
      map.set(section.id, cursor);
      cursor += 1 + section.items.length;
    }
    return map;
  }

  private marketTotalItemCount(sections: CapabilityCategorySection[]): number {
    let total = this.marketSectionPrefixCount();
    for (const section of sections) {
      total += 1 + section.items.length;
    }
    if (this.market && this.marketHasMore) total++;
    return total;
  }

  private scrollElevatorChipIntoView(sectionIds: string[], activeId: string): void {
    const chipIndex = sectionIds.indexOf(activeId);
    if (chipIndex >= 0) {
      this.elevatorChipScroller.scrollToIndex(chipIndex, !this.layout.reduceMotion, ScrollAlign.CENTER);
    }
  }

  private jumpElevator(sectionId: string, sections: CapabilityCategorySection[], startIndices: Map<string, number>, isMarket: boolean): void {
    const index = startIndices.get(sectionId);
    if (index === undefined) return;
    if (isMarket) this.activeMarketSection = sectionId;
    else this.activeConnectionSection = sectionId;
    this.scrollElevatorChipIntoView(sections.map((s: CapabilityCategorySection): string => s.id), sectionId);
    this.elevatorJumping = true;
    clearTimeout(this.elevatorJumpTimer);
    this.scroller.scrollToIndex(index, !this.layout.reduceMotion, ScrollAlign.START);
    this.elevatorJumpTimer = setTimeout((): void => { this.elevatorJumping = false; }, 450);
  }

  private sectionForEachKey(section: CapabilityCategorySection): string {
    return section.id + ':' + section.items.map((item: XopcCapabilityItem): string => item.id).join(',');
  }

  @Builder
  private elevatorBar(tabs: ElevatorTab[], activeId: string, onSelect: (id: string) => void) {
    List({ space: 8, scroller: this.elevatorChipScroller }) {
      ForEach(tabs, (tab: ElevatorTab): void => {
        ListItem() {
          Button({ type: ButtonType.Capsule }) {
            Row({ space: 6 }) {
              Text(tab.label)
                .fontSize(13.5)
                .fontWeight(activeId === tab.id ? FontWeight.Bold : FontWeight.Medium)
                .fontColor(activeId === tab.id ? this.colors.panel : this.colors.foreground)
                .maxLines(1)
              if (tab.showIndicatorDot) {
                Circle({ width: 6, height: 6 }).fill(this.colors.success)
              }
            }
          }.id(tab.elementId).height(34).padding({ left: 14, right: 14 })
            .backgroundColor(activeId === tab.id ? this.colors.foreground : this.colors.grouped)
            .clickEffect(xopcClickEffect())
            .onClick((): void => { onSelect(tab.id); })
        }
      }, (tab: ElevatorTab): string => tab.id + ':' + this.getLabel(tab.label))
    }.listDirection(Axis.Horizontal).scrollBar(BarState.Off).width('100%').height(44)
      .contentStartOffset(XOPC_PAGE_PADDING_X).contentEndOffset(XOPC_PAGE_PADDING_X)
      .alignListItem(ListItemAlign.Center)
  }

  @Builder
  private skillLibrary() {
    Stack({ alignContent: Alignment.Top }) {
      Column({ space: 8 }) {
        List({ space: 8, scroller: this.scroller }) {
          if (!this.searchOpen && this.query.trim()) {
            ListItem() {
              Row() {
                XopcActiveSearchChip({
                  query: this.query.trim(),
                  chipId: 'capability-active-search-chip',
                  clearId: 'capability-active-search-clear',
                  onEdit: (): void => { this.searchOpen = true; },
                  onClear: (): void => { this.closeSearch(); },
                })
              }.width('100%')
            }
          }
          if (this.market && !this.skillBusy && !this.skillError && this.marketResult && this.marketSections().length === 0) {
            ListItem() {
              Scroll() {
                Row({ space: 8 }) {
                  this.skillChip('', $r('app.string.connect_apps_cat_all'))
                  ForEach(this.marketResult.categories, (category: SkillCategory): void => {
                    this.skillChip(category.id, category.label)
                  }, (category: SkillCategory): string => category.id + ':' + category.label)
                }
              }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%').align(Alignment.Start)
            }
          }
          if (this.skillBusy) {
            ListItem() { XopcListSkeleton() }.id('skill-library-loading')
          } else {
            if (this.skillError || (this.market && this.marketResult?.incomplete)) {
              ListItem() {
                XopcInlineBanner({
                  message: this.skillError ? $r('app.string.capability_load_failed') : $r('app.string.capability_partial'),
                  actionLabel: $r('app.string.capability_retry'),
                  onAction: (): void => {
                    if (this.market) this.scheduleMarket();
                    else void this.load(true);
                  },
                })
              }
            }
            if (this.market && this.skillError) {
              ListItem() {
                Button($r('app.string.skill_search_store')).onClick((): void => { this.openSkillMarket(); })
              }
            } else {
              if (!this.market && this.skillItems.length > 0) {
                ListItem() {
                  Text(this.getLabel($r('app.string.skill_enabled')) + ' ' + this.enabledCount + ' / ' + this.skillItems.length)
                    .fontSize(14).fontColor(this.colors.secondary)
                }
              }
              if (!this.skillItems.length && !this.skillError) {
                ListItem() {
                  XopcEmptyHint({ message: this.query.trim() ? $r('app.string.capability_no_matches') : $r('app.string.capability_empty'),
                    centered: true }).id('skill-library-empty')
                }
              }
              if (this.market && this.marketSections().length > 0) {
                ForEach(this.marketSections(), (section: CapabilityCategorySection): void => {
                  ListItem() {
                    Text(section.title).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                      .padding({ left: 4, top: 10, bottom: 2 })
                  }
                  ForEach(section.items, (item: XopcCapabilityItem): void => {
                    ListItem() { this.skillRow(item) }
                  }, (item: XopcCapabilityItem): string => item.id + ':' + item.group + ':' + (item.targetId ?? '') + ':' + item.name + ':' + this.skillRowRevision)
                }, (section: CapabilityCategorySection): string => this.sectionForEachKey(section))
              } else {
                ForEach(this.skillItems, (item: XopcCapabilityItem): void => {
                  ListItem() { this.skillRow(item) }
                }, (item: XopcCapabilityItem): string => item.id + ':' + item.group + ':' + (item.targetId ?? '') + ':' + item.name + ':' + this.skillRowRevision)
              }
              if (!this.market && (this.query.trim() || !this.skillItems.length)) {
                ListItem() {
                  Button($r('app.string.skill_search_store')).backgroundColor(Color.Transparent).fontColor(this.colors.chat.action)
                    .onClick((): void => { this.selectMarket(true, true); })
                }
              }
              if (this.market && this.marketHasMore) {
                ListItem() {
                  XopcPaginationFooter({
                    loadingPage: this.marketLoadingMore,
                    failedPage: this.marketLoadMoreFailed,
                    onLoad: (): void => { this.loadMoreMarket(); },
                  })
                }
              }
            }
          }
        }.width('100%').layoutWeight(1)
          .contentStartOffset(this.market && this.marketSections().length > 0 ? XOPC_PAGE_HEADER_HEIGHT_VP + 48 : XOPC_PAGE_HEADER_HEIGHT_VP + 4)
          .contentEndOffset(this.undoSkill ? 12 : 78).scrollBar(BarState.Off)
          .onScrollIndex((start: number, end: number): void => {
            const sections = this.marketSections();
            const total = sections.length > 0 ? this.marketTotalItemCount(sections) : this.skillItems.length;
            if (this.market && !this.marketLoadMoreFailed && total > 0 && end >= total - 2) {
              this.loadMoreMarket();
            }
            if (this.market && !this.elevatorJumping && sections.length > 0) {
              const startIndices = this.marketSectionStartIndices(sections);
              const ids = sections.map((s: CapabilityCategorySection): string => s.id);
              const resolved = resolveElevatorActiveSection(ids, startIndices, start, end, total);
              if (resolved && resolved !== this.activeMarketSection) {
                this.activeMarketSection = resolved;
                this.scrollElevatorChipIntoView(ids, resolved);
              }
            }
          })
          .onScrollStop((): void => { this.elevatorJumping = false; })
          .onReachEnd((): void => {
            if (this.market && !this.marketLoadMoreFailed) this.loadMoreMarket();
          })
        if (this.undoSkill) {
          Column() {
            XopcUndoBar({
              message: this.undoSkill.name + ' · ' + this.getLabel(this.undoSkill.group === 'disabled'
                ? $r('app.string.skill_enabled') : $r('app.string.capability_disabled')),
              actionLabel: $r('app.string.skill_undo'), busy: this.loading || this.savingSkill,
              onUndo: (): void => { if (this.undoSkill) void this.saveSkill(this.undoSkill, true); },
            })
          }.width('100%').padding({ bottom: 80 })
        }
      }.width('100%').layoutWeight(1)
      if (this.market && this.marketSections().length > 0) {
        Column() {
          this.elevatorBar(
            this.marketSections().map((section: CapabilityCategorySection): ElevatorTab => ({
              id: section.id,
              label: section.title,
              elementId: 'skill-market-tab-' + section.id,
            })),
            this.activeMarketSection || this.marketSections()[0].id,
            (id: string): void => {
              const sections = this.marketSections();
              this.jumpElevator(id, sections, this.marketSectionStartIndices(sections), true);
            },
          )
        }.id('skill-market-elevator-bar').width('100%').margin({ top: XOPC_PAGE_HEADER_HEIGHT_VP })
          .backgroundColor(this.colors.surface)
      }
    }.width('100%').layoutWeight(1)
  }

  private agentStoreSections(): AgentStoreCategorySection[] {
    if (!this.agentStore || this.agentStoreLoading || this.agentStoreFailed || !this.agentStoreResult) return [];
    return buildAgentStoreElevatorSections(
      this.agentStoreResult.items,
      this.agentStoreResult.categories,
      this.fallbackCategoryTitle(),
    );
  }

  private agentStorePrefixCount(): number {
    let count = 0;
    if (!this.searchOpen && this.query.trim()) count++;
    if (this.agentStoreLoading) return count;
    if (this.agentStoreFailed) count++;
    if (!this.agentStoreFailed && (this.agentStoreResult?.items.length ?? 0) === 0) count++;
    return count;
  }

  private agentStoreSectionStartIndices(sections: AgentStoreCategorySection[]): Map<string, number> {
    const map: Map<string, number> = new Map<string, number>();
    if (this.agentStoreLoading) return map;
    let cursor = this.agentStorePrefixCount();
    for (const section of sections) {
      map.set(section.id, cursor);
      cursor += 1 + section.items.length;
    }
    return map;
  }

  private agentStoreTotalItemCount(sections: AgentStoreCategorySection[]): number {
    let total = this.agentStorePrefixCount();
    for (const section of sections) {
      total += 1 + section.items.length;
    }
    if (this.agentStoreHasMore) total++;
    return total;
  }

  private jumpAgentStoreElevator(sectionId: string, sections: AgentStoreCategorySection[]): void {
    const startIndices = this.agentStoreSectionStartIndices(sections);
    const index = startIndices.get(sectionId);
    if (index === undefined) return;
    this.activeAgentStoreSection = sectionId;
    this.scrollElevatorChipIntoView(sections.map((s: AgentStoreCategorySection): string => s.id), sectionId);
    this.elevatorJumping = true;
    clearTimeout(this.elevatorJumpTimer);
    this.scroller.scrollToIndex(index, !this.layout.reduceMotion, ScrollAlign.START);
    this.elevatorJumpTimer = setTimeout((): void => { this.elevatorJumping = false; }, 450);
  }

  @Builder
  private agentStoreRow(item: StoreAgentCatalogItem) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: CAPABILITY_CARD_GAP }) {
        if (item.iconUrl.length > 0) {
          XopcCapabilityLogo({ category: 'agents', iconUrl: item.iconUrl ?? '', label: item.title, extent: 46 })
        } else {
          Column() {
            Text(item.emoji || '🤖').fontSize(21)
          }.width(46).height(46).borderRadius(14).backgroundColor(this.colors.accentSoft)
            .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
        }
        Column({ space: 3 }) {
          Row({ space: 5 }) {
            Text(item.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
            if (item.verified) {
              Text($r('app.string.agent_store_official')).fontSize(10.5).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.chat.action).padding({ left: 6, right: 6, top: 2, bottom: 2 })
                .borderRadius(999).backgroundColor(this.colors.accentSoft)
            }
          }.width('100%')
          if (item.description.length > 0) {
            Text(item.description).fontSize(13).fontColor(this.colors.secondary)
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).lineHeight(18)
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        Text(item.installed ? $r('app.string.capability_installed') : $r('app.string.capability_action_install'))
          .fontSize(12.5).fontWeight(FontWeight.Medium)
          .fontColor(item.installed ? this.colors.success : this.colors.chat.action)
          .padding({ left: 11, right: 11, top: 5, bottom: 5 })
          .borderRadius(999)
          .backgroundColor(item.installed ? this.colors.successSoft : this.colors.accentSoft)
      }.width('100%').constraintSize({ minHeight: CAPABILITY_CARD_HEIGHT }).padding(CAPABILITY_CARD_PADDING)
    }.width('100%').padding(0).backgroundColor(this.colors.panel)
      .borderRadius(this.colors.corner(CAPABILITY_CARD_CORNER))
      .id('agent-store-row-' + item.name)
      .clickEffect(xopcClickEffect())
      .onClick((): void => {
        this.collapseSearch();
        this.agentStoreDetail = item;
        this.agentStoreDetailOpen = true;
      })
  }

  @Builder
  private agentStoreLibrary() {
    Stack({ alignContent: Alignment.Top }) {
      List({ space: 10, scroller: this.scroller }) {
        if (!this.searchOpen && this.query.trim()) {
          ListItem() {
            Row() {
              XopcActiveSearchChip({
                query: this.query.trim(),
                chipId: 'capability-active-search-chip',
                clearId: 'capability-active-search-clear',
                onEdit: (): void => { this.searchOpen = true; },
                onClear: (): void => { this.closeSearch(); },
              })
            }.width('100%')
          }
        }
        if (this.agentStoreLoading || (!this.agentStoreResult && !this.agentStoreFailed)) {
          ListItem() { XopcListSkeleton() }.id('agent-store-loading')
        } else if (this.agentStoreFailed) {
          ListItem() {
            XopcInlineBanner({
              message: $r('app.string.capability_load_failed'),
              actionLabel: $r('app.string.capability_retry'),
              onAction: (): void => { this.scheduleAgentStore(); },
            })
          }
        } else if ((this.agentStoreResult?.items.length ?? 0) === 0) {
          ListItem() {
            XopcEmptyHint({
              message: this.query.trim() ? $r('app.string.capability_no_matches') : $r('app.string.capability_empty'),
              actionLabel: this.query.trim() ? $r('app.string.capability_clear') : '',
              centered: true,
              onAction: (): void => { this.updateQuery(''); },
            }).id('agent-store-empty')
          }
        } else if (this.agentStoreSections().length > 0) {
          ForEach(this.agentStoreSections(), (section: AgentStoreCategorySection): void => {
            ListItem() {
              Text(section.title).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                .padding({ left: 4, top: 10, bottom: 2 })
            }
            ForEach(section.items, (item: StoreAgentCatalogItem): void => {
              ListItem() { this.agentStoreRow(item) }
            }, (item: StoreAgentCatalogItem): string => item.name + ':' + String(item.installed))
          }, (section: AgentStoreCategorySection): string => section.id + ':' + section.items.map((i: StoreAgentCatalogItem): string => i.name + String(i.installed)).join(','))
          if (this.agentStoreHasMore) {
            ListItem() {
              XopcPaginationFooter({
                loadingPage: this.agentStoreLoadingMore,
                failedPage: this.agentStoreLoadMoreFailed,
                onLoad: (): void => { this.loadMoreAgentStore(); },
              })
            }
          }
        } else {
          ForEach(this.agentStoreResult?.items ?? [], (item: StoreAgentCatalogItem): void => {
            ListItem() { this.agentStoreRow(item) }
          }, (item: StoreAgentCatalogItem): string => item.name + ':' + String(item.installed))
          if (this.agentStoreHasMore) {
            ListItem() {
              XopcPaginationFooter({
                loadingPage: this.agentStoreLoadingMore,
                failedPage: this.agentStoreLoadMoreFailed,
                onLoad: (): void => { this.loadMoreAgentStore(); },
              })
            }
          }
        }
      }.width('100%').height('100%').scrollBar(BarState.Off)
        .contentStartOffset(this.agentStoreSections().length > 0 ? this.headerClearance() + 48 : this.headerClearance() + 4)
        .contentEndOffset(78)
        .onScrollIndex((start: number, end: number): void => {
          const sections = this.agentStoreSections();
          const total = sections.length > 0 ? this.agentStoreTotalItemCount(sections) : (this.agentStoreResult?.items.length ?? 0);
          if (!this.agentStoreLoadMoreFailed && total > 0 && end >= total - 2) {
            this.loadMoreAgentStore();
          }
          if (!this.elevatorJumping && sections.length > 0) {
            const startIndices = this.agentStoreSectionStartIndices(sections);
            const ids = sections.map((s: AgentStoreCategorySection): string => s.id);
            const resolved = resolveElevatorActiveSection(ids, startIndices, start, end, total);
            if (resolved && resolved !== this.activeAgentStoreSection) {
              this.activeAgentStoreSection = resolved;
              this.scrollElevatorChipIntoView(ids, resolved);
            }
          }
        })
        .onScrollStop((): void => { this.elevatorJumping = false; })
        .onReachEnd((): void => {
          if (!this.agentStoreLoadMoreFailed) this.loadMoreAgentStore();
        })
      if (this.agentStoreSections().length > 0) {
        Column() {
          this.elevatorBar(
            this.agentStoreSections().map((section: AgentStoreCategorySection): ElevatorTab => ({
              id: section.id,
              label: section.title,
              elementId: 'agent-store-tab-' + section.id,
              showIndicatorDot: section.items.some((item: StoreAgentCatalogItem): boolean => item.installed),
            })),
            this.activeAgentStoreSection || this.agentStoreSections()[0].id,
            (id: string): void => {
              this.jumpAgentStoreElevator(id, this.agentStoreSections());
            },
          )
        }.id('agent-store-elevator-bar').width('100%').margin({ top: this.headerClearance() })
          .backgroundColor(this.colors.surface)
      }
    }.width('100%').layoutWeight(1)
  }

  @Builder
  catalogList() {
    Stack({ alignContent: Alignment.Top }) {
      Refresh({ refreshing: this.loading && this.catalog !== undefined }) {
        List({ space: 10, scroller: this.scroller }) {
          if ((this.category === 'connections' || this.category === 'agents') && !this.searchOpen && this.query.trim().length > 0) {
            ListItem() {
              Row() {
                XopcActiveSearchChip({
                  query: this.query.trim(),
                  chipId: 'capability-active-search-chip',
                  clearId: 'capability-active-search-clear',
                  onEdit: (): void => { this.searchOpen = true; },
                  onClear: (): void => { this.closeSearch(); },
                })
              }.width('100%').padding({ bottom: 4 })
            }
          }
          if (!this.failed && !this.catalog) { ListItem() { XopcListSkeleton() }.id('capability-loading') }
          if (this.failed && !this.catalog) {
            ListItem() {
              XopcErrorState({ error: 'LOAD_FAILED', context: 'collection',
                actionLabel: $r('app.string.capability_retry'),
                onAction: (): void => { void this.load(true); } })
            }
          } else if (this.failed || this.catalog?.incomplete) {
            ListItem() {
              XopcInlineBanner({
                message: this.failed ? $r('app.string.capability_load_failed') : $r('app.string.capability_partial'),
                actionLabel: $r('app.string.capability_retry'),
                busy: this.loading,
                onAction: (): void => { void this.load(true); },
              })
            }
          }
          if (this.catalog && !this.loading && !this.failed && !this.matches().length) {
            ListItem() {
              XopcEmptyHint({
                message: this.query.trim() ? $r('app.string.capability_no_matches') : $r('app.string.capability_empty'),
                actionLabel: this.query ? $r('app.string.capability_clear') : '',
                centered: true,
                onAction: (): void => { this.updateQuery(''); },
              }).id('capability-empty')
            }
          }
          if (this.category === 'connections' && this.connectionSections().length > 0) {
            ForEach(this.connectionSections(), (section: CapabilityCategorySection): void => {
              ListItem() {
                Text(section.title).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                  .padding({ left: 4, top: 14, bottom: 2 })
              }
              ForEach(section.items, (item: XopcCapabilityItem): void => {
                ListItem() { this.itemRow(item) }
              }, (item: XopcCapabilityItem): string => item.id + ':' + item.name + ':' + (item.description ?? '')
                + ':' + (item.avatar ?? '') + ':' + (item.iconUrl ?? '').slice(-64))
            }, (section: CapabilityCategorySection): string => this.sectionForEachKey(section))
          } else {
            ForEach(groups, (group: string) => {
              if (this.rows(group).length) {
                ListItem() {
                  Text(this.groupTitle(group)).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                    .padding({ left: 4, top: 14, bottom: 2 })
                }
                ForEach(this.rows(group), (item: XopcCapabilityItem) => {
                  ListItem() { this.itemRow(item) }
                }, (item: XopcCapabilityItem): string => item.id + ':' + item.name + ':' + (item.description ?? '')
                  + ':' + (item.avatar ?? '') + ':' + (item.iconUrl ?? '').slice(-64))
              }
            }, (group: string): string => group)
          }
          if (this.category === 'agents' && !this.agentStore && !this.loading && (this.query.trim().length > 0 || !this.matches().length)) {
            ListItem() {
              Row() {
                Button($r('app.string.agent_search_store'))
                  .id('capability-search-agent-store')
                  .backgroundColor(Color.Transparent)
                  .fontColor(this.colors.chat.action)
                  .fontSize(14)
                  .onClick((): void => { this.selectAgentStore(true, true); })
              }.width('100%').justifyContent(FlexAlign.Center).padding({ top: 4 })
            }
          }
        }.width('100%').height('100%').scrollBar(BarState.Off)
          .contentStartOffset(this.category === 'connections' && this.connectionSections().length > 0
            ? this.headerClearance() + 48 : this.headerClearance() + 4)
          .onScrollIndex((start: number, end: number): void => {
            if (this.category === 'connections' && !this.elevatorJumping) {
              const sections = this.connectionSections();
              if (sections.length > 0) {
                const startIndices = this.connectionSectionStartIndices(sections);
                const ids = sections.map((s: CapabilityCategorySection): string => s.id);
                const total = this.connectionTotalItemCount(sections);
                const resolved = resolveElevatorActiveSection(ids, startIndices, start, end, total);
                if (resolved && resolved !== this.activeConnectionSection) {
                  this.activeConnectionSection = resolved;
                  this.scrollElevatorChipIntoView(ids, resolved);
                }
              }
            }
          })
          .onScrollStop((): void => { this.elevatorJumping = false; })
          .contentEndOffset(78)
      }.width('100%').layoutWeight(1).pullToRefresh(!this.loading).onRefreshing((): void => { void this.load(true); })
      if (this.category === 'connections' && this.connectionSections().length > 0) {
        Column() {
          this.elevatorBar(
            this.connectionSections().map((section: CapabilityCategorySection): ElevatorTab => ({
              id: section.id,
              label: section.title,
              elementId: 'capability-connection-tab-' + section.id,
            })),
            this.activeConnectionSection || this.connectionSections()[0].id,
            (id: string): void => {
              const sections = this.connectionSections();
              this.jumpElevator(id, sections, this.connectionSectionStartIndices(sections), false);
            },
          )
        }.id('capability-connections-elevator-bar').width('100%').margin({ top: this.headerClearance() })
          .backgroundColor(this.colors.surface)
      }
    }.width('100%').layoutWeight(1)
  }
}
