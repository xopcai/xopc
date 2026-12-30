import { describe, expect, it } from 'vitest';

import { messages } from '@/i18n/messages';

import type { ConnectorDefinition } from '../../connectors-api';
import { connectorDescription, connectorSourceLabel, connectorSourceProvider } from '../connector-copy';

const gmail: ConnectorDefinition = {
  id: 'gmail',
  version: '1.0.0',
  displayName: 'Gmail',
  description: '阅读、搜索和起草 Gmail 邮件',
  category: 'automation',
  kind: 'composio',
  source: 'store',
  capabilities: ['tools'],
  tags: [],
  auth: { mode: 'oauth' },
  setup: {},
  sourceMeta: { provider: 'composio' },
  runtime: { type: 'composio', toolkit: 'gmail', role: 'toolkit' },
};

describe('connectorDescription', () => {
  it('prefers the localized Store description when present', () => {
    expect(connectorDescription(gmail, messages('zh').connectorsSettings)).toBe('阅读、搜索和起草 Gmail 邮件');
  });

  it('falls back to localized toolkit descriptions when description is empty', () => {
    expect(connectorDescription({ ...gmail, description: '' }, messages('zh').connectorsSettings)).toContain('Gmail 邮件');
  });

  it('keeps the catalog description for unknown toolkits', () => {
    const unknown = {
      ...gmail,
      description: 'Backend description',
      runtime: { type: 'composio' as const, toolkit: 'unknown', role: 'toolkit' as const },
    };
    expect(connectorDescription(unknown, messages('zh').connectorsSettings)).toBe('Backend description');
  });
});

describe('connectorSourceLabel', () => {
  it('surfaces sourceMeta provider labels and runtime fallbacks', () => {
    const zh = messages('zh').connectorsSettings;
    expect(connectorSourceProvider(gmail)).toBe('composio');
    expect(connectorSourceLabel(gmail, zh)).toBe('Composio 托管');

    const officialMcp: ConnectorDefinition = {
      ...gmail,
      id: 'notion',
      kind: 'mcp',
      sourceMeta: { provider: 'official_mcp' },
      runtime: { type: 'mcp', serverId: 'notion' },
    };
    expect(connectorSourceLabel(officialMcp, zh)).toBe('官方 MCP');
  });
});
