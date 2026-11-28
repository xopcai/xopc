import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { ConfigSchema } from '../../config/schema.js';
import { XopcChannelBridge } from '../channel-bridge.js';
import { registerChannelMcpTools } from '../channel-tools.js';

describe('XopcChannelBridge.readMessages & MCP channel tools', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup();
    }
    vi.restoreAllMocks();
  });

  function createBridgeWithMockClient() {
    const bridge = new XopcChannelBridge(ConfigSchema.parse({}), {
      gatewayUrl: 'http://127.0.0.1:0',
    });
    const getJson = vi.fn().mockResolvedValue({
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          content: [{ type: 'text', text: 'done' }, { type: 'image', name: 'report.png' }],
          toolCalls: [{ id: 'tc1', name: 'read_file', args: { path: 'a.ts' }, result: 'content' }],
        },
      ],
    });
    (bridge as unknown as { client: { getJson: typeof getJson } }).client = { getJson };
    return { bridge, getJson };
  }

  it('defaults readMessages to stripped /messages and opts into includeToolDetails=1 when requested', async () => {
    const { bridge, getJson } = createBridgeWithMockClient();

    const defaultMessages = await bridge.readMessages('conv/1', 15);
    expect(defaultMessages).toHaveLength(1);
    expect(getJson).toHaveBeenNthCalledWith(1, '/api/sessions/conv%2F1/messages?limit=15');

    await bridge.readMessages('conv/1', 20, { includeToolDetails: true });
    expect(getJson).toHaveBeenNthCalledWith(
      2,
      '/api/sessions/conv%2F1/messages?limit=20&includeToolDetails=1',
    );

    await bridge.readMessages('conv/1', 100, { includeToolDetails: false });
    expect(getJson).toHaveBeenNthCalledWith(3, '/api/sessions/conv%2F1/messages?limit=100');
  });

  it('requests includeToolDetails=1 for messages_read and omits it for attachments_fetch', async () => {
    const { bridge, getJson } = createBridgeWithMockClient();
    const server = new McpServer({ name: 'test-channel', version: '1.0.0' });
    registerChannelMcpTools(server, bridge);
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });

    const readResult = await client.callTool({
      name: 'messages_read',
      arguments: { conversation_id: 'conv-1', limit: 25 },
    });
    expect(getJson).toHaveBeenNthCalledWith(
      1,
      '/api/sessions/conv-1/messages?limit=25&includeToolDetails=1',
    );
    expect(readResult.structuredContent).toMatchObject({
      messages: [expect.objectContaining({ id: 'm1' })],
    });

    const attachResult = await client.callTool({
      name: 'attachments_fetch',
      arguments: { conversation_id: 'conv-1', message_id: 'm1', limit: 50 },
    });
    expect(getJson).toHaveBeenNthCalledWith(2, '/api/sessions/conv-1/messages?limit=50');
    expect(attachResult.structuredContent).toMatchObject({
      attachments: [expect.objectContaining({ type: 'image', name: 'report.png' })],
    });
  });
});
