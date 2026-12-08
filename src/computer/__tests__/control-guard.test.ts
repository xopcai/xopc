import { describe, expect, it } from 'vitest';
import { isComputerLeaseTool } from '../control-guard.js';

describe('desktop lease tool admission (HCU Task Capability Envelope)', () => {
  it('permits cooperative workspace/browser tools alongside desktop control while blocking shell/raw MCP bypasses', () => {
    for (const name of ['computer_use', 'clarify', 'tool_manual', 'browser_use', 'read_file', 'write_file', 'edit_file']) {
      expect(isComputerLeaseTool(name)).toBe(true);
    }
    for (const name of ['exec', 'bash', 'server__computer_use', 'server__tool_manual']) {
      expect(isComputerLeaseTool(name)).toBe(false);
    }
    expect(isComputerLeaseTool('read_file', { allowHybridEnvelope: false })).toBe(false);
  });
});
