import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import type { SessionMetadata } from '@/features/sessions/session.types';

const BATCH = 12;
const INITIAL_ROWS = BATCH * 4;

type Props = {
  sessions: SessionMetadata[];
  projectNames?: ReadonlyMap<string, string>;
  activeIndex?: number;
  children: (session: SessionMetadata, index: number) => ReactNode;
};

type VisibilityHandler = (visible: boolean) => void;
const scrollports = new WeakMap<Element, {
  observer: IntersectionObserver;
  handlers: Map<Element, VisibilityHandler>;
}>();

// Share one observer across sections. Only the batches crossing the buffer
// boundary update React state, regardless of the number of loaded pages.
function observeBatch(root: Element, batch: HTMLElement, onChange: VisibilityHandler) {
  let port = scrollports.get(root);
  if (!port) {
    const handlers = new Map<Element, VisibilityHandler>();
    const observer = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting && (target.contains(document.activeElement)
          || target.querySelector('[aria-expanded="true"], [data-actions-visible], [data-sidebar-dragging]'))) continue;
        handlers.get(target)?.(isIntersecting);
      }
    }, { root, rootMargin: '640px 0px' });
    port = { observer, handlers };
    scrollports.set(root, port);
  }
  const { observer, handlers } = port;
  handlers.set(batch, onChange);
  observer.observe(batch);
  return () => {
    observer.unobserve(batch);
    handlers.delete(batch);
    if (!handlers.size) {
      observer.disconnect();
      scrollports.delete(root);
    }
  };
}

function SessionBatch({ sessions, projectNames, activeIndex, children, start }: Props & { start: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const windowed = sessions.length > INITIAL_ROWS && typeof IntersectionObserver !== 'undefined';
  const [visible, setVisible] = useState(start < INITIAL_ROWS);

  useLayoutEffect(() => {
    const batch = ref.current;
    const root = batch?.closest('.app-sidebar-nav-scroll, [data-sidebar-scrollport]');
    if (windowed && batch && root) return observeBatch(root, batch, setVisible);
  }, [windowed]);

  const rows = sessions.slice(start, start + BATCH);
  const hasActive = activeIndex !== undefined && activeIndex >= start && activeIndex < start + BATCH;
  const render = !windowed || visible || hasActive;
  // One line is 30px minimum. A project label brings it to 20 + 14 + 8px.
  // The parent supplies the 2px gap between adjacent batches.
  const labels = !render && projectNames
    ? rows.filter(row => row.projectId && projectNames.get(row.projectId)).length : 0;
  return (
    <div ref={ref} data-sidebar-window={start} className="flex flex-col gap-0.5 [contain:layout_style]"
      style={render ? undefined : { height: `${rows.length * 2 + labels * 0.75 - 0.125}rem` }}>
      {render ? rows.map((row, offset) => children(row, start + offset)) : null}
    </div>
  );
}

export function SidebarSessionRows(props: Props) {
  return Array.from({ length: Math.ceil(props.sessions.length / BATCH) }, (_, index) => (
    <SessionBatch key={index} start={index * BATCH} {...props} />
  ));
}
