import { create } from 'zustand';

import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { isElectron } from '@/lib/electron-env';

export const WEB_BUILD_HEADER = 'X-Xopc-Web-Build';

const AUTO_RELOAD_GUARD_KEY = 'xopc:web-auto-reload';
const AUTO_RELOAD_COOLDOWN_MS = 60_000;

export type WebUpdateReason = 'build' | 'preload' | 'protocol';

interface WebUpdateState {
  updateAvailable: boolean;
  required: boolean;
  reason: WebUpdateReason | null;
  latestBuildId: string | null;
  dismissed: boolean;
  dismiss: () => void;
}

export const useWebUpdateStore = create<WebUpdateState>((set) => ({
  updateAvailable: false,
  required: false,
  reason: null,
  latestBuildId: null,
  dismissed: false,
  dismiss: () => set({ dismissed: true }),
}));

let baselineBuildId: string | null = null;
let reloadFn: () => void = () => window.location.reload();

/** Test-only helper to reset state and optionally override the reload function. */
export function __resetWebUpdateMonitorForTests(customReload?: () => void): void {
  baselineBuildId = null;
  reloadFn = customReload ?? (() => window.location.reload());
  useWebUpdateStore.setState({
    updateAvailable: false,
    required: false,
    reason: null,
    latestBuildId: null,
    dismissed: false,
  });
}

function isWebAutoUpdateEligible(): boolean {
  if (typeof window === 'undefined') return false;
  if (isElectron()) return false;
  return true;
}

function hasRecentAutoReload(targetBuildId: string | null): boolean {
  try {
    const raw = window.sessionStorage?.getItem(AUTO_RELOAD_GUARD_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { at?: number; buildId?: string | null };
    if (typeof parsed.at !== 'number') return false;
    if (Date.now() - parsed.at < AUTO_RELOAD_COOLDOWN_MS) return true;
    if (targetBuildId && parsed.buildId === targetBuildId) return true;
    return false;
  } catch {
    return false;
  }
}

function recordAutoReload(targetBuildId: string | null): void {
  try {
    window.sessionStorage?.setItem(
      AUTO_RELOAD_GUARD_KEY,
      JSON.stringify({ at: Date.now(), buildId: targetBuildId }),
    );
  } catch {
    /* ignore storage restrictions */
  }
}

function hasActiveChatRunOrDraft(): boolean {
  const sessions = useChatSessionStore.getState().sessions;
  for (const slice of Object.values(sessions)) {
    if (slice.sending || slice.streaming) return true;
  }
  if (typeof document !== 'undefined') {
    const textareas = document.querySelectorAll('textarea');
    for (const el of textareas) {
      if (el.value.trim().length > 0) return true;
    }
  }
  return false;
}

export function isSafeToAutoReload(targetBuildId: string | null = useWebUpdateStore.getState().latestBuildId): boolean {
  if (!isWebAutoUpdateEligible()) return false;
  if (hasRecentAutoReload(targetBuildId)) return false;
  if (hasActiveChatRunOrDraft()) return false;
  return true;
}

export function triggerWebReload(): void {
  if (typeof window === 'undefined') return;
  recordAutoReload(useWebUpdateStore.getState().latestBuildId);
  reloadFn();
}

export function observeWebBuildHeader(headerValue: string | null | undefined, options?: { allowInDev?: boolean }): void {
  if (!isWebAutoUpdateEligible()) return;
  if (!options?.allowInDev && import.meta.env.DEV) return;
  const normalized = headerValue?.trim();
  if (!normalized) return;
  if (baselineBuildId === null) {
    baselineBuildId = normalized;
    return;
  }
  if (normalized === baselineBuildId) return;
  useWebUpdateStore.setState((prev) => ({
    updateAvailable: true,
    latestBuildId: normalized,
    reason: prev.required ? prev.reason : 'build',
    dismissed: prev.latestBuildId === normalized ? prev.dismissed : false,
  }));
}

export function reportWebClientUpdateRequired(reason: 'preload' | 'protocol'): void {
  if (!isWebAutoUpdateEligible()) return;
  useWebUpdateStore.setState({
    updateAvailable: true,
    required: true,
    reason,
    dismissed: false,
  });
  if (isSafeToAutoReload()) {
    triggerWebReload();
  }
}

export function startWebUpdateMonitor(): () => void {
  if (!isWebAutoUpdateEligible()) return () => {};
  const onPreloadError = (event: Event) => {
    event.preventDefault();
    reportWebClientUpdateRequired('preload');
  };
  const onVisibilityChange = () => {
    if (document.visibilityState !== 'visible') return;
    const state = useWebUpdateStore.getState();
    if (state.updateAvailable && isSafeToAutoReload(state.latestBuildId)) {
      triggerWebReload();
    }
  };
  window.addEventListener('vite:preloadError', onPreloadError);
  document.addEventListener('visibilitychange', onVisibilityChange);
  return () => {
    window.removeEventListener('vite:preloadError', onPreloadError);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
