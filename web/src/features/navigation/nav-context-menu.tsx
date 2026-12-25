import type { LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { cn } from '@/lib/cn';

export type NavContextMenuItem =
  | {
      type?: 'item';
      id: string;
      label: string;
      icon?: LucideIcon;
      disabled?: boolean;
      onSelect: () => void;
    }
  | {
      type: 'separator';
      id: string;
    };

export type NavContextMenuState = {
  x: number;
  y: number;
  items: NavContextMenuItem[];
};

const VIEWPORT_PAD = 8;

/**
 * Lightweight floating context menu for sidebar navigation items.
 * Clamps safely within the viewport and closes on Escape / outside click / scroll.
 */
export function NavContextMenu({
  menu,
  onClose,
}: {
  menu: NavContextMenuState | null;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!menu) {
      setPos(null);
      return;
    }
    const el = menuRef.current;
    const width = el?.offsetWidth ?? 188;
    const height = el?.offsetHeight ?? 140;
    const maxLeft = Math.max(VIEWPORT_PAD, window.innerWidth - width - VIEWPORT_PAD);
    const maxTop = Math.max(VIEWPORT_PAD, window.innerHeight - height - VIEWPORT_PAD);
    setPos({
      left: Math.min(Math.max(VIEWPORT_PAD, menu.x), maxLeft),
      top: Math.min(Math.max(VIEWPORT_PAD, menu.y), maxTop),
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    const onScrollOrResize = () => onClose();
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [menu, onClose]);

  if (!menu || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      data-nav-context-menu=""
      className="fixed z-[85] min-w-[11.5rem] rounded-lg border border-edge bg-surface-overlay p-1 shadow-popover"
      style={{
        left: `${pos?.left ?? menu.x}px`,
        top: `${pos?.top ?? menu.y}px`,
      }}
    >
      {menu.items.map((item) => {
        if (item.type === 'separator') {
          return <div key={item.id} role="separator" className="my-1 h-px bg-edge-subtle" />;
        }
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            className={cn(
              'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[0.875rem] font-medium leading-5 transition-colors duration-150',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
              item.disabled
                ? 'cursor-not-allowed text-fg-disabled'
                : 'text-fg hover:bg-surface-hover',
            )}
            onClick={() => {
              if (item.disabled) return;
              item.onSelect();
              onClose();
            }}
          >
            {Icon ? <Icon className="size-4 shrink-0 opacity-80" strokeWidth={1.75} aria-hidden /> : null}
            <span className="truncate">{item.label}</span>
          </button>
        );
      })}
    </div>,
    document.body,
  );
}
