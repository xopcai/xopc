import * as Dialog from '@radix-ui/react-dialog';
import { ArrowLeft, Bug, Menu, X } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';

import { APP_CHROME_DRAG_CLASS, APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { getShellChromeRuntime, resolveShellChromeLayout } from '@/components/shell/chrome-layout';
import { usePersonalProfile } from '@/features/personal-agent/use-personal-profile';
import { SettingsScope } from '@/components/shell/settings-scope';
import { SettingsModeToggle } from '@/components/shell/settings-mode-toggle';
import { SettingsAdvancedSection } from '@/features/settings/settings-advanced-section';
import { TabIcon } from '@/components/shell/tab-icons';
import { BetaBadge } from '@/components/ui/beta-badge';
import { messages, tabLabel } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { ExtensionSettingsNav } from '@/features/extensions/extension-settings-nav';
import {
  ELECTRON_ONLY_SETTINGS_TABS,
  isSettingsTabActiveAtPath,
  pathForTab,
  SETTINGS_SHELL_NAV_GROUPS,
} from '@/navigation';
import type { SettingsShellNavGroup } from '@/navigation';
import { isSettingsPathVisibleInMode, isSettingsTabVisibleInMode } from '@/navigation/settings-nav-visibility';
import { isComputerUseAvailable, isElectron } from '@/lib/electron-env';
import { preloadRouteForPath } from '@/lib/route-preload';
import { SETTINGS_SHEET_PORTAL_BODY_MQ } from '@/lib/settings-shell-dialog-layer';
import { useMediaQuery } from '@/lib/use-media-query';
import type { StoredLanguage } from '@/lib/storage';
import { resolveSettingsBackTarget } from '@/features/settings/settings-nav-state';
import { useLocaleStore } from '@/stores/locale-store';
import { useSettingsModeStore } from '@/stores/settings-mode-store';
import { clampSettingsRailWidthPx, useSettingsRailStore } from '@/stores/settings-rail-store';

/** Keep the settings rail rhythm aligned with the main app sidebar. */
function settingsNavLinkClass({ isActive }: { isActive: boolean }) {
  return cn(
    'touch-target flex w-full shrink-0 items-center gap-2.5 rounded-xl px-4 py-2 text-[0.9375rem] font-medium leading-6 transition-colors duration-200 ease-out',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base',
    isActive
      ? 'bg-surface-active text-fg [&_svg]:text-accent-fg'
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
  'inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-fg-muted transition-colors duration-200 ease-out',
  'hover:bg-surface-hover hover:text-fg',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-panel',
  APP_CHROME_NO_DRAG_CLASS,
);

function visibleSettingsNavTabs(group: SettingsShellNavGroup, settingsMode: ReturnType<typeof useSettingsModeStore.getState>['mode']) {
  return group.tabs.filter((tab) => {
    if (tab === 'settingsComputerUse' && !isComputerUseAvailable()) return false;
    if (!isSettingsTabVisibleInMode(tab, settingsMode)) {
      return false;
    }
    return !ELECTRON_ONLY_SETTINGS_TABS.has(tab) || isElectron();
  });
}

function SettingsNavGroupBlock({
  group,
  groupIndex,
  language,
  location,
  settingsMode,
  personalName,
}: {
  personalName: string;
  group: SettingsShellNavGroup;
  groupIndex: number;
  language: StoredLanguage;
  location: ReturnType<typeof useLocation>;
  settingsMode: ReturnType<typeof useSettingsModeStore.getState>['mode'];
}) {
  const m = messages(language);
  const tabs = visibleSettingsNavTabs(group, settingsMode);
  if (tabs.length === 0 && !(group.id === 'diagnostics' && settingsMode === 'advanced')) {
    return null;
  }
  return (
    <div>
      <p
        className={cn(
          'px-4 pb-1 pt-2 text-[0.8125rem] font-medium text-fg-muted',
          groupIndex === 0 && 'pt-0',
        )}
      >
        {m.settingsNavGroups[group.id]}
      </p>
      <div className="flex flex-col gap-0.5">
        {tabs.map((tab) => (
          <NavLink
            key={tab}
            to={pathForTab(tab)}
            state={location.state}
            onMouseEnter={() => preloadRouteForPath(pathForTab(tab))}
            onFocus={() => preloadRouteForPath(pathForTab(tab))}
            className={({ isActive: routerActive }) =>
              settingsNavLinkClass({
                isActive:
                  routerActive || isSettingsTabActiveAtPath(tab, location.pathname),
              })
            }
          >
            <TabIcon tab={tab} className="size-5 shrink-0 opacity-90" />
            <span className="min-w-0 flex-1 truncate">{tab === 'settingsPersonal' ? personalName : tabLabel(language, tab)}</span>
            {tab === 'settingsPhoneUse' ? <BetaBadge /> : null}
          </NavLink>
        ))}
        {group.id === 'diagnostics' && settingsMode === 'advanced' ? (
          <NavLink to="/settings/extensions/debug" state={location.state} className={settingsNavLinkClass}>
            <Bug className="size-5 shrink-0 opacity-90" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{m.extensionDebug.nav}</span>
          </NavLink>
        ) : null}
      </div>
    </div>
  );
}

/** Full-screen settings: desktop rail; mobile uses a toolbar + slide-over nav. */
export const SettingsPageLayout = memo(function SettingsPageLayout() {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const { displayName: personalName } = usePersonalProfile();
  const location = useLocation();
  const settingsMode = useSettingsModeStore((s) => s.mode);
  const settingsRailWidthPx = useSettingsRailStore((s) => s.widthPx);
  const setSettingsRailWidthPx = useSettingsRailStore((s) => s.setWidthPx);
  const [widthResizing, setWidthResizing] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  /** Full-screen portal only: rail touches window edge and needs traffic-light inset on macOS Electron. */
  const settingsPortalFullscreen = useMediaQuery(SETTINGS_SHEET_PORTAL_BODY_MQ);
  const chromeLayout = resolveShellChromeLayout({
    runtime: getShellChromeRuntime(),
    sidebarCollapsed: false,
    mobileNavOpen,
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

  const settingsPathBlocked = !isSettingsPathVisibleInMode(location.pathname, settingsMode);

  const activeTitle = activeSettingsTab === 'settingsPersonal' ? personalName : activeSettingsTab ? tabLabel(language, activeSettingsTab) : m.nav.settings;

  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname, location.search]);

  const railNav = (
    <div className="flex min-h-0 flex-1 flex-col">
      <nav
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-4 pt-2"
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
            />
          ))}
          <ExtensionSettingsNav
            navLinkClassName={settingsNavLinkClass}
            showAdvanced={settingsMode === 'advanced'}
          />
        </div>
      </nav>
      <SettingsModeToggle />
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
      <div
        data-app-top-chrome=""
        className={cn(
          'app-header-gradient flex shrink-0 items-center gap-2 px-3 py-2 md:hidden',
          chromeLayout.mainHeaderDraggable && APP_CHROME_DRAG_CLASS,
        )}
      >
        <Link to={backTo} className={mobileToolbarButtonClass} title={backLabel} aria-label={backLabel}>
          <ArrowLeft className="size-5" strokeWidth={1.75} aria-hidden />
        </Link>
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-medium uppercase tracking-wider text-fg-subtle">{m.nav.settings}</p>
          <h1 className="truncate text-base font-semibold tracking-tight text-fg">{activeTitle}</h1>
        </div>
        <button
          type="button"
          className={mobileToolbarButtonClass}
          onClick={() => setMobileNavOpen(true)}
          aria-label={m.nav.settings}
          aria-expanded={mobileNavOpen}
        >
          <Menu className="size-5" strokeWidth={1.75} aria-hidden />
        </button>
      </div>

      <Dialog.Root open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-mobile-nav-overlay fixed inset-0 z-[75] bg-scrim/45 md:hidden" />
          <Dialog.Content className="xopc-mobile-nav-content app-chrome-sidebar fixed inset-y-0 left-0 z-[76] flex w-[min(20rem,calc(100vw-3rem))] flex-col bg-surface-rail shadow-float outline-none md:hidden">
            <Dialog.Title className="sr-only">{m.nav.settings}</Dialog.Title>
            <Dialog.Description className="sr-only">{activeTitle}</Dialog.Description>
            <div className="flex shrink-0 items-center justify-between gap-2 px-4 pb-2 pt-4">
              {backControl}
              <Dialog.Close asChild>
                <button type="button" className={mobileToolbarButtonClass} aria-label={m.nav.settings}>
                  <X className="size-5" strokeWidth={1.75} aria-hidden />
                </button>
              </Dialog.Close>
            </div>
            {railNav}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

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

        {railNav}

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
        {settingsPathBlocked ? (
          <div className="p-5">
            <SettingsAdvancedSection
              title={language === 'zh' ? '高级设置' : 'Advanced settings'}
              summary={language === 'zh' ? '此页面用于自定义运行环境或诊断服务。显示高级设置后可继续访问当前页面。' : 'This page contains environment or service diagnostics. Show advanced settings to continue to this destination.'}
            >
              {null}
            </SettingsAdvancedSection>
            <Link to="/settings/overview" className="mt-4 inline-block text-sm text-accent-fg hover:underline">{language === 'zh' ? '返回设置总览' : 'Back to settings overview'}</Link>
          </div>
        ) : null}
        <div key={location.pathname} hidden={settingsPathBlocked} className="settings-content-enter min-h-full">
          <SettingsScope tab={activeSettingsTab} />
          <Outlet />
        </div>
      </div>
    </div>
  );
});
