import * as Dialog from '@radix-ui/react-dialog';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import {
  deriveOnboardingExperienceState,
  hasPendingWorkDiscovery,
} from '@/features/onboarding/onboarding-experience-state';
import {
  dismissWorkDiscoveryOnboarding,
  fetchWorkDiscoveryOnboarding,
  type WorkDiscoveryOnboardingSnapshot,
} from '@/features/work-discovery/api';
import { useNeedsModelSetup } from '@/features/onboarding/use-needs-model-setup';
import { useCloudOnboarding } from '@/features/onboarding/cloud-onboarding';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { isElectron } from '@/lib/electron-env';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

const DeepUnderstandingOnboarding = lazy(() =>
  import('@/features/onboarding/deep-understanding-onboarding').then((m) => ({
    default: m.DeepUnderstandingOnboarding,
  })),
);
const OnboardingCard = lazy(() =>
  import('@/features/onboarding/onboarding-card').then((m) => ({ default: m.OnboardingCard })),
);
const CloudOnboardingCard = lazy(() =>
  import('@/features/onboarding/cloud-onboarding').then((m) => ({ default: m.CloudOnboardingCard })),
);

/** First-run model setup and work-understanding flow, mounted above every authenticated route. */
export function OnboardingDialog() {
  const token = useGatewayStore((s) => s.conversationId);
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const modelSetup = useNeedsModelSetup(Boolean(token));
  const cloudOnboarding = useCloudOnboarding(Boolean(token));
  const isSettingsRoute = pathname.startsWith('/settings') || pathname === '/assistant';
  const [workDiscovery, setWorkDiscovery] = useState<WorkDiscoveryOnboardingSnapshot | null>(null);
  const [experienceClosed, setExperienceClosed] = useState(false);
  const [setupInProgress, setSetupInProgress] = useState(false);
  const [setupPending, setSetupPending] = useState(false);

  useEffect(() => {
    setExperienceClosed(false);
    setSetupInProgress(false);
    if (!token) {
      setWorkDiscovery(null);
      return;
    }
    let cancelled = false;
    void fetchWorkDiscoveryOnboarding()
      .then((snapshot) => {
        if (!cancelled) setWorkDiscovery(snapshot);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [token]);

  const experience = deriveOnboardingExperienceState({
    authenticated: Boolean(token),
    desktop: isElectron(),
    settingsRoute: isSettingsRoute,
    modelSetupReady: modelSetup.ready,
    needsModelSetup: modelSetup.needsSetup || setupInProgress,
    modelGuideDismissed: modelSetup.guideDismissed,
    cloudOnboardingReady: cloudOnboarding.ready,
    cloudOnboardingPending: cloudOnboarding.pending,
    workDiscovery,
    closed: experienceClosed,
  });

  useEffect(() => {
    if (experience.open && experience.stage === 'setup') setSetupInProgress(true);
  }, [experience.open, experience.stage]);

  const closeExperience = () => {
    setSetupInProgress(false);
    setExperienceClosed(true);
  };

  const leaveExperience = () => {
    closeExperience();
    navigate('/chat');
  };

  const dismissExperience = () => {
    if (setupPending) return;
    closeExperience();
    modelSetup.dismissPermanently();
    void dismissWorkDiscoveryOnboarding().catch(() => {});
  };

  const dismissCloud = async () => {
    await cloudOnboarding.dismiss();
    if (modelSetup.ready && !modelSetup.needsSetup && !hasPendingWorkDiscovery(workDiscovery)) closeExperience();
  };

  return (
    <Dialog.Root
      modal={experience.stage !== 'cloud'}
      open={experience.open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          if (experience.stage === 'setup') dismissExperience();
          else if (experience.stage === 'cloud') void dismissCloud().catch(closeExperience);
          else leaveExperience();
        }
      }}
    >
      <Dialog.Portal>
        {experience.stage !== 'cloud' ? <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[55] bg-scrim" /> : null}
        <Dialog.Content
          className={cn(
            'app-chrome-shell fixed z-[56] outline-none',
            experience.stage === 'cloud'
              ? 'bottom-4 right-4 max-h-[calc(100vh-2rem)] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl border border-edge bg-surface-overlay shadow-xl'
              : 'xopc-onboarding-dialog inset-0 overflow-hidden',
          )}
          onEscapeKeyDown={event => { if (experience.stage === 'setup' && setupPending) event.preventDefault(); }}
          onPointerDownOutside={(e) => e.preventDefault()}
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <Dialog.Title className="sr-only">{m.onboarding.title}</Dialog.Title>
          <Dialog.Description className="sr-only">{m.onboarding.subtitle}</Dialog.Description>
          <Suspense fallback={null}>
            {experience.stage === 'setup' ? (
              <OnboardingCard
                onComplete={async () => {
                  const workDiscovery = await fetchWorkDiscoveryOnboarding().catch(() => null);
                  setWorkDiscovery(workDiscovery);
                  await modelSetup.refresh();
                  const cloudStatus = await cloudOnboarding.refresh().catch(() => null);
                  let cloudPromptPending = cloudStatus?.status === 'unseen' && !cloudStatus.hasGrant;
                  if (isElectron() && cloudPromptPending) {
                    // The desktop setup wizard already connected the default XOPC Cloud service.
                    await cloudOnboarding.dismiss().catch(() => undefined);
                    cloudPromptPending = false;
                  }
                  setSetupInProgress(false);
                  if (!cloudPromptPending && !hasPendingWorkDiscovery(workDiscovery)) leaveExperience();
                }}
                onPendingChange={setSetupPending}
                onDismiss={dismissExperience}
                canDismiss
              />
            ) : experience.stage === 'cloud' ? (
              <CloudOnboardingCard
                context={pathname.startsWith('/chat') ? 'chat' : pathname === '/assistant' ? 'personal' : 'general'}
                onDismiss={() => void dismissCloud().catch(closeExperience)}
                onConnected={() => {
                  void cloudOnboarding.refresh().catch(closeExperience);
                }}
              />
            ) : (
              <div className="xopc-onboarding-work-stage h-full overflow-hidden">
                <DeepUnderstandingOnboarding
                  onRequestClose={leaveExperience}
                  onNavigateAway={closeExperience}
                />
              </div>
            )}
          </Suspense>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
