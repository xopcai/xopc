'use client';

import { useEffect, useId, useMemo, useRef } from 'react';

import { LOOPI_AVATAR_VIEWBOX, renderLoopiArtwork, type StarterAvatarRole } from '../../../../src/agent/starter-avatar';

import { animateLoopi, type LoopiMood } from './loopi-motion';
import './loopi.css';

export type { LoopiMood } from './loopi-motion';

/** Loopi is a companion, not a replacement for a person's profile image. */
export function Loopi({ role, still = false, mood = 'idle', variant = 'hero', interactive = false, ambient, cycle = false, language = 'en', className = '' }: {
  role?: StarterAvatarRole; still?: boolean; mood?: LoopiMood; variant?: 'hero' | 'avatar'; interactive?: boolean; ambient?: boolean;
  cycle?: boolean; language?: 'en' | 'zh'; className?: string;
}) {
  const id = useId().replace(/:/g, '');
  const host = useRef<HTMLSpanElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const artwork = useMemo(() => ({ __html: renderLoopiArtwork(id, role) }), [id, role]);
  const ambientMotion = ambient ?? interactive;
  useEffect(() => {
    if (still || !svg.current || !host.current) return;
    const controller = animateLoopi(svg.current, host.current, {
      role, mood, avatar: variant === 'avatar', ambient: ambientMotion, cycle: interactive && cycle,
    });
    return () => controller.dispose();
  }, [role, still, mood, variant, interactive, ambientMotion, cycle]);
  const drawing = (
    <svg ref={svg} viewBox={variant === 'avatar' ? LOOPI_AVATAR_VIEWBOX : '0 0 400 400'} aria-hidden="true" focusable="false" data-loopi="ceramic-v4" data-face-rotation="0" data-role={role}>
      {variant === 'hero' && <ellipse cx="200" cy="349" rx="67" ry="4" fill="currentColor" opacity=".05" />}
      <g dangerouslySetInnerHTML={artwork} />
    </svg>
  );
  return <span ref={host} className={`loopi loopi--${variant} ${className}`}>
    {interactive ? <button className="loopi-touch" type="button" aria-label={language === 'zh' ? '和 Loopi 打个招呼' : 'Say hello to Loopi'}>{drawing}</button> : drawing}
  </span>;
}
