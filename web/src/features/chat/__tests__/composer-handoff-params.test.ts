import { describe, expect, it } from 'vitest';

import {
  buildComposerDraftSeed,
  newChatHrefForProject,
  projectIntentForNewChatHandoff,
  searchParamsForComposerHandoff,
} from '@/features/chat/session/composer-handoff-params';

describe('composer handoff params', () => {
  it('combines a skill invocation with a supplied draft', () => {
    expect(buildComposerDraftSeed('build-xopc-local-app', 'Add a monthly view')).toBe(
      '/skill:build-xopc-local-app Add a monthly view',
    );
  });

  it('keeps the draft when the skill id is invalid', () => {
    expect(buildComposerDraftSeed('invalid skill', 'Keep this request')).toBe('Keep this request');
  });

  it('drops retired setup scene and agentSetup params while resolving a new chat route', () => {
    const search = searchParamsForComposerHandoff('?scene=find-skills&skill=find-skills&draft=Meeting+notes&projectScope=none');
    const params = new URLSearchParams(search);
    expect(params.has('scene')).toBe(false);
    expect(params.get('skill')).toBe('find-skills');
    expect(params.get('draft')).toBe('Meeting notes');
    expect(params.has('autoSend')).toBe(false);
    expect(params.has('projectScope')).toBe(false);
    expect(searchParamsForComposerHandoff('?scene=unknown')).toBe('');
    expect(searchParamsForComposerHandoff('?scene=find-skills')).toBe('');

    const legacyAgentSetup = '?agentSetup=1&projectScope=none&draft=Help+me+create+a+new+agent%3A+';
    expect(searchParamsForComposerHandoff(legacyAgentSetup))
      .toBe('?draft=Help+me+create+a+new+agent%3A+');
    expect(projectIntentForNewChatHandoff(legacyAgentSetup)).toEqual({ kind: 'none' });
  });

  it('preserves both params while resolving a new chat route', () => {
    expect(searchParamsForComposerHandoff('?skill=build-xopc-local-app&draft=Add+filters&autoSend=1&agent=coder'))
      .toBe('?skill=build-xopc-local-app&draft=Add+filters&autoSend=1');
  });

  it('preserves the attachment handoff but consumes project scope at session creation', () => {
    expect(
      searchParamsForComposerHandoff('?attachmentHandoff=file-1&projectId=project-1'),
    ).toBe('?attachmentHandoff=file-1');
    expect(projectIntentForNewChatHandoff('?attachmentHandoff=file-1&projectId=project-1'))
      .toEqual({ kind: 'project', projectId: 'project-1' });
    expect(projectIntentForNewChatHandoff('?projectScope=none')).toEqual({ kind: 'none' });
    expect(projectIntentForNewChatHandoff('')).toEqual({ kind: 'remember-last' });
    expect(newChatHrefForProject('project-1')).toBe('/chat/new?projectId=project-1');
    expect(newChatHrefForProject(null)).toBe('/chat/new?projectScope=none');
  });
});
