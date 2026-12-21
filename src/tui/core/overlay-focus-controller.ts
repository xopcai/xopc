import type { Component, Container, OverlayHandle, OverlayOptions } from '@earendil-works/pi-tui';

export interface OverlayFocusHost {
  setFocus(component: Component | null): void;
  requestRender(): void;
}

export interface OverlayFocusControllerDeps {
  host: OverlayFocusHost;
  editorContainer: Pick<Container, 'clear' | 'addChild'>;
  getEditor: () => Component;
  isAnsweringClarification: () => boolean;
}

export interface OverlayFocusController {
  hasActiveSelector(): boolean;
  isClarificationDeferred(): boolean;
  consumeClarificationDeferred(): boolean;
  setPendingDialogCancel(cancel: (() => void) | undefined): void;
  closeEditorSelector(options?: { deferClarification?: boolean }): void;
  openEditorSelector(component: Component, focus?: Component): () => void;
  openCommandOverlay(component: Component, options?: OverlayOptions): OverlayHandle;
  closeCommandOverlay(): void;
}

/**
 * Coordinates inline `editorContainer` overlays/selectors and focus restoration
 * without silently denying a pending clarification or approval dialog.
 */
export function createOverlayFocusController(
  deps: OverlayFocusControllerDeps,
): OverlayFocusController {
  let activeEditorSelectorClose: (() => void) | null = null;
  let cancelPendingDialog: (() => void) | undefined;
  let clarificationDeferred = false;

  const closeEditorSelector = (options?: { deferClarification?: boolean }) => {
    if (options?.deferClarification && deps.isAnsweringClarification()) {
      clarificationDeferred = true;
    }
    const cancel = cancelPendingDialog;
    cancelPendingDialog = undefined;
    cancel?.();
    const close = activeEditorSelectorClose;
    close?.();
  };

  const openEditorSelector = (component: Component, focus: Component = component) => {
    closeEditorSelector({ deferClarification: true });
    deps.editorContainer.clear();
    deps.editorContainer.addChild(component);
    deps.host.setFocus(focus);
    deps.host.requestRender();
    const close = () => {
      if (activeEditorSelectorClose !== close) return;
      activeEditorSelectorClose = null;
      (component as Component & { dispose?: () => void }).dispose?.();
      deps.editorContainer.clear();
      const editor = deps.getEditor();
      deps.editorContainer.addChild(editor);
      deps.host.setFocus(editor);
      deps.host.requestRender();
    };
    activeEditorSelectorClose = close;
    return close;
  };

  const openCommandOverlay = (component: Component, _options?: OverlayOptions): OverlayHandle => {
    let hidden = false;
    let closeCurrent = openEditorSelector(component, component);
    return {
      hide: () => closeCurrent(),
      setHidden: (nextHidden: boolean) => {
        hidden = nextHidden;
        if (nextHidden) {
          closeCurrent();
        } else {
          closeCurrent = openEditorSelector(component, component);
        }
      },
      isHidden: () => hidden,
      focus: () => deps.host.setFocus(component),
      unfocus: () => deps.host.setFocus(deps.getEditor()),
      isFocused: () => false,
      getBounds: () => undefined,
    };
  };

  return {
    hasActiveSelector: () => activeEditorSelectorClose !== null,
    isClarificationDeferred: () => clarificationDeferred,
    consumeClarificationDeferred: () => {
      const value = clarificationDeferred;
      clarificationDeferred = false;
      return value;
    },
    setPendingDialogCancel: (cancel) => {
      cancelPendingDialog = cancel;
    },
    closeEditorSelector,
    openEditorSelector,
    openCommandOverlay,
    closeCommandOverlay: () => closeEditorSelector(),
  };
}
