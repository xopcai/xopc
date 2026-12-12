import { useMemo, useState, useEffect } from 'react';

import { starterAvatarRole, type StarterAvatarRole } from '../../../../../src/agent/starter-avatar';
import { ExternalRuntimeAvatar, parseExternalRuntimeAvatar } from '@/components/brand/external-runtime-avatar';
import { ExternalRuntimeCornerBadge } from '@/components/brand/external-runtime-badge';
import { Loopi, type LoopiMood } from '@/components/brand/loopi';
import type { ExternalAgentKind } from '@/features/settings/types/agent-gateway';
import { cn } from '@/lib/cn';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

import {
  AGENT_AVATAR_UPDATED_EVENT,
  getAgentAvatarCacheRevision,
} from './agent-avatar-cache';
import {
  XOPC_CUSTOM_AVATAR,
  parseXopcDicebearValue,
  type DicebearStyleId,
} from './agent-avatar-dicebear-value';

function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function fallbackAvatarDataUri(agentId: string, size = 128): string {
  const hue = hashString(agentId) % 360;
  const label = (agentId.trim().charAt(0) || 'A').toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="100%" height="100%" rx="${size / 2}" fill="hsl(${hue} 58% 42%)"/><text x="50%" y="54%" text-anchor="middle" dominant-baseline="middle" font-family="Inter, system-ui, sans-serif" font-size="${Math.round(size * 0.42)}" font-weight="700" fill="white">${label}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

type ResolvedAvatar =
  | { kind: 'sync'; src: string }
  | { kind: 'loopi'; mood: LoopiMood; role?: StarterAvatarRole }
  | { kind: 'runtime'; runtimeKind: ExternalAgentKind }
  | { kind: 'authenticated'; url: string; fallbackSrc: string }
  | { kind: 'dicebear'; styleId: DicebearStyleId; seed: string; fallbackSrc: string };

function resolveAvatar(
  agentId: string,
  avatar: string | undefined,
  size: number,
  cacheRevision: number,
  execution?: ExternalAgentKind,
): ResolvedAvatar {
  const trimmed = avatar?.trim() ?? '';
  const fallbackSrc = fallbackAvatarDataUri(agentId, size);
  const runtimeKind = trimmed ? parseExternalRuntimeAvatar(trimmed) : execution;
  if (runtimeKind) {
    return { kind: 'runtime', runtimeKind };
  }
  if (trimmed.startsWith('xopc:loopi:')) {
    const mood = trimmed.slice('xopc:loopi:'.length);
    if (mood === 'idle' || mood === 'listen' || mood === 'curious' || mood === 'care') return { kind: 'loopi', mood };
  }
  if (!trimmed) {
    const role = starterAvatarRole(agentId);
    if (role) return { kind: 'loopi', mood: 'idle', role };
    return { kind: 'dicebear', styleId: 'adventurer', seed: agentId, fallbackSrc };
  }
  if (trimmed === XOPC_CUSTOM_AVATAR) {
    const u = apiUrl(`/api/agents/${encodeURIComponent(agentId)}/avatar`);
    const params = new URLSearchParams();
    if (cacheRevision > 0) {
      params.set('v', String(cacheRevision));
    }
    const qs = params.toString();
    return { kind: 'authenticated', url: qs ? `${u}?${qs}` : u, fallbackSrc };
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return { kind: 'sync', src: trimmed };
  }
  const parsed = parseXopcDicebearValue(trimmed);
  if (parsed) {
    return { kind: 'dicebear', styleId: parsed.styleId, seed: parsed.seed, fallbackSrc };
  }
  return { kind: 'dicebear', styleId: 'adventurer', seed: agentId, fallbackSrc };
}

export function AgentAvatarDisplay(props: {
  agentId: string;
  avatar?: string;
  size?: number;
  className?: string;
  token?: string | null;
  /** Only the focused conversation supplies a live mood. */
  mood?: LoopiMood;
  /** Optional external runtime badge overlaid on non-runtime (custom) avatars. */
  runtimeBadge?: ExternalAgentKind;
}) {
  const storeToken = useGatewayStore((s) => s.conversationId);
  const token = props.token !== undefined ? props.token : storeToken;
  const { agentId, avatar, size = 44 } = props;

  const [, setCacheTick] = useState(0);
  useEffect(() => {
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ agentId?: string }>).detail;
      if (detail?.agentId === agentId) {
        setCacheTick((n) => n + 1);
      }
    };
    window.addEventListener(AGENT_AVATAR_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(AGENT_AVATAR_UPDATED_EVENT, onUpdated);
  }, [agentId]);

  const cacheRevision = getAgentAvatarCacheRevision(agentId);
  const resolved = useMemo(
    () => resolveAvatar(agentId, avatar, size, cacheRevision, props.runtimeBadge),
    [agentId, avatar, size, cacheRevision, props.runtimeBadge],
  );
  const primarySrc =
    resolved.kind === 'sync'
      ? resolved.src
      : resolved.kind === 'loopi' || resolved.kind === 'runtime'
        ? fallbackAvatarDataUri(agentId, size)
        : resolved.fallbackSrc;
  const [src, setSrc] = useState(primarySrc);

  useEffect(() => {
    setSrc(primarySrc);
  }, [primarySrc]);

  useEffect(() => {
    if (resolved.kind !== 'authenticated') return;
    setSrc(resolved.fallbackSrc);
    if (!token) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void fetch(resolved.url, {
      credentials: 'same-origin',
      signal: controller.signal,
      redirect: 'error',
    }).then(async (response) => {
      if (!response.ok) return;
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setSrc(objectUrl);
    }).catch(() => {});
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [resolved, token]);

  useEffect(() => {
    if (resolved.kind !== 'dicebear') return;
    let cancelled = false;
    void import('./agent-avatar-dicebear').then(({ dicebearToDataUri }) => {
      if (cancelled) return;
      setSrc(dicebearToDataUri(resolved.styleId, resolved.seed, size));
    }).catch(() => {
      if (!cancelled) setSrc(resolved.fallbackSrc);
    });
    return () => {
      cancelled = true;
    };
  }, [resolved, size]);

  if (resolved.kind === 'runtime') {
    return <ExternalRuntimeAvatar kind={resolved.runtimeKind} mood={props.mood} size={size} className={props.className} />;
  }

  const avatarNode = resolved.kind === 'loopi' ? (
    <span className={cn('inline-flex items-center justify-center rounded-full bg-surface-hover', props.className)} style={{ width: size, height: size }}>
      <Loopi variant="avatar" role={resolved.role} mood={(resolved.role && props.mood) || resolved.mood}
        still={Boolean(resolved.role && !props.mood)} ambient={Boolean(resolved.role && props.mood)} className="size-full" />
    </span>
  ) : (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      className={cn('rounded-full object-cover bg-surface-hover', props.className)}
      draggable={false}
      onError={() => {
        setSrc(fallbackAvatarDataUri(agentId, size));
      }}
    />
  );

  if (!props.runtimeBadge) {
    return avatarNode;
  }

  const badgeSize = Math.max(10, Math.min(16, Math.round(size * 0.42)));
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      {avatarNode}
      <ExternalRuntimeCornerBadge kind={props.runtimeBadge} size={badgeSize} />
    </span>
  );
}
