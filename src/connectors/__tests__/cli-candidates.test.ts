import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Config } from '../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/index.js';
import {
  connectionCandidateAlternatives,
  connectionCandidates,
  rankConnectionCandidatesByEcosystem,
  resolveConnectionCandidate,
} from '../connection-candidates.js';
import { attachStoreComposioToConfig, makeStoreComposioDefinition } from './test-connector-fixtures.js';

describe('connection discovery', () => {
  let config: Config;
  const definitions = [
    makeStoreComposioDefinition('gmail', 'gmail', { displayName: 'Gmail', description: 'Read and send Gmail messages.' }),
    makeStoreComposioDefinition('outlook', 'outlook', { displayName: 'Outlook', description: 'Read and send Outlook mail.' }),
    makeStoreComposioDefinition('google-calendar', 'googlecalendar', { displayName: 'Google Calendar', description: 'Manage Google Calendar events.' }),
    makeStoreComposioDefinition('google-drive', 'googledrive', { displayName: 'Google Drive', description: 'Search approved files in Google Drive.' }),
    makeStoreComposioDefinition('one-drive', 'one_drive', { displayName: 'OneDrive', description: 'Search approved files in OneDrive.' }),
    makeStoreComposioDefinition('dropbox', 'dropbox', { displayName: 'Dropbox', description: 'Search approved Dropbox files.' }),
    makeStoreComposioDefinition('linear', 'linear', { displayName: 'Linear', description: 'Manage Linear issues and projects.' }),
    makeStoreComposioDefinition('jira', 'jira', { displayName: 'Jira', description: 'Manage Jira issues.' }),
    makeStoreComposioDefinition('asana', 'asana', { displayName: 'Asana', description: 'Manage Asana tasks and projects.' }),
    makeStoreComposioDefinition('clickup', 'clickup', { displayName: 'ClickUp', description: 'Manage ClickUp tasks and lists.' }),
    makeStoreComposioDefinition('stripe', 'stripe', { displayName: 'Stripe', description: 'Work with Stripe customers, payments, invoices, and subscriptions.' }),
    makeStoreComposioDefinition('shopify', 'shopify', { displayName: 'Shopify', description: 'Work with Shopify products, customers, and orders.' }),
    makeStoreComposioDefinition('hubspot', 'hubspot', { displayName: 'HubSpot', description: 'Find and manage HubSpot contacts, companies, and deals.' }),
    makeStoreComposioDefinition('salesforce', 'salesforce', { displayName: 'Salesforce', description: 'Find and manage Salesforce records and opportunities.' }),
    makeStoreComposioDefinition('spotify', 'spotify', { displayName: 'Spotify', description: 'Search Spotify and manage playlists.' }),
    makeStoreComposioDefinition('youtube', 'youtube', { displayName: 'YouTube', description: 'Manage YouTube videos, channels, and playlists.' }),
  ];

  beforeEach(() => {
    openXopcDatabase({ path: ':memory:' });
    config = attachStoreComposioToConfig({} as Config, definitions);
  });
  afterEach(closeXopcDatabase);

  it('uses Store connectors instead of duplicate built-in connection candidates', () => {
    for (const query of ['Feishu', '飞书', '钉钉', '语雀', 'Notion', 'Todoist']) {
      expect(connectionCandidates(query, { config })).toEqual([]);
    }
    expect(() => resolveConnectionCandidate('feishu-workspace', config)).toThrow();
    expect(connectionCandidates('wecom', { config })).toEqual([]);
    expect(connectionCandidates('WPS 365', { config })).toEqual([]);
    expect(() => resolveConnectionCandidate('wecom-workspace', config)).toThrow();
  });

  it('discovers installed Store Composio connectors by identity and resolves candidates', () => {
    for (const definition of definitions) {
      expect(connectionCandidates(`${definition.displayName} list my content`, { config }), definition.id)
        .toEqual(expect.arrayContaining([expect.objectContaining({ candidateRef: definition.id })]));
      expect(resolveConnectionCandidate(definition.id, config)).toMatchObject({
        target: { type: 'connector', connectorId: definition.id },
        label: definition.displayName,
      });
    }
  });

  it('uses a generic tool capability for catalog connectors without a specialized profile', () => {
    expect(resolveConnectionCandidate('clickup', config).capabilities).toEqual(['tools']);
    expect(resolveConnectionCandidate('stripe', config).capabilities).toEqual(['tools']);
  });

  it('discovers bilingual domain candidates for generic calendar, email, tasks, and docs queries', () => {
    expect(connectionCandidates('帮我查一下今天的日程', { config }).map(c => c.candidateRef)).toEqual(
      expect.arrayContaining(['google-calendar', 'outlook']),
    );
    expect(connectionCandidates('check my recent emails', { config }).map(c => c.candidateRef)).toEqual(
      expect.arrayContaining(['gmail', 'outlook']),
    );
    expect(connectionCandidates('看看我最近的待办任务', { config }).map(c => c.candidateRef)).toEqual(
      expect.arrayContaining(['linear', 'jira', 'clickup']),
    );
    expect(connectionCandidates('帮我找一下云盘文档', { config }).map(c => c.candidateRef)).toEqual(
      expect.arrayContaining(['google-drive', 'one-drive', 'dropbox']),
    );
  });

  it('discovers broader catalog connectors generically via catalog descriptions and bilingual hints', () => {
    expect(connectionCandidates('帮我查一下最近的发票和账单', { config }).map(c => c.candidateRef)).toContain('stripe');
    expect(connectionCandidates('check my recent store orders', { config }).map(c => c.candidateRef)).toContain('shopify');
    expect(connectionCandidates('看看客户商机列表', { config }).map(c => c.candidateRef)).toEqual(
      expect.arrayContaining(['hubspot', 'salesforce']),
    );
    expect(connectionCandidates('inspect playlists', { config }).map(c => c.candidateRef)).toEqual(
      expect.arrayContaining(['spotify', 'youtube']),
    );
  });

  it('does not falsely match generic Composio aliases when an explicit Store/external service is named', () => {
    expect(connectionCandidates('帮我查一下飞书日程', { config })).toEqual([]);
    expect(connectionCandidates('查一下企微文档', { config })).toEqual([]);
    expect(connectionCandidates('Notion 任务列表', { config })).toEqual([]);
  });

  it('returns same-domain alternatives scoped by capability when available', () => {
    expect(connectionCandidateAlternatives('gmail', ['email.read'], config)).toEqual([
      { candidateRef: 'outlook', label: 'Outlook' },
    ]);
    expect(connectionCandidateAlternatives('google-calendar', ['calendar.read'], config)).toEqual([
      { candidateRef: 'outlook', label: 'Outlook' },
    ]);
    expect(connectionCandidateAlternatives('outlook', ['calendar.read'], config)).toEqual([
      { candidateRef: 'google-calendar', label: 'Google Calendar' },
    ]);
    expect(connectionCandidateAlternatives('linear', undefined, config).map(item => item.candidateRef)).toEqual(
      expect.arrayContaining(['jira', 'asana', 'clickup']),
    );
  });

  it('ranks active and same-ecosystem candidates ahead of unrelated defaults', () => {
    const calendarCandidates = connectionCandidates('查一下日程', { config });
    const microsoftRanked = rankConnectionCandidatesByEcosystem(calendarCandidates, new Set(['microsoft-teams']));
    expect(microsoftRanked[0]?.candidateRef).toBe('outlook');

    const googleRanked = rankConnectionCandidatesByEcosystem(calendarCandidates, new Set(['gmail']));
    expect(googleRanked[0]?.candidateRef).toBe('google-calendar');
  });
});
