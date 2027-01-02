import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@kit.ArkUI', () => ({
  RectShape: class {},
  curves: {
    cubicBezierCurve: () => ({ curve: 'bezier' }),
    interpolatingSpring: () => ({ curve: 'spring' }),
  },
}));

vi.hoisted(() => {
  Object.assign(globalThis, {
    $r: (name: string) => name,
    ObservedV2: (value: unknown) => value,
    Trace: () => undefined,
    SheetSize: { LARGE: 'LARGE', MEDIUM: 'MEDIUM' },
    SheetKeyboardAvoidMode: { NONE: 0, TRANSLATE_AND_RESIZE: 1, RESIZE_ONLY: 2, TRANSLATE_AND_SCROLL: 3 },
    ClickEffectLevel: { LIGHT: 0 },
    MenuPreviewMode: { NONE: 0, IMAGE: 1 },
    HapticFeedbackMode: { DISABLED: 0, ENABLED: 1, AUTO: 2 },
    BlurStyle: { NONE: 0 },
  });
});

import {
  XOPC_MOTION_PAGER_MS,
  XOPC_MOTION_STANDARD_MS,
  xopcMotionDuration,
  xopcPagerAnimated,
  xopcPagerDuration,
} from '../entry/src/main/ets/common/motionTokens.ets';
import { xopcContextMenuOptions, xopcSheetOptions } from '../entry/src/main/ets/common/dialogActions.ets';
import { xopcBottomDockInset } from '../entry/src/main/ets/common/composerLayout.ets';
import { appThemeColors } from '../entry/src/main/ets/common/themePalette.ets';

const etsRoot = new URL('../entry/src/main/ets/', import.meta.url).pathname;

function collectViewFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...collectViewFiles(full));
    else if (entry.name.endsWith('.ets')) results.push(full);
  }
  return results;
}

const uiFiles = [
  ...collectViewFiles(join(etsRoot, 'view')),
  ...collectViewFiles(join(etsRoot, 'pages')),
];

describe('HarmonyOS UI & interaction unification guard', () => {
  it('resolves motion durations and pager animation consistently with reduceMotion', () => {
    expect(xopcMotionDuration(XOPC_MOTION_STANDARD_MS, false)).toBe(220);
    expect(xopcMotionDuration(XOPC_MOTION_STANDARD_MS, true)).toBe(0);
    expect(xopcMotionDuration(-10, false)).toBe(0);
    expect(xopcPagerDuration(false)).toBe(XOPC_MOTION_PAGER_MS);
    expect(xopcPagerDuration(true)).toBe(0);
    expect(xopcPagerAnimated(false, 1)).toBe(true);
    expect(xopcPagerAnimated(false, 2)).toBe(false);
    expect(xopcPagerAnimated(true, 1)).toBe(false);
  });

  it('produces standardized sheet presets with consistent surfaces and chrome', () => {
    const compact = xopcSheetOptions('compact');
    expect(compact.height).toBe('45%');
    expect(compact.dragBar).toBe(true);
    expect(compact.showClose).toBe(false);
    expect(compact.backgroundColor).toBe(appThemeColors.panel);

    const medium = xopcSheetOptions('medium');
    expect(medium.height).toBe('70%');
    expect(medium.dragBar).toBe(true);

    const large = xopcSheetOptions('large');
    expect(large.height).toBe('LARGE');
    expect(large.dragBar).toBe(true);

    const immersive = xopcSheetOptions('immersive');
    expect(immersive.height).toBe('94%');
    expect(immersive.dragBar).toBe(false);
    expect(immersive.backgroundColor).toBe(appThemeColors.chat.canvas);
    expect(immersive.keyboardAvoidMode).toBeUndefined();

    const resizedImmersive = xopcSheetOptions('immersive', { keyboardAvoidMode: SheetKeyboardAvoidMode.RESIZE_ONLY });
    expect(resizedImmersive.keyboardAvoidMode).toBe(SheetKeyboardAvoidMode.RESIZE_ONLY);
    const noAvoid = xopcSheetOptions('immersive', { keyboardAvoidMode: SheetKeyboardAvoidMode.NONE });
    expect(noAvoid.keyboardAvoidMode).toBe(SheetKeyboardAvoidMode.NONE);
  });

  it('forbids legacy showAlertDialog and showActionSheet across all views', () => {
    for (const file of uiFiles) {
      const rel = relative(etsRoot, file);
      const source = readFileSync(file, 'utf8');
      expect(source, `${rel} must use xopcConfirmDialog instead of showAlertDialog`).not.toMatch(/\bshowAlertDialog\s*\(/);
      expect(source, `${rel} must use bindContextMenu/bindMenu instead of showActionSheet`).not.toMatch(/\bshowActionSheet\s*\(/);
    }
  });

  it('enforces unified overflow iconography across all views', () => {
    for (const file of uiFiles) {
      const rel = relative(etsRoot, file);
      const source = readFileSync(file, 'utf8');
      expect(source, `${rel} must use xopcMoreIcon() instead of dot_grid_1x2`).not.toContain('dot_grid_1x2');
      expect(source, `${rel} must use xopcMoreIcon() instead of literal ellipsis text`).not.toMatch(/['"](?:⋯|•••)['"]/);
    }
  });

  it('forbids hardcoded business hex colors in views (only physical QR code foreground allowed)', () => {
    const allowedHexFiles = new Set(['view/ShareResultView.ets']);
    for (const file of uiFiles) {
      const rel = relative(etsRoot, file);
      if (allowedHexFiles.has(rel)) continue;
      const source = readFileSync(file, 'utf8');
      expect(source, `${rel} must use semantic appThemeColors instead of hardcoded hex`).not.toMatch(/['"]#[0-9a-fA-F]{6,8}['"]/);
    }
  });

  it('routes every bindSheet through xopcSheetOptions and every Swiper duration through motionTokens', () => {
    for (const file of uiFiles) {
      const rel = relative(etsRoot, file);
      const source = readFileSync(file, 'utf8');
      expect(source, `${rel} must use xopcPagerDuration instead of hardcoded 230/240`).not.toMatch(/\.duration\([^)]*(?:230|240)\)/);
      if (source.includes('.bindSheet(')) {
        expect(source, `${rel} must use xopcSheetOptions for bindSheet`).toContain('xopcSheetOptions(');
      }
    }
  });

  it('uses XopcPageHeader on FilesView, CapabilitiesView, GatewayProfilesView, and SessionsView', () => {
    for (const view of ['FilesView.ets', 'CapabilitiesView.ets', 'GatewayProfilesView.ets', 'SessionsView.ets']) {
      const source = readFileSync(join(etsRoot, 'view', view), 'utf8');
      expect(source, `${view} should render XopcPageHeader`).toContain('XopcPageHeader(');
    }
  });

  it('routes all toasts through xopcToast outside dialogActions.ets', () => {
    const allFiles = [...uiFiles, ...collectViewFiles(join(etsRoot, 'service'))];
    for (const file of allFiles) {
      const rel = relative(etsRoot, file);
      const source = readFileSync(file, 'utf8');
      expect(source, `${rel} must use xopcToast instead of direct showToast`).not.toMatch(/\.showToast\s*\(/);
    }
  });

  it('keeps auxiliary semantic colors bit-for-bit aligned with the three-platform spec', () => {
    const rawColors = JSON.parse(
      readFileSync(new URL('../entry/src/main/resources/base/element/color.json', import.meta.url), 'utf8'),
    ) as { color: Array<{ name: string; value: string }> };
    const palette = new Map(rawColors.color.map((item) => [item.name, item.value]));
    const expected: Record<string, string> = {
      theme_scrim_light: '#61000000',
      theme_scrim_dark: '#7A000000',
      theme_warning_fill_light: '#FFF2D2',
      theme_warning_foreground_light: '#734600',
      theme_warning_fill_dark: '#352C22',
      theme_warning_foreground_dark: '#FFBC63',
      theme_danger_soft_light: '#FDECEC',
      theme_danger_soft_dark: '#382124',
      theme_success_light: '#176141',
      theme_success_dark: '#66D89A',
      theme_success_soft_light: '#E6F5EC',
      theme_success_soft_dark: '#1A2F24',
    };
    for (const [name, value] of Object.entries(expected)) {
      expect(palette.get(name), `${name} must match canonical three-platform RGB`).toBe(value);
    }
    try {
      appThemeColors.apply('default', true);
      expect(appThemeColors.success).toBe('app.color.theme_success_dark');
      expect(appThemeColors.successSoft).toBe('app.color.theme_success_soft_dark');
      appThemeColors.apply('default', false);
      expect(appThemeColors.success).toBe('app.color.theme_success_light');
      expect(appThemeColors.successSoft).toBe('app.color.theme_success_soft_light');
    } finally {
      appThemeColors.apply('default', false);
    }
  });

  it('adopts XopcSheetHeader across high-frequency bottom sheets', () => {
    const required = [
      'ShareResultView.ets',
      'ChatOptions.ets',
      'ChatContext.ets',
      'AssistantSettings.ets',
      'ConversationShare.ets',
      'ModelSettingsView.ets',
      'AboutYouView.ets',
      'SessionRenameForm.ets',
    ];
    for (const view of required) {
      const source = readFileSync(join(etsRoot, 'view', view), 'utf8');
      expect(source, `${view} should render XopcSheetHeader`).toContain('XopcSheetHeader(');
    }
  });

  it('clears bottomChromeInset under batch action bars on root tabs', () => {
    const notesTab = readFileSync(join(etsRoot, 'view', 'NotesTabView.ets'), 'utf8');
    expect(notesTab).toContain("barId: 'notes-batch-bar'");
    expect(notesTab).toContain('Column() { this.batchBar() }.width(\'100%\')');
    expect(notesTab).toContain('this.bottomChromeInset');
    expect(notesTab).toContain('selectionTitle: this.model.selecting');
    const home = readFileSync(join(etsRoot, 'view', 'HomeView.ets'), 'utf8');
    expect(home).toContain('notesBackHandler');
  });

  it('keeps page headers transparent with capsule pills across views', () => {
    const components = readFileSync(join(etsRoot, 'view', 'MobileComponents.ets'), 'utf8');
    expect(components).toContain('export const XOPC_PAGE_HEADER_HEIGHT_VP');
    expect(components).toContain('.backgroundColor(Color.Transparent)');
    expect(components).toContain('.hitTestBehavior(HitTestMode.None)');
    expect(components).toContain('.borderRadius(22).backgroundColor(this.colors.panel)');
    expect(components).not.toContain('return this.colors.light ? this.colors.panel : Color.Transparent;');

    const chat = readFileSync(join(etsRoot, 'view', 'ChatView.ets'), 'utf8');
    expect(chat).toContain(".id('chat-floating-header').width('100%')");
    expect(chat).not.toContain(".id('chat-floating-header').width('100%')\n      .backgroundColor(this.colors.chat.canvas)");
    expect(chat).toContain('.backgroundColor(Color.Transparent)\n      .hitTestBehavior(HitTestMode.None)');
    expect(chat).toContain(".id('chat-context-collar')");

    const taskHeader = readFileSync(join(etsRoot, 'view', 'TaskChatHeader.ets'), 'utf8');
    expect(taskHeader).toContain('.backgroundColor(Color.Transparent)');
    expect(taskHeader).toContain('.hitTestBehavior(HitTestMode.None)');
    expect(taskHeader).toContain(".id('task-chat-title-pill')");
    expect(taskHeader).toContain('.borderRadius(22).backgroundColor(this.colors.panel)');
    expect(taskHeader).not.toContain('.backgroundColor(this.colors.chat.canvas)');
    expect(taskHeader).not.toContain('.height(0.5).backgroundColor(this.colors.border)');

    const home = readFileSync(join(etsRoot, 'view', 'HomeView.ets'), 'utf8');
    const moreSection = home.slice(home.indexOf('moreContent(pushed: boolean)'), home.indexOf('private moreShortcutForPage('));
    expect(moreSection).toContain('Stack({ alignContent: Alignment.Top })');
    expect(moreSection).toContain('top: XOPC_PAGE_HEADER_HEIGHT_VP + 8');

    const workspace = readFileSync(join(etsRoot, 'view', 'WorkspaceView.ets'), 'utf8');
    expect(workspace).not.toContain("}.height('100%').width('100%').padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })");
    expect(workspace).toContain('.height(44).padding({ left: 16, right: 16 }).borderRadius(22).backgroundColor(this.colors.panel)');

    const automationsTab = readFileSync(join(etsRoot, 'view', 'AutomationsTabView.ets'), 'utf8');
    expect(automationsTab).toContain('.borderRadius(22)');
    expect(automationsTab).not.toContain("}.width('100%').height('100%').padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })");

    const spacesHub = readFileSync(join(etsRoot, 'view', 'SpacesHubView.ets'), 'utf8');
    expect(spacesHub).toContain('.contentStartOffset(XOPC_PAGE_HEADER_HEIGHT_VP + 6)');
    expect(spacesHub).not.toContain('.padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })');

    const spaceContainer = readFileSync(join(etsRoot, 'view', 'SpaceContainerView.ets'), 'utf8');
    expect(spaceContainer).toContain('.borderRadius(22)');
    expect(spaceContainer).toContain('.backgroundColor(this.colors.panel)');

    const capabilities = readFileSync(join(etsRoot, 'view', 'CapabilitiesView.ets'), 'utf8');
    expect(capabilities).toContain('XOPC_PAGE_HEADER_HEIGHT_VP + 4');
    expect(capabilities).toContain('capability-connections-elevator-bar');
    expect(capabilities).toContain('skill-market-elevator-bar');
    expect(capabilities).not.toContain(".layoutWeight(1).width('100%').padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })");
    expect(capabilities).not.toContain(".width('100%').layoutWeight(1).padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })");
    const skillLibSection = capabilities.slice(capabilities.indexOf('private skillLibrary()'));
    expect(skillLibSection.indexOf('List({ space: 8, scroller: this.scroller })')).toBeGreaterThan(-1);
    expect(skillLibSection.indexOf('this.skillChip(')).toBeGreaterThan(skillLibSection.indexOf('List({ space: 8, scroller: this.scroller })'));

    const notesTab = readFileSync(join(etsRoot, 'view', 'NotesTabView.ets'), 'utf8');
    const notesBody = notesTab.slice(notesTab.indexOf('private notesListBody()'), notesTab.indexOf('batchBar()'));
    expect(notesBody.indexOf('this.tagFilterBar()')).toBeGreaterThan(notesBody.indexOf('List({ space: 8, scroller: this.listScroller })'));

    const sessions = readFileSync(join(etsRoot, 'view', 'SessionsView.ets'), 'utf8');
    expect(sessions).not.toContain("Column() { this.groupList() }.width('100%').height('100%').padding({ top: this.headerClearance() })");
    const groupListSection = sessions.slice(sessions.indexOf('private groupList()'), sessions.indexOf('get rows():'));
    expect(groupListSection).toContain('.contentStartOffset(this.headerClearance())');

    const notesView = readFileSync(join(etsRoot, 'view', 'NotesView.ets'), 'utf8');
    expect(notesView).not.toContain("}.width('100%').height('100%').padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })");

    const filesView = readFileSync(join(etsRoot, 'view', 'FilesView.ets'), 'utf8');
    expect(filesView).toContain('.contentStartOffset(');
  });

  it('computes xopcBottomDockInset accurately across rootTab and searchOpen states', () => {
    expect(xopcBottomDockInset(true, false, 48)).toBe(48);
    expect(xopcBottomDockInset(true, true, 48)).toBe(0);
    expect(xopcBottomDockInset(false, false, 48)).toBe(0);
    expect(xopcBottomDockInset(false, true, 48)).toBe(0);
    expect(xopcBottomDockInset(true, false, 0)).toBe(0);
  });

  it('enforces unified bottom search + create dock across collection views and guards against bottom safe-area double-counting', () => {
    const createViews = [
      'WorkspaceView.ets',
      'NotesTabView.ets',
      'SessionsView.ets',
      'CapabilitiesView.ets',
      'SpacesHubView.ets',
      'FilesView.ets',
      'ConnectAppsSheet.ets',
      'AutomationsTabView.ets',
    ];
    for (const view of createViews) {
      const source = readFileSync(join(etsRoot, 'view', view), 'utf8');
      expect(source, `${view} must adopt XopcBottomActionSearchBar`).toContain('XopcBottomActionSearchBar(');
      expect(source, `${view} must reuse XopcDockCreateButton`).toContain('XopcDockCreateButton(');
      expect(source, `${view} must not put a + create button inside XopcPageHeader`).not.toMatch(
        /XopcPageHeader\(\{[\s\S]*?actionIcon:\s*\$r\('sys\.symbol\.plus'\)/,
      );
    }

    for (const view of ['SpaceLibraryView.ets', 'AboutYouView.ets', 'CapabilitiesView.ets', 'FilesView.ets', 'HomeView.ets']) {
      const source = readFileSync(join(etsRoot, 'view', view), 'utf8');
      expect(source, `${view} must adopt XopcPageBottomSearchBar`).toContain('XopcPageBottomSearchBar(');
    }

    for (const view of ['FilesView.ets', 'CapabilitiesView.ets', 'SpaceLibraryView.ets', 'WorkspaceView.ets', 'SpacesHubView.ets']) {
      const source = readFileSync(join(etsRoot, 'view', view), 'utf8');
      expect(source, `${view} must not render top-expanded XopcPageSearchField`).not.toContain('XopcPageSearchField(');
    }

    const aboutYou = readFileSync(join(etsRoot, 'view', 'AboutYouView.ets'), 'utf8');
    expect(aboutYou, 'AboutYouView must not expose top header search toggle').not.toContain("searchId: 'about-you-search-open'");
    expect(aboutYou, 'AboutYouView must dock bottom search bar').toContain("openId: 'about-you-search-open'");

    const components = readFileSync(join(etsRoot, 'view', 'MobileComponents.ets'), 'utf8');
    expect(components, 'MobileComponents must export xopcBottomDockInset').toContain('export function xopcBottomDockInset(');
    expect(components, 'XopcPageBottomSearchBar must support hasTabBarBelow').toContain('@Param hasTabBarBelow: boolean = false;');
    expect(components, 'XopcBottomActionSearchBar must support clearId').toContain("@Param clearId: string = 'bottom-search-clear';");
    expect(components, 'XopcDockCreateButton must support custom icon').toContain("@Param icon: Resource = $r('sys.symbol.plus');");

    for (const view of ['WorkspaceView.ets', 'NotesTabView.ets', 'SessionsView.ets', 'SpaceLibraryView.ets', 'SpacesHubView.ets', 'AutomationsTabView.ets']) {
      const source = readFileSync(join(etsRoot, 'view', view), 'utf8');
      expect(source, `${view} must compute bottom dock inset via xopcBottomDockInset`).toContain('xopcBottomDockInset(');
      expect(source, `${view} must not double-count systemBottomInsetPx inside safe-area-bounded bottom bars`).not.toContain('systemBottomInsetPx');
    }

    const connectApps = readFileSync(join(etsRoot, 'view', 'ConnectAppsSheet.ets'), 'utf8');
    expect(connectApps, 'ConnectAppsSheet must not double-count systemBottomInsetPx inside bindSheet').not.toContain('systemBottomInsetPx');
    expect(connectApps, 'ConnectAppsSheet must overlay bottom search bar in a Stack').toContain('Stack({ alignContent: Alignment.Bottom })');

    const home = readFileSync(join(etsRoot, 'view', 'HomeView.ets'), 'utf8');
    const dockSearchStart = home.indexOf('XopcDockSearchBar({');
    const floatingTabBarStart = home.indexOf('XopcFloatingTabBar({');
    expect(dockSearchStart).toBeGreaterThanOrEqual(0);
    expect(floatingTabBarStart).toBeGreaterThan(dockSearchStart);
    const dockSearchCall = home.slice(dockSearchStart, floatingTabBarStart);
    expect(dockSearchCall, 'HomeView XopcDockSearchBar must not add systemBottomInsetPx').not.toContain('systemBottomInsetPx');
    expect(dockSearchCall).toContain('bottomInset: 0,');
    const dockHeightStart = home.indexOf('@Computed get dockHeight()');
    const notesInsetStart = home.indexOf('@Computed get notesTabBottomInset()');
    expect(dockHeightStart).toBeGreaterThanOrEqual(0);
    expect(notesInsetStart).toBeGreaterThan(dockHeightStart);
    const dockHeightBlock = home.slice(dockHeightStart, notesInsetStart);
    expect(dockHeightBlock, 'HomeView dockHeight must not add systemBottomInsetPx').not.toContain('systemBottomInsetPx');
    expect(home).toContain("this.selectedTab !== 'library'");
    expect(home).toContain('this.librarySearchOpen = false;');
    expect(home).toContain('this.automationsSearchOpen = false;');
    expect(home).toContain('tabSearchDismissToken');
    expect(home).toContain('pushedBackHandlers');
  });

  it('routes every bindContextMenu through unified xopcContextMenuOptions and adopts Proposal A sidebar popovers', () => {
    const ctx = xopcContextMenuOptions();
    expect(ctx.preview).toBe(MenuPreviewMode.IMAGE);
    expect(ctx.hapticFeedbackMode).toBe(HapticFeedbackMode.ENABLED);
    expect(ctx.backgroundColor).toBe(appThemeColors.panel);
    expect(ctx.backgroundBlurStyle).toBe(BlurStyle.NONE);
    expect(ctx.borderRadius).toBeGreaterThan(0);
    expect(ctx.previewBorderRadius).toBe(ctx.borderRadius);
    expect(ctx.outlineWidth).toBe(0.5);
    expect(ctx.outlineColor).toBe(appThemeColors.border);

    for (const file of uiFiles) {
      const rel = relative(etsRoot, file);
      const source = readFileSync(file, 'utf8');
      const matches = source.match(/\.bindContextMenu\(/g);
      if (matches && matches.length > 0) {
        const routed = source.match(/xopcContextMenuOptions\(/g) ?? [];
        expect(routed.length, `${rel} must route every bindContextMenu through xopcContextMenuOptions`).toBeGreaterThanOrEqual(matches.length);
      }
    }

    const sidebar = readFileSync(join(etsRoot, 'view', 'ChatSidebar.ets'), 'utf8');
    expect(sidebar).toContain('xopcFloatingMenuTransition(');
    expect(sidebar).toContain('xopcScrimTransition(');
    expect(sidebar).not.toContain('private menuTransition(');

    const home = readFileSync(join(etsRoot, 'view', 'HomeView.ets'), 'utf8');
    expect(home).not.toContain('private moreMenuTransition(');
  });

  it('uses structured panel skeleton, inline button loading, and pulsing dot in CapabilityPanelView', () => {
    const panel = readFileSync(join(etsRoot, 'view', 'CapabilityPanelView.ets'), 'utf8');
    expect(panel, 'CapabilityPanelView must use XopcPanelSkeleton').toContain('XopcPanelSkeleton()');
    expect(panel, 'CapabilityPanelView must use XopcPanelFooterSkeleton').toContain('XopcPanelFooterSkeleton()');
    expect(panel, 'CapabilityPanelView must use XopcPulsingDot for polling state').toContain('XopcPulsingDot()');
    expect(panel, 'CapabilityPanelView must not fall back to generic XopcListSkeleton').not.toContain('XopcListSkeleton');
    expect(panel, 'CapabilityPanelView must not render XopcBrandLoading').not.toContain('XopcBrandLoading');
  });

  it('renders individual spaced row cards in SessionsView instead of fusing sibling conversations', () => {
    const sessions = readFileSync(join(etsRoot, 'view', 'SessionsView.ets'), 'utf8');
    expect(sessions, 'SessionsView must start every conversation row with rounded top corners').toContain('first: true,');
    expect(sessions, 'SessionsView must round conversation row bottom unless child tasks are expanded').toContain('last: !showExpandedTasks,');
    expect(sessions, 'SessionsView must space sibling conversation rows by XOPC_ITEM_GAP').toContain(
      'bottomGap: !showExpandedTasks && !isLastSessionInGroup ? XOPC_ITEM_GAP : 0,',
    );
    expect(sessions, 'SessionsView must apply bottomGap margin to each row card').toContain('.margin({ bottom: this.entry.bottomGap ?? 0 })');
    expect(sessions, 'SessionsView must not fuse sibling conversations across a section').not.toContain('first: index === 0,');
  });
});
