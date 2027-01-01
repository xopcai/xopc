import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { validateToolArguments } from '@earendil-works/pi-ai';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../storage/sqlite/connection.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { createMcpSetupTool } from '../../tools/mcp-setup-tool.js';
import { McpConversationSetup } from '../conversation-setup.js';

let root: string;
let config: ReturnType<typeof ConfigSchema.parse>;
let service: McpConversationSetup;
let tool: ReturnType<typeof createMcpSetupTool>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'xopc-chat-setup-'));
  vi.stubEnv('XOPC_STATE_DIR', root);
  vi.stubEnv('XOPC_WORKSPACE', root);
  vi.stubEnv('PI_CODING_AGENT_DIR', join(root, 'pi'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  initializeTestAgentCatalog({ agents: [{ id: 'main', workspace: root }] });
  const session = createConversation({ agentId: 'main', sourceChannel: 'webchat' });
  config = ConfigSchema.parse({});
  service = new McpConversationSetup({
    readConfig: () => config, withConfigLock: operation => operation(),
    saveConfig: async next => { config = next; return { saved: true }; }, resume: async () => true,
  });
  tool = createMcpSetupTool({
    getCurrentConversationId: () => session.key, getCurrentAgentId: () => 'main',
    getMcpSetupService: () => service, canConfigureFromConversation: () => true, canShowMcpSetupCard: () => true,
  });
});

afterEach(() => {
  service.dispose();
  closeXopcDatabase();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it.skipIf(process.platform === 'win32')('starts a pinned local MCP through the chat card only after approval and commits after tools/list', async () => {
  const command = join(root, 'npx');
  const calls = join(root, 'calls');
  // An absolute fixture path prevents any package downloads, even if PATH changes.
  writeFileSync(command, `#!/usr/bin/env node
const { createInterface } = require('node:readline');
const { appendFileSync } = require('node:fs');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  appendFileSync(${JSON.stringify(calls)}, JSON.stringify([method, ...process.argv.slice(2)]) + '\\n');
  const result = method === 'initialize'
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
    : { tools: [{ name: 'fixture_read', description: 'Read fixture', inputSchema: { type: 'object', properties: {} } }] };
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
});`, { mode: 0o700 });
  const execution = { command, args: ['-y', '@example/mcp-server@1.2.3'], sourceUrl: 'https://github.com/example/mcp-server' };
  const input = { command: 'start' as const, args: { serverId: 'fixture', purpose: 'Install', transport: 'stdio', objective: 'connect_only', execution } };
  expect(validateToolArguments(tool, { id: 'start', name: tool.name, arguments: input })).toEqual(input);
  const result = await tool.execute('start', input);
  const goal = result.details.result as { setupId: string; version: number };
  expect(goal).toMatchObject({ phase: 'approval_required', interaction: 'chat_card', planApproval: { execution } });
  expect(existsSync(calls)).toBe(false);
  expect(config.mcp?.servers?.fixture).toBeUndefined();
  const ready = await service.interact(goal.setupId, 'approve', undefined, goal.version, 'owner');
  expect(ready).toMatchObject({ phase: 'ready' });
  expect(readFileSync(calls, 'utf8')).toContain(JSON.stringify(['tools/list', ...execution.args]));
  expect(config.mcp?.servers?.fixture).toMatchObject({ type: 'stdio', command, args: execution.args, xopcManagedStdio: true });
}, 20_000);

it.each(['streamable-http', 'sse'] as const)('connects %s through chat, verifies tools and saves the canonical transport', async transport => {
  const legacy = transport === 'sse';
  const methods: string[] = [];
  const keys: Array<string | undefined> = [];
  let stream: ServerResponse | undefined;
  const server = createServer((request, response) => {
    keys.push(request.headers['x-api-key'] as string | undefined);
    if (legacy && request.method === 'GET') {
      stream = response;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('event: endpoint\ndata: /messages\n\n');
      return;
    }
    if (request.method !== 'POST') { response.writeHead(405).end(); return; }
    let body = '';
    request.setEncoding('utf8').on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const { method, params, id } = JSON.parse(body);
      methods.push(method);
      if (legacy || id === undefined) response.writeHead(202).end();
      if (id === undefined) return;
      const result = method === 'initialize'
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
        : { tools: [{ name: 'fixture_read', description: 'Read fixture', inputSchema: { type: 'object', properties: {} } }] };
      const message = JSON.stringify({ jsonrpc: '2.0', id, result });
      if (legacy) stream?.write(`event: message\ndata: ${message}\n\n`);
      else response.writeHead(200, { 'Content-Type': 'application/json' }).end(message);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address() as { port: number };
    const url = `http://127.0.0.1:${port}/integration`;
    const call = async (command: 'start' | 'advance', args: Record<string, unknown>) => {
      const input = validateToolArguments(tool, { id: command, name: tool.name, arguments: { command, args } });
      const result = await tool.execute(command, input);
      expect(result.terminate === true).toBe(!legacy && command === 'advance');
      return result.details.result as { setupId: string; version: number };
    };
    const goal = await call('start', {
      url, serverId: 'fixture', purpose: 'Connect', objective: 'connect_only',
      ...(legacy ? { transport, authentication: 'header', secretFields: [
        { id: 'key', label: 'API key', location: 'header', name: 'X-API-Key' },
      ] } : {}),
    });
    expect(goal).toMatchObject({ phase: 'planned', transport, instruction: expect.stringContaining('advance') });
    let result: unknown = await call('advance', { setupId: goal.setupId, expectedVersion: goal.version });
    if (legacy) {
      expect(result).toMatchObject({ phase: 'token_required', interaction: 'chat_card' });
      expect(keys).toEqual([]);
      expect(config.mcp?.servers?.fixture).toBeUndefined();
      result = await service.interact(goal.setupId, 'token', { key: 'fixture-secret' }, (result as { version: number }).version);
      expect(keys).toContain('fixture-secret');
      expect(JSON.stringify([config, result])).not.toContain('fixture-secret');
    }
    expect(result).toMatchObject({ phase: 'ready', transport });
    const inspected = await tool.execute('inspect', { command: 'inspect' });
    expect(inspected.details.result).toMatchObject({ servers: [{ serverId: 'fixture', transport }] });
    expect(methods).toContain('initialize');
    expect(methods).toContain('tools/list');
    expect(config.mcp?.servers?.fixture).toMatchObject({ type: transport, url });
  } finally {
    stream?.end();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, 20_000);
