import type { LucideIcon } from '@/features/extensions/extension-nav-icon';
import { cn } from '@/lib/cn';

/**
 * Renders a navigation icon for both built-in system sections and user-custom apps.
 * - Built-in sections render a bare neutral monochrome line icon.
 * - Custom / extension apps render inside a soft accent squircle (using `iconUrl`,
 *   a bespoke Lucide icon, or a single-character monogram when using the generic
 *   scaffold default) so they are immediately distinguishable from system modules.
 */
export function NavItemIcon({
  Icon,
  variant,
  isCustomApp = false,
  iconUrl,
  monogram,
}: {
  Icon: LucideIcon;
  variant: 'row' | 'tile';
  isCustomApp?: boolean;
  iconUrl?: string;
  monogram?: string;
}) {
  if (!isCustomApp) {
    if (variant === 'tile') {
      return (
        <span className="flex size-6.5 shrink-0 items-center justify-center" aria-hidden="true">
          <Icon className="size-[19px] opacity-90" strokeWidth={1.75} />
        </span>
      );
    }
    return <Icon className="size-4 shrink-0 opacity-90" strokeWidth={1.75} aria-hidden />;
  }

  const boxClass = variant === 'tile'
    ? 'size-6.5 rounded-[7px] text-[11.5px]'
    : 'size-4.5 rounded-[5px] text-[10px]';

  if (iconUrl) {
    return (
      <img
        src={iconUrl}
        alt=""
        aria-hidden="true"
        draggable={false}
        className={cn(
          boxClass,
          'shrink-0 border border-edge-subtle bg-surface-base object-cover',
        )}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      data-nav-custom-badge=""
      className={cn(
        boxClass,
        'flex shrink-0 items-center justify-center bg-accent-soft font-semibold leading-none text-accent-fg ring-1 ring-inset ring-accent/20',
      )}
    >
      {monogram ? (
        monogram
      ) : (
        <Icon className={variant === 'tile' ? 'size-[15px]' : 'size-3'} strokeWidth={1.9} />
      )}
    </span>
  );
}
