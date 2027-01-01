import { managedNeed, managedSlackId } from './managed-slack.js';
import type { ConnectionNeed } from '@xopcai/gateway-contract';

import { getStoreConnectorInstallPlan, parseStoreConnectorCandidateRef, searchStoreConnectorInstallCandidates } from '../capabilities/store-connector.js';
import type { Config } from '../config/schema.js';

import { resolveConnectionCandidate } from './connection-candidates.js';
import { listConnectorCatalog } from './catalog.js';

const services = [
  ['gmail', /\bgmail\b|谷歌邮箱/i],
  ['outlook', /\boutlook\b/i],
  ['google calendar', /\bgoogle[ _-]*calendar\b|谷歌日历/i],
  ['google drive', /\bgoogle[ _-]*drive\b|谷歌云盘/i],
  ['google docs', /\bgoogle[ _-]*docs\b/i],
  ['google sheets', /\bgoogle[ _-]*sheets\b/i],
  ['slack', /\bslack\b/i],
  ['discord', /\bdiscord\b/i],
  ['telegram', /\btelegram\b|电报/i],
  ['github', /\bgithub\b/i],
  ['notion', /\bnotion\b/i],
  ['linear', /\blinear\b/i],
  ['jira', /\bjira\b/i],
] as const;
const mail = /\b(?:e-?mails?|mailbox|mail|inbox)\b|邮件|邮箱|收件箱/i;

// The Store searches package names, while the model usually searches for an operation.
export function namedStoreService(query: string): string | undefined {
  const matches = services.filter(([, pattern]) => pattern.test(query));
  return matches.length === 1 ? matches[0]![0] : undefined;
}

export function storeServiceQuery(query: string): string {
  const service = namedStoreService(query);
  if (service) return service;
  if (!services.some(([, pattern]) => pattern.test(query)) && mail.test(query) && !/钉钉|飞书|\b(?:dingtalk|lark|imap|yahoo)\b/i.test(query)) return 'mail';
  return query;
}

export async function resolveRequestedConnection(candidateRef: string, config?: Config): Promise<ConnectionNeed> {
  if (candidateRef === managedSlackId) return managedNeed(config);
  const store = parseStoreConnectorCandidateRef(candidateRef);
  if (!store || !config) return resolveConnectionCandidate(candidateRef, config);
  const plan = await getStoreConnectorInstallPlan(config, store.packageName, store.version);
  const { definition } = plan;
  if (!definition.provenance) throw new Error('Store Connector provenance is unavailable.');
  return {
    key: candidateRef,
    target: { type: 'store-connector', packageName: plan.packageName, connectorId: definition.id,
      version: plan.version, sha256: definition.provenance.sha256, reviewHash: plan.reviewHash,
      description: definition.description },
    label: definition.displayName, capabilities: definition.capabilities,
  };
}

export async function mailboxChoices(config: Config, objective: string, needs: ConnectionNeed[], active: ReadonlySet<string>) {
  const providers = new Set(['gmail', 'outlook']);
  if (!mail.test(objective) || /\b(?:gmail|outlook|hotmail|imap|yahoo|dingtalk|lark)\b|谷歌邮箱|钉钉|飞书|@|所有邮箱|全部邮箱|跨邮箱|\ball (?:mailboxes|accounts)\b/i.test(objective)
    || !needs.length || needs.some(need => !providers.has(need.target.connectorId) || need.accountId || need.accountSelector)
    || [...providers].some(id => active.has(id))) return;
  const choices = new Map<string, { candidateRef: string; label: string }>();
  for (const need of needs) choices.set(need.target.connectorId, {
    candidateRef: need.target.type === 'connector' ? need.target.connectorId : need.key, label: need.label,
  });
  for (const definition of listConnectorCatalog(config)) {
    if (providers.has(definition.id) && definition.runtime.type === 'composio') {
      choices.set(definition.id, { candidateRef: definition.id, label: definition.displayName });
    }
  }
  if (choices.size < providers.size) {
    const missing = [...providers].find(id => !choices.has(id))!;
    const found = await searchStoreConnectorInstallCandidates(config, missing).catch(() => []);
    const match = found.find(item => item.packageName === missing);
    if (match) choices.set(missing, { candidateRef: match.candidateRef, label: match.label });
  }
  return choices.size > 1 ? [...choices.values()] : undefined;
}
