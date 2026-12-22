export const USER_TRUST_LEVELS = ['observe', 'suggest', 'confirm', 'auto'] as const;

export type UserTrustLevel = typeof USER_TRUST_LEVELS[number];

export const DEFAULT_USER_TRUST_LEVEL: UserTrustLevel = 'confirm';

export type UserTrustPolicy = {
  principalId: string;
  defaultActionLevel: UserTrustLevel;
  updatedAt?: string;
};

export function isUserTrustLevel(value: unknown): value is UserTrustLevel {
  return typeof value === 'string' && USER_TRUST_LEVELS.includes(value as UserTrustLevel);
}

export function resolveAutomationSafetyForTrust(
  level: UserTrustLevel,
  requested: 'suggest_only' | 'ask_before_apply' | 'auto_apply' | undefined,
): 'suggest_only' | 'ask_before_apply' | 'auto_apply' {
  if (level === 'observe' || level === 'suggest') return 'suggest_only';
  if (level === 'confirm') {
    return requested === 'suggest_only' ? 'suggest_only' : 'ask_before_apply';
  }
  return requested ?? 'suggest_only';
}

export function buildActionTrustPrompt(level: UserTrustLevel): string {
  const instruction = level === 'observe'
    ? 'For proactive work, observe and build context only; do not prepare or initiate actions.'
    : level === 'suggest'
      ? 'For proactive work, explain the recommendation and let the user decide.'
      : level === 'confirm'
        ? 'For proactive work, prepare the action and request approval before any mutating or external step.'
        : 'For proactive work, execute within already-authorized, recoverable boundaries without asking each time.';
  return [
    '## Action Trust Boundary',
    `Current default: ${level}.`,
    `- Applies to proactive/agent-initiated actions; a direct user request authorizes carrying out that request within existing safety and permission boundaries. ${instruction}`,
    '- Irreversible, destructive, financial, permission-expanding, or public external actions still require explicit confirmation.',
  ].join('\n');
}
