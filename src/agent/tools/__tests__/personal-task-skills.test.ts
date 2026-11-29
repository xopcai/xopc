import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { matchSpecialists } from '../../../agent-matching/service.js';
import { normalizeSpecialistRequirements } from '../../../agent-matching/schema.js';
import { closeXopcDatabase } from '../../../storage/sqlite/index.js';
import { createPersonalTaskTool, type PersonalTaskToolDeps } from '../personal-task-tool.js';

const { execute } = vi.hoisted(() => ({ execute: vi.fn(async () => ({ content: [{ type: 'text', text: 'Task created' }], details: {} })) }));
vi.mock('../xopc-use-tool.js', () => ({ createXopcUseTool: () => ({ execute }) }));
vi.mock('../../../personal-agent/repository.js', () => ({ isPersonalConversation: () => true }));
vi.mock('../../../personal-agent/specialist-capabilities.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../personal-agent/specialist-capabilities.js')>(),
  getAvailablePersonalAgentTools: () => ['read_file', 'exec_command'],
  personalAgentModelAvailability: () => ({ available: true }),
}));

const deps = (availability?: PersonalTaskToolDeps['getAgentSkillAvailability']): PersonalTaskToolDeps => ({
  getCurrentConversationId: () => 'personal-conversation',
  getCurrentAgentId: () => 'personal-owner',
  getAgentSkillAvailability: availability,
});
const available = () => ({ skills: [{ name: 'research', availableForCurrentAgent: true }] });

describe('Personal task explicit Skills', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    initializeTestAgentCatalog({ agents: [{ id: 'researcher', enabled: true }, { id: 'disabled', enabled: false }] });
  });
  afterEach(() => closeXopcDatabase());

  it('discovers only specialists that can use all requested Skills in background matching', () => {
    const lookup = vi.fn((id: string) => id === 'researcher' ? available() : { skills: [] });
    const result = matchSpecialists(
      normalizeSpecialistRequirements({ version: 1, summary: 'Compare reports', requiredSkills: ['Research'] }),
      { ownAgentId: 'personal-owner', getAgentSkillAvailability: lookup },
    );
    const agents = result.candidates.filter(candidate => candidate.eligibility === 'eligible');
    expect(agents).toEqual([expect.objectContaining({ id: 'researcher', verifiedSkills: ['research'] })]);
  });

  it('carries canonical Skills, requestedAgentId, full objective and source materials into submit', async () => {
    const tool = createPersonalTaskTool(deps(available));
    const objective = 'Compare the reports. ' + 'Keep every requested detail. '.repeat(10);
    await tool.execute('submit-skill', {
      command: 'submit',
      requirements: { requestedAgentId: 'researcher' },
      requiredSkills: [' Research '],
      objective,
      description: 'Source: /workspace/reports/full.pdf',
      idempotencyKey: 'request-1',
    });
    expect(execute).toHaveBeenCalledWith('submit-skill', expect.objectContaining({
      mode: 'task',
      command: 'create',
      args: expect.objectContaining({
        createMode: 'allocate',
        requirements: expect.objectContaining({ requestedAgentId: 'researcher', requiredSkills: ['research'] }),
        body: expect.stringContaining('## Required Skills\n\n- research'),
      }),
    }), undefined, undefined);
    const args = (execute.mock.calls[0] as unknown as [string, { args: { body: string } }])[1].args;
    expect(args.body).toContain(objective.trim());
    expect(args.body).toContain('/workspace/reports/full.pdf');
    expect(args.body).toContain('do not claim a Skill was used');
  });

  it('preserves ordinary submission without requiring a synchronous Skill lookup', async () => {
    await createPersonalTaskTool(deps()).execute('submit-ordinary', {
      command: 'submit',
      requirements: { requestedAgentId: 'researcher' },
      objective: 'Compare the reports',
      description: 'Summarize key differences.',
    });
    expect(execute).toHaveBeenCalledOnce();
  });
});
