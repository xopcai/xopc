import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { useCloudOnboarding } from '@/features/onboarding/cloud-onboarding';
import { deriveOnboardingExperienceState } from '@/features/onboarding/onboarding-experience-state';
import { useNeedsModelSetup } from '@/features/onboarding/use-needs-model-setup';
import {
  dismissWorkDiscoveryOnboarding,
  fetchWorkDiscoveryOnboarding,
  markWorkDiscoveryFirstChatCompleted,
  type WorkDiscoveryOnboardingSnapshot,
} from '@/features/work-discovery/api';
import { messages } from '@/i18n/messages';
import { isElectron } from '@/lib/electron-env';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

type RunCompletedDetail = {
  conversationId?: string;
  status?: string;
};

/** Dismissible “connect recent work” card shown in chat after the first successful reply. */
export function WorkDiscoverySuggestion({
  active,
  conversationId,
  hasAssistantMessage,
  running,
}: {
  active: boolean;
  conversationId: string | null;
  hasAssistantMessage: boolean;
  running: boolean;
}) {
  const navigate = useNavigate();
  const language = useLocaleStore((state) => state.language);
  const authenticated = Boolean(useGatewayStore((state) => state.conversationId));
  const modelSetup = useNeedsModelSetup(active && authenticated);
  const cloudOnboarding = useCloudOnboarding(active && authenticated);
  const copy = messages(language).onboarding.workDiscoverySuggestion;
  const [snapshot, setSnapshot] = useState<WorkDiscoveryOnboardingSnapshot | null>(null);
  const [firstChatCompleted, setFirstChatCompleted] = useState(false);
  const snapshotRef = useRef(snapshot);
  const marking = useRef(false);
  snapshotRef.current = snapshot;

  useEffect(() => {
    if (!active || !authenticated) return;
    let cancelled = false;
    void fetchWorkDiscoveryOnboarding()
      .then((next) => {
        if (cancelled) return;
        setSnapshot(next);
        if (next.state.firstChatCompletedAt != null) setFirstChatCompleted(true);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [active, authenticated]);

  useEffect(() => {
    if (!active || !conversationId) return;
    const onCompleted = (event: Event) => {
      const detail = (event as CustomEvent<RunCompletedDetail>).detail;
      if (detail?.status !== 'success') return;
      if (detail.conversationId && detail.conversationId !== conversationId) return;
      const current = snapshotRef.current;
      if (current && (
        !current.enabled
        || current.state.status === 'completed'
        || current.state.status === 'dismissed'
        || current.state.firstChatCompletedAt != null
      )) {
        if (current.state.firstChatCompletedAt != null) setFirstChatCompleted(true);
        return;
      }
      if (marking.current) return;
      marking.current = true;
      void markWorkDiscoveryFirstChatCompleted()
        .then(() => setFirstChatCompleted(true))
        .catch(() => { marking.current = false; });
    };
    window.addEventListener('run-completed', onCompleted);
    window.addEventListener('agent-run-ended', onCompleted);
    return () => {
      window.removeEventListener('run-completed', onCompleted);
      window.removeEventListener('agent-run-ended', onCompleted);
    };
  }, [active, conversationId]);

  const experience = deriveOnboardingExperienceState({
    authenticated: active && authenticated,
    desktop: isElectron(),
    settingsRoute: false,
    modelSetupReady: modelSetup.ready,
    needsModelSetup: modelSetup.needsSetup,
    modelGuideDismissed: modelSetup.guideDismissed,
    cloudOnboardingReady: cloudOnboarding.ready,
    cloudOnboardingPending: cloudOnboarding.pending,
    workDiscovery: snapshot,
    firstChatCompleted: firstChatCompleted || snapshot?.state.firstChatCompletedAt != null,
    closed: false,
  });
  const cloudLoading = cloudOnboarding.loading ?? !cloudOnboarding.ready;
  if (!experience.workDiscoverySuggestion || !hasAssistantMessage || running || cloudLoading) return null;

  const dismiss = () => {
    const previous = snapshot;
    setSnapshot((current) => current
      ? { ...current, state: { ...current.state, status: 'dismissed' } }
      : current);
    void dismissWorkDiscoveryOnboarding().catch(() => setSnapshot(previous));
  };

  return (
    <section
      data-testid="work-discovery-suggestion"
      className="mx-auto w-full max-w-[var(--max-width-chat-frame)] px-1 py-3"
    >
      <div className="rounded-2xl border border-edge bg-surface-panel px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-fg">{copy.title}</h2>
            <p className="mt-1 text-sm leading-6 text-fg-muted">{copy.body}</p>
          </div>
          <button
            type="button"
            aria-label={copy.dismiss}
            className="rounded-lg p-1 text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            onClick={dismiss}
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" variant="primary" className="h-9 px-3" onClick={() => navigate('/onboarding/workspace')}>
            {copy.accept}
          </Button>
          <Button type="button" variant="ghost" className="h-9 px-3" onClick={dismiss}>
            {copy.dismiss}
          </Button>
        </div>
      </div>
    </section>
  );
}
