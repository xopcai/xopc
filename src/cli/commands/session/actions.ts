/**
 * Session command action handlers
 */

import { createLogger } from '../../../utils/logger.js';
import type { SessionListQuery, ExportFormat, SessionStatus } from '../../../session/types.js';
import { CLI_EXIT, emitCliError, parseCliIntFlag, requireDestructiveConfirmation } from '../../utils/agent-cli.js';
import { getManager } from './utils.js';

const log = createLogger('SessionCommand');

function formatMessageContentForCli(content: string | unknown[]): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (!block || typeof block !== 'object') return '';
        const b = block as Record<string, unknown>;
        if (b.type === 'text' && typeof b.text === 'string') return b.text;
        if (b.type === 'toolCall' || b.type === 'tool_use') return `[${String(b.name ?? 'tool')}]`;
        return '';
      })
      .join(' ');
  }
  return '';
}

// List sessions
export async function listSessions(options: {
  channel?: string;
  status?: string;
  tag: string[];
  query?: string;
  sort: string;
  order: string;
  limit: string;
  offset: string;
  json?: boolean;
}): Promise<void> {
  const manager = await getManager();
  const limitRes = parseCliIntFlag(options.limit, { name: '--limit', min: 1, max: 1000, defaultValue: 20 });
  if (!limitRes.ok) {
    emitCliError(limitRes.error, { code: 'INVALID_INPUT', json: options.json });
    return;
  }
  const offsetRes = parseCliIntFlag(options.offset, { name: '--offset', min: 0, defaultValue: 0 });
  if (!offsetRes.ok) {
    emitCliError(offsetRes.error, { code: 'INVALID_INPUT', json: options.json });
    return;
  }
  const limit = limitRes.value;
  const offset = offsetRes.value;

  const query: SessionListQuery = {
    channel: options.channel,
    status: options.status as SessionStatus,
    tags: options.tag.length > 0 ? options.tag : undefined,
    search: options.query,
    sortBy: options.sort as any,
    sortOrder: options.order as any,
    limit,
    offset,
  };

  const result = await manager.listSessions(query);

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          items: result.items,
          total: result.total,
          limit,
          offset,
          hasMore: result.hasMore,
          ...(result.hasMore ? { nextOffset: offset + result.items.length } : {}),
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`\n📋 Sessions (${result.items.length} of ${result.total}):\n`);

  if (result.items.length === 0) {
    console.log('No sessions found.');
    return;
  }

  const keyWidth = Math.max(38, ...result.items.map((s) => s.key.length + 2));
  console.log('Key'.padEnd(keyWidth) + 'Name'.padEnd(20) + 'Status'.padEnd(10) + 'Messages'.padEnd(10) + 'Updated');
  console.log('─'.repeat(keyWidth + 52));

  for (const session of result.items) {
    const name = (session.name || '-').slice(0, 18).padEnd(20);
    const status = session.status.padEnd(10);
    const messages = String(session.messageCount).padEnd(10);
    const updated = new Date(session.updatedAt).toLocaleDateString();
    console.log(`${session.key.padEnd(keyWidth)}${name}${status}${messages}${updated}`);
  }

  if (result.hasMore) {
    const remaining = Math.max(0, result.total - offset - result.items.length);
    const nextParts = ['xopc session list'];
    if (options.channel) nextParts.push(`--channel ${JSON.stringify(options.channel)}`);
    if (options.status) nextParts.push(`--status ${JSON.stringify(options.status)}`);
    for (const tag of options.tag) nextParts.push(`--tag ${JSON.stringify(tag)}`);
    if (options.query) nextParts.push(`--query ${JSON.stringify(options.query)}`);
    if (options.sort && options.sort !== 'updatedAt') nextParts.push(`--sort ${options.sort}`);
    if (options.order && options.order !== 'desc') nextParts.push(`--order ${options.order}`);
    nextParts.push(`--offset ${offset + result.items.length}`, `--limit ${limit}`);
    console.log(`\n... and ${remaining} more (next: ${nextParts.join(' ')})`);
  }

  console.log();
}

// Get session info
export async function getSessionInfo(key: string, options: { json?: boolean } = {}): Promise<void> {
  const manager = await getManager();
  const session = await manager.getSession(key);

  if (!session) {
    emitCliError(`Session not found: ${key}`, {
      code: 'NOT_FOUND',
      exitCode: CLI_EXIT.NOT_FOUND,
      nextCommand: 'xopc session list --json',
      json: options.json,
    });
    return;
  }

  if (options.json) {
    console.log(JSON.stringify(session, null, 2));
    return;
  }

  console.log(`\n📁 Session: ${session.key}\n`);
  console.log(`  Name:        ${session.name || '-'}`);
  console.log(`  Status:      ${session.status}`);
  console.log(`  Tags:        ${session.tags.join(', ') || '-'}`);
  console.log(`  Channel:     ${session.sourceChannel}`);
  console.log(`  Chat ID:     ${session.sourceChatId}`);
  console.log(`  Messages:    ${session.messageCount}`);
  console.log(`  Est. Tokens: ${session.estimatedTokens.toLocaleString()}`);
  console.log(`  Compacted:   ${session.compactedCount} times`);
  console.log(`  Created:     ${new Date(session.createdAt).toLocaleString()}`);
  console.log(`  Updated:     ${new Date(session.updatedAt).toLocaleString()}`);
  console.log(`  Last Access: ${new Date(session.lastAccessedAt).toLocaleString()}`);

  if (session.messages.length > 0) {
    console.log(`\n  Recent Messages:`);
    const recent = session.messages.slice(-5);
    for (const msg of recent) {
      const role = msg.role.padEnd(10);
      const text = formatMessageContentForCli(msg.content);
      const preview = text.slice(0, 60).replace(/\n/g, ' ');
      console.log(`    ${role}: ${preview}${text.length > 60 ? '...' : ''}`);
    }
  }

  console.log();
}

// Delete session
export async function deleteSession(key: string, options: { force?: boolean; yes?: boolean }): Promise<void> {
  const check = await requireDestructiveConfirmation({
    action: `delete session "${key}"`,
    message: `Are you sure you want to delete session "${key}"?`,
    confirmed: options.force === true || options.yes === true,
    confirmFlag: '--yes',
  });
  if (!check.confirmed) return;

  const manager = await getManager();
  await manager.deleteSession(key);
  console.log(`✅ Session deleted: ${key}`);
}

// Delete multiple sessions
export async function deleteMany(options: {
  status?: string;
  channel?: string;
  all?: boolean;
  force?: boolean;
  yes?: boolean;
}): Promise<void> {
  if (!options.status && !options.channel && !options.all) {
    emitCliError('Refusing unfiltered delete-many. Pass --status <status>, --channel <channel>, or --all.', {
      code: 'INVALID_INPUT',
      exitCode: CLI_EXIT.INVALID_INPUT,
      nextCommand: 'xopc session list --json',
    });
    return;
  }

  const manager = await getManager();

  const query: SessionListQuery = {
    status: options.status as SessionStatus,
    channel: options.channel,
    limit: 1000,
  };

  const result = await manager.listSessions(query);

  if (result.items.length === 0) {
    console.log('No sessions match the criteria.');
    return;
  }

  const keys = result.items.map((s) => s.key);
  console.log(`Found ${keys.length} sessions to delete.`);

  const check = await requireDestructiveConfirmation({
    action: `delete ${keys.length} matching session(s)`,
    message: `Delete ${keys.length} sessions?`,
    confirmed: options.force === true || options.yes === true,
    confirmFlag: '--yes',
  });
  if (!check.confirmed) return;

  const deleteResult = await manager.deleteSessions(keys);
  console.log(`✅ Deleted ${deleteResult.success.length} sessions`);
  if (deleteResult.failed.length > 0) {
    console.log(`❌ Failed to delete ${deleteResult.failed.length} sessions`);
  }
}

// Rename session
export async function renameSession(key: string, name: string): Promise<void> {
  const manager = await getManager();
  await manager.renameSession(key, name);
  console.log(`✅ Session renamed to: ${name}`);
}

// Tag session
export async function tagSession(key: string, tags: string[]): Promise<void> {
  const manager = await getManager();
  await manager.tagSession(key, tags);
  console.log(`✅ Tags added: ${tags.join(', ')}`);
}

// Untag session
export async function untagSession(key: string, tags: string[]): Promise<void> {
  const manager = await getManager();
  await manager.untagSession(key, tags);
  console.log(`✅ Tags removed: ${tags.join(', ')}`);
}

// Archive session
export async function archiveSession(key: string): Promise<void> {
  const manager = await getManager();
  await manager.archiveSession(key);
  console.log(`✅ Session archived: ${key}`);
}

// Unarchive session
export async function unarchiveSession(key: string): Promise<void> {
  const manager = await getManager();
  await manager.unarchiveSession(key);
  console.log(`✅ Session unarchived: ${key}`);
}

// Pin session
export async function pinSession(key: string): Promise<void> {
  const manager = await getManager();
  await manager.pinSession(key);
  console.log(`✅ Session pinned: ${key}`);
}

// Unpin session
export async function unpinSession(key: string): Promise<void> {
  const manager = await getManager();
  await manager.unpinSession(key);
  console.log(`✅ Session unpinned: ${key}`);
}

// Search sessions
export async function searchSessions(query: string): Promise<void> {
  const manager = await getManager();
  const sessions = await manager.searchSessions(query);

  console.log(`\n🔍 Search results for "${query}" (${sessions.length} found):\n`);

  if (sessions.length === 0) {
    console.log('No sessions found.');
    return;
  }

  for (const session of sessions) {
    console.log(`  ${session.key}`);
    if (session.name) console.log(`    Name: ${session.name}`);
    console.log(`    Status: ${session.status} | Messages: ${session.messageCount}`);
    console.log(`    Tags: ${session.tags.join(', ') || '-'}`);
    console.log();
  }
}

// Search within session
export async function grepSession(key: string, keyword: string): Promise<void> {
  const manager = await getManager();
  const messages = await manager.searchInSession(key, keyword);

  console.log(`\n🔍 Found ${messages.length} messages containing "${keyword}":\n`);

  for (const msg of messages) {
    const role = msg.role.padEnd(10);
    const text = formatMessageContentForCli(msg.content);
    const highlighted = text.replace(
      new RegExp(keyword, 'gi'),
      (match) => `\x1b[33m${match}\x1b[0m`
    );
    console.log(`  ${role}: ${highlighted.slice(0, 200)}${text.length > 200 ? '...' : ''}\n`);
  }
}

// Export session
export async function exportSession(
  key: string,
  options: { format: string; output?: string }
): Promise<void> {
  const manager = await getManager();
  const format = options.format as ExportFormat;
  const content = await manager.exportSession(key, format);

  if (options.output) {
    const { writeFile } = await import('fs/promises');
    await writeFile(options.output, content);
    console.log(`✅ Exported to: ${options.output}`);
  } else {
    console.log(content);
  }
}

// Show stats
export async function showStats(): Promise<void> {
  const manager = await getManager();
  const stats = await manager.getStats();

  console.log('\n📊 Session Statistics\n');
  console.log(`  Total Sessions:     ${stats.totalSessions}`);
  console.log(`  Active:             ${stats.activeSessions}`);
  console.log(`  Archived:           ${stats.archivedSessions}`);
  console.log(`  Pinned:             ${stats.pinnedSessions}`);
  console.log(`  Total Messages:     ${stats.totalMessages.toLocaleString()}`);
  console.log(`  Total Tokens:       ${stats.totalTokens.toLocaleString()}`);

  if (stats.oldestSession) {
    console.log(`  Oldest Session:     ${new Date(stats.oldestSession).toLocaleDateString()}`);
  }
  if (stats.newestSession) {
    console.log(`  Newest Session:     ${new Date(stats.newestSession).toLocaleDateString()}`);
  }

  if (Object.keys(stats.byChannel).length > 0) {
    console.log('\n  By Channel:');
    for (const [channel, count] of Object.entries(stats.byChannel)) {
      console.log(`    ${channel}: ${count}`);
    }
  }

  console.log();
}

// Cleanup old sessions
export async function cleanup(options: { days: string; force?: boolean; yes?: boolean }): Promise<void> {
  const daysRes = parseCliIntFlag(options.days, { name: '--days', min: 1, max: 3650, defaultValue: 30 });
  if (!daysRes.ok) {
    emitCliError(daysRes.error, { code: 'INVALID_INPUT' });
    return;
  }
  const days = daysRes.value;

  const check = await requireDestructiveConfirmation({
    action: `archive sessions inactive for more than ${days} days`,
    message: `Archive all sessions inactive for more than ${days} days?`,
    confirmed: options.force === true || options.yes === true,
    confirmFlag: '--yes',
  });
  if (!check.confirmed) return;

  const manager = await getManager();
  const count = await manager.archiveOldSessions(days);
  console.log(`✅ Archived ${count} sessions`);
}

// Error handler wrapper
export function handleError(error: unknown, message: string, options: { json?: boolean } = {}): void {
  log.error({ err: error }, message);
  const detail = error instanceof Error ? error.message : String(error);
  emitCliError(`${message}: ${detail}`, { json: options.json });
}
