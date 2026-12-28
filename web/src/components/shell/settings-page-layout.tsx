import { ArrowLeft, ChevronRight, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router-dom';

import { APP_CHROME_DRAG_CLASS, APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { getShellChromeRuntime, resolveShellChromeLayout } from '@/components/shell/chrome-layout';
import { SettingsRouteFallback } from '@/components/shell/route-fallbacks';
import { SettingsModeToggle } from '@/components/shell/settings-mode-toggle';
import { SettingsScope } from '@/components/shell/settings-scope';
import { TabIcon } from '@/components/shell/tab-icons';
import { useAssistantProfile } from '@/features/assistant/use-assistant-profile';
import { ExtensionSettingsNav } from '@/features/extensions/extension-settings-nav';
import { SettingsAdvancedSection } from '@/features/settings/settings-advanced-section';
import { resolveSettingsBackTarget } from '@/features/settings/settings-nav-state';
import { messages, tabLabel } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useHistoryTraversalInstantNav, useIosHistoryTraversalTracker } from '@/lib/ios-history-traversal';
import { INSTANT_TRANSITION, NAV_SPRING } from '@/lib/motion';
import { preloadRouteForPath } from '@/lib/route-preload';
import { SETTINGS_SHEET_PORTAL_BODY_MQ } from '@/lib/settings-shell-dialog-layer';
import type { StoredLanguage } from '@/lib/storage';
import { useMediaQuery } from '@/lib/use-media-query';
import {
  isSettingsTabActiveAtPath,
  pathForTab,
  SETTINGS_SHELL_NAV_GROUPS,
} from '@/navigation';
import type { SettingsShellNavGroup } from '@/navigation';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import {
  isSettingsPathBlockedByCloudMode,
  isSettingsPathVisibleInMode,
  isSettingsTabVisibleInMode,
} from '@/navigation/settings-nav-visibility';
import { useLocaleStore } from '@/stores/locale-store';
import { useSettingsModeStore } from '@/stores/settings-mode-store';
import { clampSettingsRailWidthPx, useSettingsRailStore } from '@/stores/settings-rail-store';

const MOBILE_SETTINGS_MQ = '(max-width: 767px)';

/** Keep the settings rail rhythm aligned with the main app sidebar. */
function settingsNavLinkClass({ isActive, mobile = false }: { isActive: boolean; mobile?: boolean }) {
  return cn(
    'touch-target flex w-full shrink-0 items-center gap-2.5 rounded-xl px-4 text-[0.9375rem] font-medium leading-6 transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.99]',
    mobile ? 'min-h-12 py-2.5' : 'py-2',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base',
    isActive && !mobile
      ? 'bg-surface-active text-fg [&_svg]:text-accent-fg'
      : mobile
        ? 'bg-surface-panel text-fg hover:bg-surface-hover'
        : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
  );
}

/** Compact control — hover only on the pill, not full rail width. */
const backLinkClass = cn(
  'touch-target inline-flex max-w-full items-center gap-2 rounded-xl px-3 py-2 text-[0.9375rem] font-medium transition-colors duration-200 ease-out',
  'text-fg-muted hover:bg-surface-hover hover:text-fg',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base',
  'sm:px-4',
);

const mobileToolbarButtonClass = cn(
  'inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-fg-muted transition-[background-color,color,transform] duration-150 ease-out active:scale-95',
  'hover:bg-surface-hover hover:text-fg',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-panel',
  APP_CHROME_NO_DRAG_CLASS,
);

function resolveSettingsTabLabel(tab: SettingsShellNavGroup['tabs'][number], language: StoredLanguage, personalName: string): string {
  if (tab === 'settingsAssistant') return personalName;
  if (tab === 'settingsSystem' && isCloudModeEnabled()) {
    return language === 'zh' ? '安全与通知' : 'Security & Notifications';
  }
  return tabLabel(language, tab);
}

function visibleSettingsNavTabs(group: SettingsShellNavGroup, settingsMode: ReturnType<typeof useSettingsModeStore.getState>['mode']) {
  return group.tabs.filter((tab) => isSettingsTabVisibleInMode(tab, settingsMode));
}

function SettingsNavGroupBlock({
  group,
  groupIndex,
  language,
  location,
  settingsMode,
  personalName,
  mobile = false,
  onSelectItem,
}: {
  personalName: string;
  group: SettingsShellNavGroup;
  groupIndex: number;
  language: StoredLanguage;
  location: ReturnType<typeof useLocation>;
  settingsMode: ReturnType<typeof useSettingsModeStore.getState>['mode'];
  mobile?: boolean;
  onSelectItem?: () => void;
}) {
  const m = messages(language);
  const tabs = visibleSettingsNavTabs(group, settingsMode);
  if (tabs.length === 0) {
    return null;
  }
  return (
    <div>
      <p
        className={cn(
          'px-4 pb-1.5 pt-2 text-[0.8125rem] font-medium text-fg-muted',
          groupIndex === 0 && 'pt-0',
        )}
      >
        {m.settingsNavGroups[group.id]}
      </p>
      <div className={cn('flex flex-col', mobile ? 'gap-1' : 'gap-0.5')}>
        {tabs.map((tab) => (
          <NavLink
            key={tab}
            to={pathForTab(tab)}
            state={location.state}
            onClick={onSelectItem}
            onMouseEnter={() => preloadRouteForPath(pathForTab(tab))}
            onFocus={() => preloadRouteForPath(pathForTab(tab))}
            className={({ isActive: routerActive }) =>
              settingsNavLinkClass({
                isActive:
                  routerActive || isSettingsTabActiveAtPath(tab, location.pathname),
                mobile,
              })
            }
          >
            <TabIcon tab={tab} className="size-5 shrink-0 opacity-90" />
            <span className="min-w-0 flex-1 truncate">{resolveSettingsTabLabel(tab, language, personalName)}</span>
            {mobile ? <ChevronRight className="size-4 shrink-0 text-fg-subtle" aria-hidden /> : null}
          </NavLink>
        ))}
      </div>
    </div>
  );
}

const mobileStackVariants = {
  enter: (direction: number) => ({
    x: direction > 0 ? '100%' : '-30%',
    opacity: direction > 0 ? 1 : 0.72,
  }),
  center: {
    x: '0%',
    opacity: 1,
  },
  exit: (direction: number) => ({
    x: direction > 0 ? '-30%' : '100%',
    opacity: direction > 0 ? 0.72 : 1,
  }),
};

/** Full-screen settings: desktop split rail; mobile uses a single-column drill-down stack. */
export const SettingsPageLayout = memo(function SettingsPageLayout() {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const { displayName: personalName } = useAssistantProfile();
  const location = useLocation();
  const settingsMode = useSettingsModeStore((s) => s.mode);
  const settingsRailWidthPx = useSettingsRailStore((s) => s.widthPx);
  const setSettingsRailWidthPx = useSettingsRailStore((s) => s.setWidthPx);
  const [widthResizing, setWidthResizing] = useState(false);

  useIosHistoryTraversalTracker();
  const isMobile = useMediaQuery(MOBILE_SETTINGS_MQ);
  const [mobileView, setMobileView] = useState<'list' | 'detail'>(() =>
    location.pathname === '/settings' || location.pathname === '/settings/overview'
      ? 'list'
      : 'detail',
  );
  const [mobileDirection, setMobileDirection] = useState<1 | -1>(1);
  const prevPathnameRef = useRef(location.pathname);
  const selectedFromListRef = useRef(false);
  const instantTraversal = useHistoryTraversalInstantNav(`${mobileView}:${location.pathname}`);
  const mobileTransition = instantTraversal ? INSTANT_TRANSITION : NAV_SPRING;

  useEffect(() => {
    if (prevPathnameRef.current === location.pathname) return;
    prevPathnameRef.current = location.pathname;

    if (selectedFromListRef.current) {
      selectedFromListRef.current = false;
      return;
    }

    const isOverviewPath = location.pathname === '/settings' || location.pathname === '/settings/overview';
    if (isOverviewPath) {
      setMobileDirection(-1);
      setMobileView('list');
    } else {
      setMobileDirection(1);
      setMobileView('detail');
    }
  }, [location.pathname]);

  /** Full-screen portal only: rail touches window edge and needs traffic-light inset on macOS Electron. */
  const settingsPortalFullscreen = useMediaQuery(SETTINGS_SHEET_PORTAL_BODY_MQ);
  const chromeLayout = resolveShellChromeLayout({
    runtime: getShellChromeRuntime(),
    sidebarCollapsed: false,
    mobileNavOpen: false,
  });
  const darwinTitlebarPad =
    settingsPortalFullscreen ? chromeLayout.sidebarLeadingInsetClass : '';

  const onSettingsRailResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const el = e.currentTarget;
      const railEl = el.parentElement;
      el.setPointerCapture(e.pointerId);
      setWidthResizing(true);
      const startX = e.clientX;
      const startW = useSettingsRailStore.getState().widthPx;
      const pid = e.pointerId;
      let rafId = 0;
      let nextWidth = startW;
      let committedWidth = startW;
      const applyWidth = () => {
        rafId = 0;
        committedWidth = nextWidth;
        railEl?.style.setProperty('--settings-rail-px', `${committedWidth}px`);
      };
      const onMove = (ev: PointerEvent) => {
        nextWidth = clampSettingsRailWidthPx(startW + (ev.clientX - startX));
        if (rafId === 0) {
          rafId = window.requestAnimationFrame(applyWidth);
        }
      };
      const onDone = () => {
        if (rafId !== 0) {
          window.cancelAnimationFrame(rafId);
          applyWidth();
        }
        try {
          el.releasePointerCapture(pid);
        } catch {
          /* ignore */
        }
        setWidthResizing(false);
        setSettingsRailWidthPx(committedWidth);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onDone);
        window.removeEventListener('pointercancel', onDone);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onDone);
      window.addEventListener('pointercancel', onDone);
    },
    [setSettingsRailWidthPx],
  );

  const backTo = resolveSettingsBackTarget(location.state);
  const backLabel = m.sidebar.backToApp;

  const backControl = (
    <Link
      to={backTo}
      replace={false}
      className={cn(backLinkClass, APP_CHROME_NO_DRAG_CLASS)}
      title={backLabel}
    >
      <ArrowLeft className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
      <span>{backLabel}</span>
    </Link>
  );

  const railNavGroups = SETTINGS_SHELL_NAV_GROUPS;

  const activeSettingsTab = useMemo(
    () =>
      railNavGroups
        .flatMap((group) => visibleSettingsNavTabs(group, settingsMode))
        .find((tab) => isSettingsTabActiveAtPath(tab, location.pathname)),
    [location, railNavGroups, settingsMode],
  );

  const blockedByCloudMode = isSettingsPathBlockedByCloudMode(location.pathname);
  const settingsPathBlocked = !blockedByCloudMode && !isSettingsPathVisibleInMode(location.pathname, settingsMode);

  const activeTitle = activeSettingsTab
    ? resolveSettingsTabLabel(activeSettingsTab, language, personalName)
    : m.nav.settings;

  const handleSelectMobileItem = useCallback(() => {
    selectedFromListRef.current = true;
    setMobileDirection(1);
    setMobileView('detail');
  }, []);

  const handleMobileBackToList = useCallback(() => {
    selectedFromListRef.current = false;
    setMobileDirection(-1);
    setMobileView('list');
  }, []);

  const renderRailNav = (mobile: boolean) => (
    <div className="flex min-h-0 flex-1 flex-col">
      <nav
        className={cn(
          'min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain',
          mobile
            ? 'px-3 pt-2 pb-[max(1.5rem,env(safe-area-inset-bottom))]'
            : 'px-4 pb-4 pt-2',
        )}
        aria-label={m.nav.settings}
      >
        <div className="flex flex-col gap-4">
          {railNavGroups.map((group, groupIndex) => (
            <SettingsNavGroupBlock
              key={group.id}
              group={group}
              groupIndex={groupIndex}
              language={language}
              location={location}
              settingsMode={settingsMode}
              personalName={personalName}
              mobile={mobile}
              onSelectItem={mobile ? handleSelectMobileItem : undefined}
            />
          ))}
          <div
            onClick={
              mobile
                ? (event) => {
                    if ((event.target as Element).closest('a')) handleSelectMobileItem();
                  }
                : undefined
            }
          >
            <ExtensionSettingsNav
              navLinkClassName={(state) => settingsNavLinkClass({ ...state, mobile })}
              showAdvanced={settingsMode === 'advanced'}
            />
          </div>
        </div>
      </nav>
      <SettingsModeToggle />
    </div>
  );

  const detailContent = blockedByCloudMode ? (
    <Navigate to="/settings/overview" replace />
  ) : settingsPathBlocked ? (
    <div className="p-5">
      <SettingsAdvancedSection
        title={language === 'zh' ? '高级设置' : 'Advanced settings'}
        summary={language === 'zh' ? '此页面用于自定义运行环境或诊断服务。显示高级设置后可继续访问当前页面。' : 'This page contains environment or service diagnostics. Show advanced settings to continue to this destination.'}
      >
        {null}
      </SettingsAdvancedSection>
      <Link to="/settings/overview" className="mt-4 inline-block text-sm text-accent-fg hover:underline">
        {language === 'zh' ? '返回设置总览' : 'Back to settings overview'}
      </Link>
    </div>
  ) : (
    <Suspense fallback={<SettingsRouteFallback />}>
      <div key={location.pathname} className="settings-content-enter min-h-full">
        <SettingsScope tab={activeSettingsTab} />
        <Outlet />
      </div>
    </Suspense>
  );

  const showingList = isMobile && mobileView === 'list';

  return (
    <div
      data-settings-mobile-stack={isMobile ? mobileView : undefined}
      className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row"
    >
      <div
        data-app-top-chrome=""
        className={cn(
          'app-header-gradient flex shrink-0 items-center gap-2 border-b border-edge-subtle px-3 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:hidden',
          chromeLayout.mainHeaderDraggable && APP_CHROME_DRAG_CLASS,
        )}
      >
        {showingList ? (
          <Link to={backTo} className={mobileToolbarButtonClass} title={backLabel} aria-label={backLabel}>
            <ArrowLeft className="size-5" strokeWidth={1.75} aria-hidden />
          </Link>
        ) : (
          <button
            type="button"
            data-settings-mobile-back=""
            className={mobileToolbarButtonClass}
            onClick={handleMobileBackToList}
            aria-label={m.nav.settings}
            title={m.nav.settings}
          >
            <ArrowLeft className="size-5" strokeWidth={1.75} aria-hidden />
          </button>
        )}
        <div className="min-w-0 flex-1">
          {!showingList ? (
            <p className="text-[11px] font-medium uppercase tracking-wider text-fg-subtle">{m.nav.settings}</p>
          ) : null}
          <h1 className="truncate text-base font-semibold tracking-tight text-fg">
            {showingList ? m.nav.settings : activeTitle}
          </h1>
        </div>
        {!showingList ? (
          <Link to={backTo} className={mobileToolbarButtonClass} title={backLabel} aria-label={backLabel}>
            <X className="size-5" strokeWidth={1.75} aria-hidden />
          </Link>
        ) : null}
      </div>

      {isMobile ? (
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <AnimatePresence initial={false} custom={mobileDirection}>
            {showingList ? (
              <motion.div
                key="settings-mobile-list"
                data-settings-mobile-panel="list"
                custom={mobileDirection}
                variants={mobileStackVariants}
                initial="enter"
                animate="center"
                exit="exit"
                transition={mobileTransition}
                className="absolute inset-0 z-10 flex flex-col bg-surface-rail"
              >
                {renderRailNav(true)}
              </motion.div>
            ) : (
              <motion.div
                key="settings-mobile-detail"
                data-settings-mobile-panel="detail"
                custom={mobileDirection}
                variants={mobileStackVariants}
                initial="enter"
                animate="center"
                exit="exit"
                transition={mobileTransition}
                className="absolute inset-0 z-20 overflow-y-auto overflow-x-hidden overscroll-contain bg-surface-panel pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-elevated"
              >
                {detailContent}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      ) : (
        <>
          {/* Left rail stays visually darker than the bright right content surface. */}
          <div
            className={cn(
              'app-chrome-sidebar relative hidden shrink-0 flex-col bg-surface-rail md:flex',
              'md:h-full md:min-h-0 md:shrink-0 md:overflow-hidden',
              'settings-page-rail',
              widthResizing && 'settings-page-rail-resizing',
            )}
            style={
              {
                '--settings-rail-px': `${settingsRailWidthPx}px`,
              } as CSSProperties
            }
          >
            <div
              data-app-top-chrome=""
              className={cn(
                'flex shrink-0 items-center justify-between gap-2 pb-2 pt-4',
                chromeLayout.sidebarChromeDraggable && APP_CHROME_DRAG_CLASS,
                darwinTitlebarPad,
                settingsPortalFullscreen && chromeLayout.sidebarLeadingInsetClass ? 'pr-4' : 'px-4',
              )}
            >
              {backControl}
            </div>

            {renderRailNav(false)}

            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={m.sidebar.resizeHandleAria}
              onPointerDown={onSettingsRailResizePointerDown}
              className={cn(
                'pointer-events-auto absolute right-0 top-0 z-10 hidden h-full w-2 shrink-0 cursor-col-resize md:block',
                "before:content-[''] before:pointer-events-none before:absolute before:left-1/2 before:top-0 before:z-0 before:h-full before:w-px before:-translate-x-1/2",
                'before:bg-transparent before:transition-[background-color] before:duration-150',
                'hover:bg-surface-hover/20 hover:before:bg-edge/65 dark:hover:before:bg-edge/75',
                widthResizing && 'bg-surface-hover/30 before:bg-edge/80! dark:before:bg-edge/85!',
                'transition-[background-color] duration-150',
                'touch-none select-none',
                APP_CHROME_NO_DRAG_CLASS,
              )}
            />
          </div>

          {/* Right: surface-panel — elevated vs left rail */}
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain bg-surface-panel [scrollbar-gutter:stable_both-edges]">
            {detailContent}
          </div>
        </>
      )}
    </div>
  );
});
