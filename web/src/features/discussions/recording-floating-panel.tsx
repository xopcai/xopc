import { GripVertical, Maximize2, Minimize2 } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';

import { APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { useComposerSafeFloatingLayout } from '@/features/chat/composer/use-composer-safe-floating-layout';

const STORAGE_KEY = 'xopc:recording-window-position:v1';
const INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, [role="button"]';
type Point = { x: number; y: number };
function savedPosition(): Point | null {
  try { const value = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null');
    return value && Number.isFinite(value.x) && Number.isFinite(value.y) ? value : null;
  } catch { return null; }
}
export function RecordingFloatingPanel({ compact, onCompactChange, title, subtitle, compactActions, footer, children, language }: {
  compact: boolean; onCompactChange: (compact: boolean) => void; title: ReactNode; subtitle?: ReactNode;
  compactActions?: ReactNode; footer?: ReactNode; children: ReactNode; language: 'en' | 'zh';
}) {
  const zh = language === 'zh'; const root = useRef<HTMLElement>(null); const handleRef = useRef<HTMLButtonElement>(null);
  const [position,setPosition] = useState<Point | null>(savedPosition);
  const [moving,setMoving] = useState(false); const [menu,setMenu] = useState(false);
  const layout = useComposerSafeFloatingLayout(root, true, position);
  const drag = useRef<{
    id: number; start: Point; origin: Point; moved: boolean; fromHandle: boolean; captureTarget: HTMLElement;
  } | null>(null);
  const suppressClick = useRef(false);
  function move(point: Point) {
    const next = layout.clamp(point); setPosition(next);
    try { sessionStorage.setItem(STORAGE_KEY,JSON.stringify(next)); } catch { /* Position is optional UI state. */ }
  }
  return <aside ref={root} aria-label={zh ? '录音浮窗' : 'Recording window'} data-recording-window={compact ? 'compact' : 'expanded'}
    className={`fixed z-[125] flex flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay/95 text-fg shadow-elevated backdrop-blur-md ${APP_CHROME_NO_DRAG_CLASS}`}
    style={{ ...layout.style, width: compact ? 'min(308px, calc(100vw - 24px))' : 'min(356px, calc(100vw - 24px))', cursor: moving ? 'grabbing' : undefined }}>
    <header
      className={`flex shrink-0 touch-none select-none items-center gap-1.5 ${moving ? 'cursor-grabbing' : 'cursor-grab'} ${compact ? 'px-2.5 py-2' : 'border-b border-edge-subtle px-3 py-2'}`}
      onDragStart={event => event.preventDefault()}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        const target = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null;
        const fromHandle = Boolean(handleRef.current && target && handleRef.current.contains(target));
        if (!fromHandle && target?.closest(INTERACTIVE_SELECTOR)) return;
        const rect = root.current?.getBoundingClientRect(); if (!rect) return;
        if (fromHandle) suppressClick.current = false;
        const captureTarget = fromHandle && handleRef.current ? handleRef.current : event.currentTarget;
        drag.current = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, origin: { x: rect.left, y: rect.top }, moved: false, fromHandle, captureTarget };
        captureTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={event => {
        const current = drag.current; if (!current || current.id !== event.pointerId) return;
        const dx = event.clientX - current.start.x; const dy = event.clientY - current.start.y;
        if (!current.moved && Math.hypot(dx, dy) < 4) return;
        current.moved = true; setMenu(false); setMoving(true); move({ x: current.origin.x + dx, y: current.origin.y + dy });
      }}
      onPointerUp={event => {
        const current = drag.current; if (!current || current.id !== event.pointerId) return;
        if (current.fromHandle) suppressClick.current = current.moved;
        drag.current = null; setMoving(false);
        if (current.captureTarget.hasPointerCapture?.(event.pointerId)) current.captureTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => {
        if (drag.current?.fromHandle) suppressClick.current = true;
        drag.current = null; setMoving(false);
      }}
      onLostPointerCapture={() => { drag.current = null; setMoving(false); }}>
      <button ref={handleRef} type="button" aria-label={zh ? '移动录音窗' : 'Move recording window'} title={zh ? '拖动移动，也可使用方向键或点击选择位置' : 'Drag, use arrow keys, or click to choose a position'}
        aria-expanded={menu} className={`flex size-8 shrink-0 touch-none items-center justify-center rounded-lg text-fg-subtle outline-none hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-accent ${moving ? 'cursor-grabbing' : 'cursor-grab active:cursor-grabbing'}`}
        onClick={() => { if (suppressClick.current) { suppressClick.current = false; return; } setMenu(value => !value); }}
        onKeyDown={event => {
          const step = event.shiftKey ? 48 : 16; const rect = root.current?.getBoundingClientRect(); if (!rect) return;
          const delta = { ArrowLeft: [-step,0],ArrowRight: [step,0],ArrowUp: [0,-step],ArrowDown: [0,step] }[event.key];
          if (delta) { event.preventDefault(); move({ x: rect.left+delta[0],y: rect.top+delta[1] }); }
          if (event.key === 'Escape') setMenu(false);
          if (event.key === 'Home') { event.preventDefault(); move({ x: layout.area.right, y: layout.area.bottom }); }
        }}><GripVertical className="size-4" aria-hidden /></button>
      <div className="min-w-0 flex-1"><div className={`${compact ? 'text-base' : 'text-xs'} font-medium tabular-nums`}>{title}</div>{subtitle ? <div className="truncate text-[11px] text-fg-muted">{subtitle}</div> : null}</div>
      {compact && compactActions ? <div className="shrink-0 cursor-default [&_button]:cursor-pointer">{compactActions}</div> : null}
      <button type="button" aria-label={compact ? (zh ? '展开录音窗' : 'Expand recording window') : (zh ? '缩小录音窗' : 'Minimize recording window')} aria-expanded={!compact}
        className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        onClick={() => { onCompactChange(!compact); setMenu(false); }}>{compact ? <Maximize2 className="size-4" aria-hidden /> : <Minimize2 className="size-4" aria-hidden />}</button>
    </header>
    {menu ? <div className="grid shrink-0 grid-cols-2 gap-1 border-b border-edge-subtle p-2" aria-label={zh ? '选择浮窗位置' : 'Choose window position'}>
      {[[false,false],[true,false],[false,true],[true,true]].map(([right,bottom],index) => <button key={index} type="button" className="min-h-10 rounded-lg px-3 text-sm hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
        onClick={() => { move({ x: right ? layout.area.right : layout.area.left, y: bottom ? layout.area.bottom : layout.area.top }); setMenu(false); }}>{(zh ? ['左上角','右上角','左下角','右下角'] : ['Top left','Top right','Bottom left','Bottom right'])[index]}</button>)}
    </div> : null}
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
    {!compact && footer ? <div className="shrink-0">{footer}</div> : null}
  </aside>;
}
