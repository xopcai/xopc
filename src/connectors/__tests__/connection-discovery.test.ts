import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import { availableChannelTool } from '../channel-overlap.js';
import { resolveConnectionCandidate } from '../connection-candidates.js';
import { mailboxChoices, storeServiceQuery } from '../connection-discovery.js';
import { attachStoreComposioToConfig, makeStoreComposioDefinition } from './test-connector-fixtures.js';

describe('connection discovery', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['gmail unread emails', 'gmail'], ['Slack search messages mentions', 'slack'],
    ['googlecalendar events list', 'google calendar'], ['谷歌云盘最新文件', 'google drive'],
    ['未读邮件', 'mail'], ['Gmail and Outlook', 'Gmail and Outlook'], ['钉钉邮件', '钉钉邮件'],
    ['unknown service', 'unknown service'],
  ])('normalizes %s for Store search', (query, expected) => expect(storeServiceQuery(query)).toBe(expected));

  it('advertises only enabled channel operations with the required credential', () => {
    vi.stubEnv('SLACK_USER_TOKEN', '');
    const config = ConfigSchema.parse({});
    expect(availableChannelTool(config, 'slack', 'slack_search_messages')).toBe(false);
    expect(availableChannelTool(config, 'other', 'search')).toBe(true);
    const bot = { ...config, channels: { slack: { enabled: true, botToken: 'fixture' } } };
    expect(availableChannelTool(bot, 'slack', 'slack_read_messages')).toBe(true);
    expect(availableChannelTool(bot, 'slack', 'slack_search_messages')).toBe(false);
    vi.stubEnv('SLACK_USER_TOKEN', 'fixture');
    expect(availableChannelTool(bot, 'slack', 'slack_search_messages')).toBe(true);
  });

  it('offers alternatives for ambiguous mail only, preserving explicit accounts and multi-app requests', async () => {
    const config = attachStoreComposioToConfig(ConfigSchema.parse({}), ['gmail', 'outlook'].map(id => makeStoreComposioDefinition(id,id)));
    const needs = ['gmail','outlook'].map(ref => resolveConnectionCandidate(ref, config));
    for (const request of ['未读邮件有哪些？', 'Check my inbox']) {
      expect(await mailboxChoices(config, request, needs.slice(1), new Set())).toHaveLength(2);
      expect(await mailboxChoices(config, request, needs, new Set())).toHaveLength(2);
    }
    for (const request of ['Read my Gmail email', '查 Gmail 和 Outlook 邮件', '查所有邮箱', 'Check all mailboxes', '我的会议']) {
      expect(await mailboxChoices(config, request, needs, new Set())).toBeUndefined();
    }
    expect(await mailboxChoices(config, 'Read mail', needs, new Set(['gmail']))).toBeUndefined();
    expect(await mailboxChoices(config, 'Read mail', [{...needs[0]!, accountSelector:'Work'}], new Set())).toBeUndefined();
  });
});
