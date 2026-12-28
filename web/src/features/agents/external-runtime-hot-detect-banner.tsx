import { ArrowUpRight, Loader2, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import useSWR from 'swr';

import { ExternalRuntimeAvatar } from '@/components/brand/external-runtime-avatar';
import { externalRuntimeLabel } from '@/components/brand/external-runtime-badge';
import { APP_CHROME_DRAG_CLASS, APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import { rememberSelectedAgent } from '@/features/chat/session/new-session-preferences';
import { probeExternalAgentRuntime } from '@/features/settings/agents-admin-api';
import {
  useExternalRuntimesFast,
  useQuickConnectExternalRuntime,
} from '@/features/agents/use-external-runtimes-discovery';
import {
  EXTERNAL_AGENT_KINDS,
  type ExternalAgentKind,
} from '@/features/settings/types/agent-gateway';
import { cn } from '@/lib/cn';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

export const HOT_DETECT_DISMISSED_STORAGE_KEY = 'xopc.externalRuntimes.hotDetectDismissed.v1';
const FOCUS_RECHECK_INTERVAL_MS = 30 * 60_000;

export function readDismissedHotDetectKinds(): ExternalAgentKind[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(HOT_DETECT_DISMISSED_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ExternalAgentKind =>
        typeof item === 'string' && (EXTERNAL_AGENT_KINDS as readonly string[]).includes(item),
    );
  } catch {
    return [];
  }
}

export function persistDismissedHotDetectKinds(kinds: readonly ExternalAgentKind[]): ExternalAgentKind[] {
  const merged = [...new Set([...readDismissedHotDetectKinds(), ...kinds])];
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(HOT_DETECT_DISMISSED_STORAGE_KEY, JSON.stringify(merged));
    } catch {
      // Ignore storage quota / privacy mode errors.
    }
  }
  return merged;
}

/**
 * Unobtrusive top strip that surfaces newly detected host external coding CLIs
 * (Claude Code / Codex / Antigravity) not yet connected as xopc agents.
 * Dismissing remembers the shown runtime kinds so it only reappears if a brand-new CLI is installed later.
 */
export function ExternalRuntimeHotDetectBanner() {
  const token = useGatewayStore((s) => s.conversationId);
  const cloudMode = useGatewayStore((s) => s.cloudMode) || isCloudModeEnabled();
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const suppressedRoute = cloudMode || pathname.startsWith('/capabilities/agents') || pathname.startsWith('/onboarding');

  const [dismissedKinds, setDismissedKinds] = useState<ExternalAgentKind[]>(() => readDismissedHotDetectKinds());
  const lastFocusCheckRef = useRef<number>(Date.now());

  const { installedKinds, mutate: mutateFast } = useExternalRuntimesFast(Boolean(token) && !suppressedRoute);
  const { data: chatAgentsData } = useSWR(
    token && !suppressedRoute ? ['gateway-chat-agents', token] : null,
    fetchChatAgents,
    { revalidateOnFocus: false },
  );
  const { connectingKind, connect } = useQuickConnectExternalRuntime();

  useEffect(() => {
    if (!token || suppressedRoute || typeof window === 'undefined') return;
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusCheckRef.current < FOCUS_RECHECK_INTERVAL_MS) return;
      lastFocusCheckRef.current = now;
      void mutateFast();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [mutateFast, suppressedRoute, token]);

  const unacknowledgedKinds = useMemo<ExternalAgentKind[]>(() => {
    if (!chatAgentsData) return [];
    const connectedKinds = new Set(
      chatAgentsData.items
        .map((item) => item.execution)
        .filter((kind): kind is ExternalAgentKind => Boolean(kind)),
    );
    const dismissedSet = new Set(dismissedKinds);
    return installedKinds.filter((kind) => !connectedKinds.has(kind) && !dismissedSet.has(kind));
  }, [chatAgentsData, dismissedKinds, installedKinds]);

  const handleDismiss = useCallback(() => {
    if (unacknowledgedKinds.length === 0) return;
    setDismissedKinds(persistDismissedHotDetectKinds(unacknowledgedKinds));
  }, [unacknowledgedKinds]);

  const handleQuickConnectAll = useCallback(async () => {
    const primaryKind = unacknowledgedKinds[0];
    if (!primaryKind) return;
    try {
      const result = await connect(primaryKind);
      setDismissedKinds(persistDismissedHotDetectKinds([primaryKind]));
      const probe = await probeExternalAgentRuntime({ kind: primaryKind }).catch(() => null);
      if (probe?.status === 'unauthenticated') {
        navigate(`/capabilities/agents/${encodeURIComponent(result.agentId)}`);
        return;
      }
      rememberSelectedAgent(result.agentId);
      navigate('/chat/new?projectScope=none', {
        state: { forceNewChat: true, agentId: result.agentId },
      });
    } catch {
      navigate('/capabilities/agents?tab=external');
    }
  }, [connect, navigate, unacknowledgedKinds]);

  if (!token || suppressedRoute || unacknowledgedKinds.length === 0) {
    return null;
  }

  const names = unacknowledgedKinds
    .map((kind) => externalRuntimeLabel(kind, 'full'))
    .join(zh ? '、' : ', ');
  const primaryKind = unacknowledgedKinds[0];
  const primaryName = primaryKind ? externalRuntimeLabel(primaryKind, 'short') : '';
  const busy = Boolean(connectingKind);

  return (
    <div
      data-external-runtime-hot-detect-banner
      className={cn(
        'relative flex min-h-10 w-full min-w-0 items-center justify-center border-b border-edge bg-surface-panel px-10 py-1.5 text-xs text-fg sm:px-12',
        APP_CHROME_DRAG_CLASS,
      )}
    >
      <div className="mx-auto flex max-w-[min(100%,56rem)] flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-center">
        <span className="inline-flex shrink-0 items-center -space-x-1">
          {unacknowledgedKinds.map((kind) => (
            <ExternalRuntimeAvatar key={kind} kind={kind} size={16} />
          ))}
        </span>
        <span className="min-w-0 text-fg-muted">
          {zh
            ? `检测到本机已安装 ${names}，接入后可叠加记忆上下文并在手机上随时派活`
            : `Detected ${names} on this machine — connect for memory context & mobile control`}
        </span>
        <div className={cn('inline-flex shrink-0 items-center gap-1.5', APP_CHROME_NO_DRAG_CLASS)}>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleQuickConnectAll()}
            className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-on-accent transition-colors hover:bg-accent/90 disabled:cursor-wait disabled:opacity-60"
          >
            {busy ? (
              <Loader2 className="size-3 animate-spin" aria-hidden />
            ) : (
              <Plus className="size-3" aria-hidden />
            )}
            {busy
              ? (zh ? '接入中…' : 'Connecting…')
              : unacknowledgedKinds.length === 1
                ? (zh ? `一键接入 ${primaryName}` : `Connect ${primaryName}`)
                : (zh ? `先接入 ${primaryName}` : `Connect ${primaryName}`)}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              handleDismiss();
              navigate('/capabilities/agents?tab=external');
            }}
            className="inline-flex items-center gap-0.5 rounded-md px-2 py-1 text-[11px] font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <span>{zh ? '管理全部' : 'Manage'}</span>
            <ArrowUpRight className="size-3" aria-hidden />
          </button>
        </div>
      </div>
      <button
        type="button"
        onClick={handleDismiss}
        aria-label={zh ? '暂不提示外部智能体接入' : 'Dismiss external agent prompt'}
        title={zh ? '暂不提示' : 'Dismiss'}
        className={cn(
          'absolute right-2 top-1/2 z-[1] -translate-y-1/2 rounded p-1 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg sm:right-3',
          APP_CHROME_NO_DRAG_CLASS,
        )}
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}
