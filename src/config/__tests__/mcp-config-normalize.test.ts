import { expect, it } from 'vitest';
import { normalizeConfiguredMcpServers } from '../mcp-config-normalize.js';

it('filters malformed server containers', () => {
  expect(normalizeConfiguredMcpServers({ good: { command: 'node' }, bad: 'invalid' })).toEqual({ good: { command: 'node' } });
});
