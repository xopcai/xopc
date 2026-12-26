import { memo, useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

import { APP_CHROME_BAR_CLASS, APP_CHROME_DRAG_CLASS, APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { getShellChromeRuntime, resolveShellChromeLayout } from '@/components/shell/chrome-layout';
import { CloudCompanionPill } from '@/components/shell/cloud-companion-pill';
import { MainRailExpandWhenCollapsed } from '@/components/shell/main-rail-expand-when-collapsed';
import { MobileNavMenuButton } from '@/components/shell/mobile-nav-menu-button';
import { ShellQuickActions } from '@/components/shell/shell-quick-actions';
import { cn } from '@/lib/cn';
import { useAppShellStore } from '@/stores/app-shell-store';
import { usePageHeaderStore } from '@/stores/page-header-store';
import { useSidebarStore } from '@/stores/sidebar-store';

/** Primary chrome: rail expand, mobile menu, and page-specific header slots. */
export const PrimaryAppHeader = memo(function PrimaryAppHeader() {
  const { pathname } = useLocation();
  const startExtra = usePageHeaderStore((s) => s.startExtra);
  const main = usePageHeaderStore((s) => s.main);
  const end = usePageHeaderStore((s) => s.end);
  const headerClassName = usePageHeaderStore((s) => s.className);
  const assistantChat = usePageHeaderStore((s) => s.assistantChat);
  const sidebarCollapsed = useSidebarStore((s) => s.collapsed);
  const mobileNavOpen = useAppShellStore((s) => s.mobileNavOpen);
  const showMobileNav = !pathname.startsWith('/settings');
  const personal = pathname === '/assistant';
  const chatOverlay = personal ? assistantChat : /^\/chat(?:\/|$)/.test(pathname) ? 'controls' : undefined;
  const runtime = getShellChromeRuntime();
  const chromeLayout = resolveShellChromeLayout({
    runtime,
    sidebarCollapsed,
    mobileNavOpen,
  });
  const chatHeaderDraggable = chatOverlay === 'controls' && (runtime === 'darwin' || runtime === 'win32');
  const slotNoDragClass = chatHeaderDraggable ? undefined : APP_CHROME_NO_DRAG_CLASS;
  const showCollapsedActions =
    !pathname.startsWith('/settings')
    && sidebarCollapsed
    && (Boolean(chromeLayout.mainHeaderLeadingInsetClass) || chromeLayout.mainHeaderQuickActionsVisible);

  const actionsSlotRef = useRef<HTMLDivElement>(null);
  const prevShowCollapsedActionsRef = useRef(showCollapsedActions);
  const lastActionsWidthRef = useRef(0);

  // Sync collapsed-actions width transition with `#app-sidebar` (280ms) so toggling
  // the left navigation does not whip-saw the header title left/right on macOS/desktop.
  useLayoutEffect(() => {
    const el = actionsSlotRef.current;
    const prevShow = prevShowCollapsedActionsRef.current;
    prevShowCollapsedActionsRef.current = showCollapsedActions;

    if (!el) return;
    if (prevShow === showCollapsedActions) {
      if (showCollapsedActions) {
        const measured = Math.round(el.scrollWidth);
        if (measured > 0) lastActionsWidthRef.current = measured;
      }
      return;
    }

    const clearInline = () => {
      el.style.display = '';
      el.style.transition = '';
      el.style.width = '';
      el.style.opacity = '';
    };

    const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const isDesktop = typeof window !== 'undefined' && window.matchMedia?.('(min-width: 768px)').matches;
    if (reducedMotion || !isDesktop) {
      clearInline();
      return;
    }

    const currentWidth = Math.round(el.getBoundingClientRect().width);
    let timerId = 0;
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target !== el || event.propertyName !== 'width') return;
      window.clearTimeout(timerId);
      el.removeEventListener('transitionend', onTransitionEnd);
      clearInline();
    };

    if (showCollapsedActions) {
      el.style.transition = 'none';
      el.style.width = 'auto';
      const targetWidth = Math.round(el.scrollWidth);
      if (targetWidth <= 0) {
        clearInline();
        return;
      }
      lastActionsWidthRef.current = targetWidth;
      el.style.width = `${currentWidth}px`;
      el.style.opacity = currentWidth > 0 ? '1' : '0';
      void el.offsetWidth;
      el.style.transition = '';
      el.style.width = `${targetWidth}px`;
      el.style.opacity = '1';
    } else {
      const startWidth = currentWidth > 0 ? currentWidth : lastActionsWidthRef.current;
      if (startWidth <= 0) {
        clearInline();
        return;
      }
      el.style.display = 'flex';
      el.style.transition = 'none';
      el.style.width = `${startWidth}px`;
      el.style.opacity = '0';
      void el.offsetWidth;
      el.style.transition = '';
      el.style.width = '0px';
    }

    el.addEventListener('transitionend', onTransitionEnd);
    timerId = window.setTimeout(() => {
      el.removeEventListener('transitionend', onTransitionEnd);
      clearInline();
    }, 320);

    return () => {
      window.clearTimeout(timerId);
      el.removeEventListener('transitionend', onTransitionEnd);
    };
  }, [showCollapsedActions]);

  return (
    <header
      data-app-top-chrome=""
      data-app-header-overlay={chatOverlay}
      data-app-header-draggable={chatHeaderDraggable ? '' : undefined}
      className={cn(
        'grid min-w-0 shrink-0 items-center gap-1',
        chatOverlay && 'app-header-gradient',
        chatOverlay && 'pointer-events-none absolute inset-x-0 top-0 z-30 [&_:is(button,a)]:pointer-events-auto',
        personal ? '@container/assistant-header grid-cols-[minmax(5.5rem,1fr)_minmax(0,2fr)_minmax(5.5rem,1fr)] @max-[26rem]/assistant-chat:grid-cols-[minmax(2.5rem,1fr)_minmax(6rem,2fr)_auto] @max-[26rem]/assistant-chat:gap-1 @max-[26rem]/assistant-chat:px-2.5' : 'grid-cols-[auto_minmax(0,1fr)_auto]',
        APP_CHROME_BAR_CLASS,
        chromeLayout.mainHeaderDraggable && !chatOverlay && APP_CHROME_DRAG_CLASS,
        'px-3 sm:gap-4 sm:px-5 xl:px-6',
        headerClassName,
      )}
    >
      {chatOverlay === 'identity' && chromeLayout.mainHeaderDraggable ? <div className={cn('pointer-events-auto absolute inset-x-0 top-0 h-2', APP_CHROME_DRAG_CLASS)} aria-hidden /> : null}
      <div className={cn('flex min-w-0 shrink-0 items-center gap-1 sm:gap-2.5', personal && 'self-start pt-2', slotNoDragClass)}>
        <div
          ref={actionsSlotRef}
          aria-hidden={!showCollapsedActions ? true : undefined}
          className={cn(
            'app-header-collapsed-actions hidden min-w-0 shrink-0 items-center overflow-hidden',
            showCollapsedActions ? 'md:flex' : 'pointer-events-none',
          )}
        >
          {chromeLayout.mainHeaderLeadingInsetClass ? (
            <ShellQuickActions
              sidebarToggleVariant="main"
              className={cn('hidden md:flex', chromeLayout.mainHeaderLeadingInsetClass)}
            />
          ) : null}
          <MainRailExpandWhenCollapsed />
        </div>
        {showMobileNav ? <MobileNavMenuButton /> : null}
        {startExtra}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col justify-center overflow-hidden">
        <div className={cn(personal ? 'w-full' : 'w-fit max-w-full', slotNoDragClass)}>
          {main}
        </div>
      </div>
      <div className={cn('flex min-w-0 shrink-0 items-center justify-end gap-2', personal && 'self-start pt-2', slotNoDragClass)}>
        <CloudCompanionPill />
        {end}
      </div>
    </header>
  );
});
