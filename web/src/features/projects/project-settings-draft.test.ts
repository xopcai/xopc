import { describe, expect, it } from 'vitest';

import type { Project } from './api';
import {
  mergeProjectSettingsDraft,
  projectSettingsDraft,
  resolveProjectDescription,
} from './project-settings-draft';

const project = { name: 'Original', status: 'active', executionMode: 'local_checkout' } as Project;

describe('project settings draft and realtime reconciliation', () => {
  it('falls back to legacy brief when description is empty', () => {
    expect(resolveProjectDescription({ description: undefined, brief: 'Legacy brief' })).toBe('Legacy brief');
    expect(resolveProjectDescription({ description: 'Canonical description', brief: 'Legacy brief' }))
      .toBe('Canonical description');
  });

  it('refreshes all untouched fields so autosave does not write stale values back', () => {
    const next = { ...project, name: 'Remote edit', description: 'Remote description', defaultAgentId: 'coder' };
    expect(mergeProjectSettingsDraft(projectSettingsDraft(project), project, next)).toEqual(projectSettingsDraft(next));
  });

  it('keeps local edits while accepting unrelated server changes', () => {
    const draft = { ...projectSettingsDraft(project), name: 'Local edit' };
    const next = { ...project, name: 'Remote edit', description: 'Remote description', defaultAgentId: 'coder' };
    expect(mergeProjectSettingsDraft(draft, project, next)).toEqual({
      ...projectSettingsDraft(next),
      name: 'Local edit',
    });
    expect(draft.name).toBe('Local edit');
  });

  it('preserves intentional clearing and accepts remote clearing for untouched fields', () => {
    const before = { ...project, description: 'Description', defaultAgentId: 'coder' };
    const draft = { ...projectSettingsDraft(before), description: '' };
    expect(mergeProjectSettingsDraft(draft, before, { ...before, description: 'Remote', defaultAgentId: undefined }))
      .toEqual({ name: 'Original', description: '', defaultAgentId: '' });
  });
});
