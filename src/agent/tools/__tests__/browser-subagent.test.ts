import { describe, expect, it } from 'vitest';

import { ModelIntentSchema } from '../../../agent-config/schema.js';
import { buildSubagentContextSection } from '../../prompt/subagent-context.js';
import { delegateToolNames } from '../delegate-tool.js';
import { delegationCapabilities, resolveDelegationTools } from '../delegation-policy.js';

describe('browser subagent isolation and model intent', () => {
  it('restricts browser mode strictly to browser_use with zero shell or workspace access', () => {
    expect([...delegationCapabilities('browser')]).toEqual(['browser']);
    expect([...delegationCapabilities('browser', ['browser', 'command', 'local_read', 'local_write'])]).toEqual(['browser']);

    const parentTools = [
      'browser_use',
      'exec_command',
      'read_file',
      'write_file',
      'apply_patch',
      'grep',
      'web_fetch',
      'send_message',
    ];
    const resolved = resolveDelegationTools(parentTools, 'browser');
    expect(resolved.granted).toEqual(['browser_use']);

    const explicit = resolveDelegationTools(parentTools, 'browser', ['browser_use', 'exec_command', 'read_file']);
    expect(explicit.granted).toEqual(['browser_use']);
    expect(explicit.rejected).toEqual([
      { tool: 'exec_command', reason: 'Capability command is outside this delegation' },
      { tool: 'read_file', reason: 'Capability local_read is outside this delegation' },
    ]);

    expect(delegateToolNames('browser')).toEqual(['browser_use']);
  });

  it('includes browser isolation and anti-prompt-injection rules in browser subagent prompt', () => {
    const section = buildSubagentContextSection({
      goal: 'Check the pricing page',
      mode: 'browser',
    });
    expect(section).toContain('Browser Isolation & Security Rules');
    expect(section).toContain('untrusted data');
    expect(section).toContain('request_user');
  });

  it('registers browser as a supported model intent', () => {
    expect(ModelIntentSchema.safeParse('browser').success).toBe(true);
  });
});
