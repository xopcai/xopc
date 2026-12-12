import { isExternalAgentKind, type ExternalAgentKind } from '@/features/settings/types/agent-gateway';
import { cn } from '@/lib/cn';

import agy from './artwork/agy.svg';
import claude from './artwork/claude.svg';
import codex from './artwork/codex.svg';
import './external-runtime-avatar.css';
import type { LoopiMood } from './loopi-motion';

const marks = { agy, claude, codex };

export const XOPC_RUNTIME_AVATAR_PREFIX = 'xopc:runtime:';

export function externalRuntimeDefaultAvatar(kind: ExternalAgentKind): string {
  return `${XOPC_RUNTIME_AVATAR_PREFIX}${kind}`;
}

export function parseExternalRuntimeAvatar(reference?: string | null): ExternalAgentKind | undefined {
  const trimmed = reference?.trim() ?? '';
  if (!trimmed.startsWith(XOPC_RUNTIME_AVATAR_PREFIX)) return undefined;
  const candidate = trimmed.slice(XOPC_RUNTIME_AVATAR_PREFIX.length);
  return isExternalAgentKind(candidate) ? candidate : undefined;
}

/** A missing mood selects the vector still used by lists and compact badges. */
export function ExternalRuntimeAvatar({ kind, size = 44, className, mood }: {
  kind: ExternalAgentKind;
  size?: number;
  className?: string;
  mood?: LoopiMood;
}) {
  return (
    <span
      className={cn('inline-flex shrink-0 overflow-hidden rounded-full', className)}
      style={{ width: size, height: size }}
      data-runtime-avatar={kind}
      data-mood={mood}
      aria-hidden
    >
      {mood
        ? <span className="runtime-avatar-frames size-full" />
        : <img src={marks[kind]} alt="" width={size} height={size} draggable={false} />}
    </span>
  );
}
