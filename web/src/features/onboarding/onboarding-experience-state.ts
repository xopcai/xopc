export type OnboardingExperienceState = {
  open: boolean;
  stage: 'setup' | 'cloud';
};

export function deriveOnboardingExperienceState(input: {
  authenticated: boolean;
  desktop: boolean;
  settingsRoute: boolean;
  modelSetupReady: boolean;
  needsModelSetup: boolean;
  modelGuideDismissed: boolean;
  cloudOnboardingReady: boolean;
  cloudOnboardingPending: boolean;
  closed: boolean;
}): OnboardingExperienceState {
  const requiredSetup = !input.settingsRoute && input.modelSetupReady
    && input.needsModelSetup && !input.modelGuideDismissed;
  const cloudPending = input.cloudOnboardingReady && input.cloudOnboardingPending
    && (!input.desktop || input.modelSetupReady)
    && !(input.desktop && requiredSetup);
  const setupPending = requiredSetup && !cloudPending;
  const eligible = input.authenticated && !input.closed;

  return {
    open: eligible && (setupPending || cloudPending),
    stage: cloudPending ? 'cloud' : 'setup',
  };
}
