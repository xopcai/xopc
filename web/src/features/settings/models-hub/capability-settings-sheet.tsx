import * as Dialog from '@radix-ui/react-dialog';
import { Activity, lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ModelSetupUse } from '@xopcai/gateway-contract';

import { X } from 'lucide-react';
import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { Button } from '@/components/ui/button';
import { SettingsPanelSkeleton } from '@/features/settings/settings-loading-skeleton';
import { SettingsShellLayerProvider } from '@/lib/settings-shell-layer-context';
import { useLocaleStore } from '@/stores/locale-store';
import { capabilityLabels, parseCapabilityUse } from './capability-navigation';
import { capabilityDescriptions } from './capability-presentation';
import { CapabilityUseIcon } from './model-use-layout';

const Editor = lazy(() => import('./capabilities-settings-panel').then((module) => ({ default: module.CapabilitiesSettingsPanel })));
const modalDialogSelector = '[role="dialog"]:not([aria-modal="false"])';

export function CapabilitySettingsSheet() {
  const id = useId();
  const returnFocus = useRef<HTMLElement | null>(null);
  const isOpen = useRef(false);
  const body = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [use, setUse] = useState<ModelSetupUse>();
  const [purpose, setPurpose] = useState<'automation'>();
  const [view, setView] = useState<'settings' | 'services'>('settings');
  const [pending, setPending] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const locked = pending || authorizing;
  isOpen.current = open;
  const zh = useLocaleStore((state) => state.language) === 'zh';

  useEffect(() => {
    const handleOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ use?: string; view?: string; purpose?: string }>).detail;
      const parsed = parseCapabilityUse(detail?.use ?? null);
      if (parsed && !locked) {
        if (!isOpen.current) {
          returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          const nearestDialog = returnFocus.current?.closest<HTMLElement>(modalDialogSelector);
          if (!nearestDialog?.closest('[data-capability-settings-sheet]')) {
            setPortalHost(nearestDialog?.parentElement?.closest<HTMLElement>(modalDialogSelector) ?? nearestDialog ?? null);
          }
        }
        setUse(parsed);
        setPurpose(detail?.purpose === 'automation' ? detail.purpose : undefined);
        setOpen(true);
        setView(detail?.view === 'services' ? 'services' : 'settings');
      }
    };
    const handleClose = () => {
      if (locked) return;
      returnFocus.current = null;
      setOpen(false);
    };
    window.addEventListener('open-capability-settings', handleOpen);
    window.addEventListener('close-capability-settings', handleClose);
    return () => {
      window.removeEventListener('open-capability-settings', handleOpen);
      window.removeEventListener('close-capability-settings', handleClose);
    };
  }, [locked]);

  useLayoutEffect(() => {
    const element = body.current;
    if (!element) return;
    const key = `${use}:${view}`;
    element.scrollTop = scrollPositions.current.get(key) ?? 0;
    return () => { scrollPositions.current.set(key, element.scrollTop); };
  }, [view, use]);

  const changeView = (next: 'settings' | 'services') => {
    if (!locked) setView(next);
  };

  return (
    <Dialog.Root open={open} onOpenChange={(value) => { if (!locked) setOpen(value); }}>
      <Dialog.Portal forceMount container={portalHost ?? undefined}>
        <div className="contents">
          <Activity mode={open ? 'visible' : 'hidden'}>
            <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[150] bg-scrim" />
            <Dialog.Content
              data-capability-settings-sheet
              aria-describedby={undefined}
              forceMount
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                requestAnimationFrame(() => returnFocus.current?.focus());
              }}
              className="xopc-drawer-right fixed inset-y-0 right-0 z-[151] flex h-full w-full max-w-[30rem] flex-col overflow-hidden border-l border-edge bg-surface-overlay shadow-popover outline-none"
              onEscapeKeyDown={(event) => { if (locked) event.preventDefault(); }}
              onInteractOutside={(event) => { if (locked) event.preventDefault(); }}
            >
              <SettingsShellLayerProvider layer="modal">
              <header className="flex shrink-0 items-start justify-between gap-3 border-b border-edge px-5 py-4">
                <div className="flex min-w-0 items-center gap-3">
                  {use ? <CapabilityUseIcon id={use} /> : null}
                  <div className="min-w-0">
                    <Dialog.Title className="text-base font-semibold text-fg">
                      {purpose === 'automation'
                        ? (zh ? '自动化模型' : 'Automation models')
                        : use ? capabilityLabels[use][zh ? 0 : 1] : ''}
                    </Dialog.Title>
                    {use ? (
                      <p className="mt-0.5 truncate text-xs text-fg-muted">
                        {capabilityDescriptions[use][zh ? 0 : 1]}
                      </p>
                    ) : null}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  className="size-9 shrink-0 p-0"
                  aria-label={zh ? '关闭设置' : 'Close settings'}
                  disabled={locked}
                  onClick={() => setOpen(false)}
                >
                  <X className="size-4" aria-hidden />
                </Button>
              </header>

              <div className="shrink-0 border-b border-edge-subtle px-5 py-2.5">
                <SlidingTabList
                  role="tablist"
                  aria-label={zh ? '能力配置' : 'Capability configuration'}
                  className="inline-flex gap-1 rounded-xl border border-edge-subtle bg-surface-grouped p-1"
                  indicatorClassName="rounded-lg bg-surface-panel shadow-surface ring-1 ring-edge-subtle/80 dark:bg-surface-inset dark:ring-edge"
                >
                  {(['settings', 'services'] as const).map((tab) => (
                    <Button
                      key={tab}
                      id={`${id}-${tab}`}
                      role="tab"
                      aria-selected={view === tab}
                      aria-controls={`${id}-panel`}
                      tabIndex={view === tab ? 0 : -1}
                      variant="ghost"
                      className={view === tab ? 'relative z-10 h-8 px-3 text-xs text-fg hover:bg-transparent' : 'relative z-10 h-8 px-3 text-xs'}
                      disabled={locked}
                      onClick={() => changeView(tab)}
                      onKeyDown={(event) => {
                        if (locked || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                        event.preventDefault();
                        const next = event.key === 'Home' ? 'settings' : event.key === 'End' ? 'services' : tab === 'settings' ? 'services' : 'settings';
                        changeView(next);
                        document.getElementById(`${id}-${next}`)?.focus();
                      }}
                    >
                      {tab === 'settings' ? (zh ? '模型与参数' : 'Model and parameters') : (zh ? '关联服务' : 'Manage services')}
                    </Button>
                  ))}
                </SlidingTabList>
              </div>

              <div
                ref={body}
                id={`${id}-panel`}
                role="tabpanel"
                aria-labelledby={`${id}-${view}`}
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5"
              >
                {use ? (
                  <Suspense fallback={<SettingsPanelSkeleton />}>
                    <Editor
                      key={use}
                      inlineUse={use}
                      inlineView={view}
                      onViewChange={setView}
                      onPendingChange={setPending}
                      onAuthorizingChange={setAuthorizing}
                    />
                  </Suspense>
                ) : null}
              </div>

              <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-edge px-5 py-3">
                <p className="text-xs leading-relaxed text-fg-muted">
                  {pending
                    ? (zh ? '正在保存…' : 'Saving…')
                    : authorizing
                      ? (zh ? '等待授权…' : 'Waiting for authorization…')
                      : view === 'settings'
                        ? (zh ? '自动保存' : 'Saves automatically')
                        : null}
                </p>
                <Button variant="secondary" disabled={locked} onClick={() => setOpen(false)}>
                  {purpose === 'automation' ? (zh ? '返回自动化' : 'Back to automation') : (zh ? '完成' : 'Done')}
                </Button>
              </footer>
              </SettingsShellLayerProvider>
            </Dialog.Content>
          </Activity>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
