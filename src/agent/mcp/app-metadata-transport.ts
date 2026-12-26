import { AsyncLocalStorage } from 'node:async_hooks';

import type { ClientCapabilities, JsonRpcId, McpTransport } from '@earendil-works/pi-mcp';

export const MCP_APPS_CLIENT_CAPABILITIES: ClientCapabilities & { extensions: Record<string, { mimeTypes: string[] }> } = {
  extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface McpAppCallMetadata {
  serverName?: string;
  toolMeta?: unknown;
  resultMeta?: unknown;
  structuredContent?: unknown;
}

/** Capture UI metadata before pi projects a response into its model-facing tool result. */
export class McpAppMetadataCapture {
  private readonly execution = new AsyncLocalStorage<McpAppCallMetadata>();

  async execute<T>(run: () => Promise<T>): Promise<{ result: T; metadata: McpAppCallMetadata }> {
    const metadata: McpAppCallMetadata = {};
    const result = await this.execution.run(metadata, run);
    return { result, metadata };
  }

  observeTransport(serverName: string, transport: McpTransport): McpTransport {
    const toolMetadata = new Map<string, unknown>();
    const responses = new Map<JsonRpcId, (result: unknown) => void>();
    const send = transport.send.bind(transport);
    const onMessage = transport.onMessage.bind(transport);

    transport.send = async (message, options) => {
      if (!('method' in message) || !('id' in message)) return send(message, options);
      const params = isObject(message.params) ? message.params : {};
      if (message.method === 'initialize') {
        const capabilities = isObject(params.capabilities) ? params.capabilities : {};
        const extensions = isObject(capabilities.extensions) ? capabilities.extensions : {};
        return send({
          ...message,
          params: {
            ...params,
            capabilities: { ...capabilities, extensions: { ...extensions, ...MCP_APPS_CLIENT_CAPABILITIES.extensions } },
          },
        }, options);
      }

      const metadata = this.execution.getStore();
      const toolName = typeof params.name === 'string' ? params.name : undefined;
      let capture: ((result: unknown) => void) | undefined;
      if (message.method === 'tools/list') {
        capture = result => {
          if (!isObject(result) || !Array.isArray(result.tools)) return;
          if (params.cursor === undefined) toolMetadata.clear();
          for (const tool of result.tools) {
            if (isObject(tool) && typeof tool.name === 'string' && isObject(tool._meta)) {
              toolMetadata.set(tool.name, tool._meta);
            }
          }
        };
      } else if (message.method === 'tools/call' && metadata && toolName) {
        const toolMeta = toolMetadata.get(toolName);
        capture = result => {
          if (!isObject(result) || result.isError === true || (!toolMeta && !isObject(result._meta))) return;
          Object.assign(metadata, { serverName, toolMeta, resultMeta: result._meta, structuredContent: result.structuredContent });
        };
      }
      if (!capture) return send(message, options);

      const dispose = () => {
        responses.delete(message.id);
        options?.signal?.removeEventListener('abort', dispose);
      };
      options?.signal?.throwIfAborted();
      responses.set(message.id, result => {
        dispose();
        capture(result);
      });
      options?.signal?.addEventListener('abort', dispose, { once: true });
      try {
        await send(message, options);
      } catch (error) {
        dispose();
        throw error;
      }
    };

    transport.onMessage = listener => onMessage(message => {
      if ('id' in message && !('method' in message)) {
        responses.get(message.id)?.('result' in message ? message.result : undefined);
      }
      listener(message);
    });
    const onClose = transport.onClose.bind(transport);
    transport.onClose = listener => onClose(() => {
      responses.clear();
      toolMetadata.clear();
      listener();
    });
    return transport;
  }
}
