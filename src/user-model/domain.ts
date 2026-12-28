export const USER_MODEL_PRINCIPAL_ID = 'local-owner';

export interface CaptureScopeContext {
  conversationId: string;
  agentId: string;
  workspaceId: string;
  projectId?: string;
}

export type UserModelScopeType = 'global' | 'agent' | 'workspace' | 'project' | 'session';

export type AssertionSubjectType = 'user' | 'person' | 'goal' | 'project' | 'topic';

export type AssertionAuthority =
  | 'user_explicit'
  | 'user_observed'
  | 'system_inferred'
  | 'external_untrusted';

export type AssertionSensitivityCategory =
  | 'health'
  | 'financial'
  | 'political'
  | 'religious'
  | 'sexuality'
  | 'biometric'
  | 'precise_location'
  | 'minor'
  | 'trauma'
  | 'third_party'
  | 'credential';

export interface UserModelScope {
  type: UserModelScopeType;
  id?: string;
}

export interface AssertionSubject {
  type: AssertionSubjectType;
  id: string;
}

export function validateScope(scope: UserModelScope): void {
  const id = scope.id?.trim();
  if (scope.type === 'global') {
    if (id) throw new Error('Global user-model scope must not have an id.');
    return;
  }
  if (!id) throw new Error(`${scope.type} user-model scope requires an id.`);
}
