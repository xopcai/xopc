import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

export type TabDropPosition = 'before' | 'after';

export interface TabDropTarget {
  id: string;
  position: TabDropPosition;
}

export interface TabRect {
  id: string;
  left: number;
  width: number;
}

const DRAG_THRESHOLD_PX = 5;
const AUTO_SCROLL_EDGE_PX = 36;
const AUTO_SCROLL_STEP_PX = 14;

/**
 * Resolve the insertion target for a horizontal tab drag using sibling midpoints.
 * Returns `null` when dropping at the pointer position would leave the tab order unchanged.
 */
export function computeTabDropTarget(
  tabRects: readonly TabRect[],
  draggedId: string,
  clientX: number,
): TabDropTarget | null {
  const fromIndex = tabRects.findIndex((tab) => tab.id === draggedId);
  if (fromIndex < 0 || tabRects.length < 2) return null;

  const others = tabRects.filter((tab) => tab.id !== draggedId);
  if (others.length === 0) return null;

  let candidate: TabDropTarget = {
    id: others[others.length - 1].id,
    position: 'after',
  };
  for (const tab of others) {
    if (clientX < tab.left + tab.width / 2) {
      candidate = { id: tab.id, position: 'before' };
      break;
    }
  }

  const targetIndex = others.findIndex((tab) => tab.id === candidate.id);
  const insertIndex = candidate.position === 'before' ? targetIndex : targetIndex + 1;
  if (insertIndex === fromIndex) return null;
  return candidate;
}

export function useWorkspaceTabDrag(options: {
  containerRef: RefObject<HTMLElement | null>;
  tabCount: number;
  onReorder: (draggedId: string, targetId: string, position: TabDropPosition) => void;
}) {
  const { containerRef, tabCount, onReorder } = options;
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOffsetX, setDragOffsetX] = useState(0);
  const [dropTarget, setDropTarget] = useState<TabDropTarget | null>(null);

  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const handleTabPointerDown = useCallback(
    (tabId: string, event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || tabCount < 2 || cleanupRef.current) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-tab-close]')) return;

      const container = containerRef.current;
      if (!container) return;

      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startScrollLeft = container.scrollLeft;
      let started = false;
      let currentDrop: TabDropTarget | null = null;
      let prevUserSelect = '';
      let prevCursor = '';

      const measureTabRects = (): TabRect[] => {
        const nodes = container.querySelectorAll<HTMLElement>('[data-workspace-tab-id]');
        const rects: TabRect[] = [];
        for (const node of nodes) {
          const id = node.dataset.workspaceTabId;
          if (!id) continue;
          const rect = node.getBoundingClientRect();
          rects.push({ id, left: rect.left, width: rect.width });
        }
        return rects;
      };

      const suppressNextClick = () => {
        const swallow = (clickEvent: MouseEvent) => {
          clickEvent.preventDefault();
          clickEvent.stopPropagation();
        };
        window.addEventListener('click', swallow, { capture: true, once: true });
        window.setTimeout(() => {
          window.removeEventListener('click', swallow, { capture: true });
        }, 0);
      };

      const finish = (commit: boolean) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('keydown', onKeyDown);
        cleanupRef.current = null;

        if (started) {
          document.body.style.userSelect = prevUserSelect;
          document.body.style.cursor = prevCursor;
          suppressNextClick();
          if (commit && currentDrop) {
            onReorderRef.current(tabId, currentDrop.id, currentDrop.position);
          }
        }
        setDraggedId(null);
        setDragOffsetX(0);
        setDropTarget(null);
      };

      const onMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        const dx = moveEvent.clientX - startX;
        if (!started) {
          if (Math.abs(dx) < DRAG_THRESHOLD_PX) return;
          started = true;
          prevUserSelect = document.body.style.userSelect;
          prevCursor = document.body.style.cursor;
          document.body.style.userSelect = 'none';
          document.body.style.cursor = 'grabbing';
          setDraggedId(tabId);
        }

        // Edge auto-scroll when the horizontal tab strip overflows.
        if (container.scrollWidth > container.clientWidth) {
          const containerRect = container.getBoundingClientRect();
          if (moveEvent.clientX < containerRect.left + AUTO_SCROLL_EDGE_PX) {
            container.scrollLeft = Math.max(0, container.scrollLeft - AUTO_SCROLL_STEP_PX);
          } else if (moveEvent.clientX > containerRect.right - AUTO_SCROLL_EDGE_PX) {
            container.scrollLeft = Math.min(
              container.scrollWidth - container.clientWidth,
              container.scrollLeft + AUTO_SCROLL_STEP_PX,
            );
          }
        }

        setDragOffsetX(dx + (container.scrollLeft - startScrollLeft));
        const nextDrop = computeTabDropTarget(measureTabRects(), tabId, moveEvent.clientX);
        if (nextDrop?.id !== currentDrop?.id || nextDrop?.position !== currentDrop?.position) {
          currentDrop = nextDrop;
          setDropTarget(nextDrop);
        }
      };

      const onUp = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== pointerId) return;
        finish(true);
      };

      const onCancel = (cancelEvent: PointerEvent) => {
        if (cancelEvent.pointerId !== pointerId) return;
        finish(false);
      };

      const onKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== 'Escape') return;
        keyEvent.preventDefault();
        finish(false);
      };

      cleanupRef.current = () => finish(false);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onKeyDown);
    },
    [containerRef, tabCount],
  );

  return {
    draggedId,
    dragOffsetX,
    dropTarget,
    handleTabPointerDown,
  };
}
