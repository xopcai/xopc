import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useId } from 'react';

import { Button } from '@/components/ui/button';
import { APP_CLOSE_ACTIVE_EVENT } from '@/lib/close-active-shortcut';
import { cn } from '@/lib/cn';
import { SETTINGS_SHELL_CONTENT_Z, SETTINGS_SHELL_OVERLAY_Z } from '@/lib/settings-shell-dialog-layer';

export type ConfirmDialogProps = {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Red/destructive styling for the confirm action (e.g. remove/delete). */
  destructive?: boolean;
  overlayClassName?: string;
  contentClassName?: string;
  descriptionClassName?: string;
  checkboxLabel?: string;
  checkboxChecked?: boolean;
  onCheckboxCheckedChange?: (checked: boolean) => void;
  onConfirm: () => void;
  onCancel: () => void;
};

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  destructive,
  overlayClassName,
  contentClassName,
  descriptionClassName,
  checkboxLabel,
  checkboxChecked = false,
  onCheckboxCheckedChange,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const checkboxId = useId();

  useEffect(() => {
    if (!open) return;
    const onCloseActive = (event: Event) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      onCancel();
    };
    window.addEventListener(APP_CLOSE_ACTIVE_EVENT, onCloseActive);
    return () => window.removeEventListener(APP_CLOSE_ACTIVE_EVENT, onCloseActive);
  }, [onCancel, open]);

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          className={cn(
            'xopc-dialog-overlay fixed inset-0 bg-scrim',
            SETTINGS_SHELL_OVERLAY_Z,
            overlayClassName,
          )}
        />
        <Dialog.Content
          className={cn(
            'xopc-dialog-content fixed left-1/2 top-1/2 w-[min(100%-2rem,28rem)] -translate-x-1/2 -translate-y-1/2',
            SETTINGS_SHELL_CONTENT_Z,
            'rounded-2xl border border-edge bg-surface-overlay p-5 sm:p-6 shadow-popover outline-none dark:border-edge',
            contentClassName,
          )}
        >
          <Dialog.Title className="shrink-0 text-base font-semibold text-fg">{title}</Dialog.Title>
          <Dialog.Description className={cn(
            'mt-2 max-h-[min(50vh,16rem)] overflow-y-auto text-sm text-fg-muted overscroll-contain whitespace-pre-wrap break-words',
            descriptionClassName,
          )}>
            {description}
          </Dialog.Description>
          {checkboxLabel ? (
            <label htmlFor={checkboxId} className="touch-target mt-5 flex w-fit cursor-pointer items-center gap-2.5 text-sm text-fg">
              <input
                id={checkboxId}
                type="checkbox"
                checked={checkboxChecked}
                onChange={(event) => onCheckboxCheckedChange?.(event.target.checked)}
                className="size-4 rounded border-edge accent-accent"
              />
              <span>{checkboxLabel}</span>
            </label>
          ) : null}
          <div className="mt-6 flex shrink-0 flex-wrap justify-end gap-2">
            {cancelLabel ? (
              <Button type="button" variant="secondary" onClick={onCancel}>
                {cancelLabel}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              className={cn(
                destructive &&
                  'border-danger-solid/40 bg-danger-solid text-white hover:bg-danger-solid/90 dark:border-danger-solid/40',
              )}
              onClick={onConfirm}
            >
              {confirmLabel}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
