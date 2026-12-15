import type { WorkDiscoveryOnboardingSnapshot } from '@/features/work-discovery/api';

export type OnboardingExperienceState = {
  open: boolean;
  stage: 'setup' | 'cloud' | 'work';
  /** Dismissible chat suggestion. The full-screen flow stays closed until the user accepts it. */
  workDiscoverySuggestion: boolean;
};

export function hasPendingWorkDiscovery(snapshot: WorkDiscoveryOnboardingSnapshot | null): boolean {
  return snapshot?.enabled === true
    && (snapshot.state.status === 'not_started' || snapshot.state.status === 'in_progress');
}

export function deriveOnboardingExperienceState(input: {
  authenticated: boolean;
  desktop: boolean;
  settingsRoute: boolean;
  modelSetupReady: boolean;
  needsModelSetup: boolean;
  modelGuideDismissed: boolean;
  cloudOnboardingReady: boolean;
  cloudOnboardingPending: boolean;
  workDiscovery: WorkDiscoveryOnboardingSnapshot | null;
  /** True after the user's first successful chat has been recorded. */
  firstChatCompleted: boolean;
  closed: boolean;
}): OnboardingExperienceState {
  const requiredSetup = !input.settingsRoute && input.modelSetupReady
    && input.needsModelSetup && !input.modelGuideDismissed;
  const cloudPending = input.cloudOnboardingReady && input.cloudOnboardingPending
    && (!input.desktop || input.modelSetupReady)
    && !(input.desktop && requiredSetup);
  const setupPending = requiredSetup && !cloudPending;
  const workPending = !input.settingsRoute && input.modelSetupReady && !input.needsModelSetup
    && !setupPending && !cloudPending && hasPendingWorkDiscovery(input.workDiscovery);
  const eligible = input.authenticated
    && !input.closed;

  return {
    open: eligible && (setupPending || cloudPending),
    stage: cloudPending ? 'cloud' : setupPending ? 'setup' : 'work',
    workDiscoverySuggestion: eligible && workPending && input.firstChatCompleted,
  };
}
