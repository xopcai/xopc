import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { resetModelRegistry } from '../../../src/providers/model-registry.ts';

export interface SyntheticLlmToolCallSpec {
  readonly id?: string;
  readonly name: string;
  readonly arguments: Record<string, unknown> | string;
}

export interface SyntheticLlmTurnResponse {
  readonly content?: string;
  readonly toolCalls?: readonly SyntheticLlmToolCallSpec[];
  readonly usage?: {
    readonly prompt_tokens: number;
    readonly completion_tokens: number;
    readonly total_tokens: number;
  };
  readonly status?: number;
  readonly errorBody?: unknown;
}

export interface SyntheticLlmRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: {
    readonly model?: string;
    readonly messages: ReadonlyArray<Record<string, unknown>>;
    readonly tools?: ReadonlyArray<{
      readonly type?: string;
      readonly function?: { readonly name: string; readonly parameters?: unknown };
      readonly name?: string;
    }>;
    readonly [key: string]: unknown;
  };
}

export type SyntheticLlmHandler = (
  req: SyntheticLlmRequest,
  index: number,
) => SyntheticLlmTurnResponse | Promise<SyntheticLlmTurnResponse>;

export interface SyntheticLlmServer {
  readonly port: number;
  readonly baseUrl: string;
  readonly requests: readonly SyntheticLlmRequest[];
  resetRequests(): void;
  setHandler(handler: SyntheticLlmHandler): void;
  writeModelsJson(stateDir: string, providerId?: string, modelId?: string): string;
  close(): Promise<void>;
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function sendSseCompletion(res: ServerResponse, model: string, reply: SyntheticLlmTurnResponse): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'close',
  });

  const completionId = `chatcmpl_synth_${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  const hasTools = Boolean(reply.toolCalls && reply.toolCalls.length > 0);

  const delta = hasTools
    ? {
        role: 'assistant',
        tool_calls: (reply.toolCalls ?? []).map((tc, index) => ({
          index,
          id: tc.id ?? `call_synth_${index + 1}_${Date.now()}`,
          type: 'function',
          function: {
            name: tc.name,
            arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments),
          },
        })),
      }
    : {
        role: 'assistant',
        content: reply.content ?? 'OK',
      };

  const chunk1 = {
    id: completionId,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: null }],
  };

  const chunk2 = {
    id: completionId,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta: {}, finish_reason: hasTools ? 'tool_calls' : 'stop' }],
    usage: reply.usage ?? { prompt_tokens: 32, completion_tokens: 16, total_tokens: 48 },
  };

  res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
  res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

export async function startSyntheticLlmServer(
  initialHandler: SyntheticLlmHandler,
): Promise<SyntheticLlmServer> {
  let activeHandler = initialHandler;
  const requests: SyntheticLlmRequest[] = [];

  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (req.method === 'POST' && pathname === '/v1/chat/completions') {
      try {
        const rawBody = await readRequestBody(req);
        const parsedBody = JSON.parse(rawBody) as SyntheticLlmRequest['body'];
        const recorded: SyntheticLlmRequest = {
          method: req.method,
          url: req.url ?? '/v1/chat/completions',
          headers: req.headers,
          body: parsedBody,
        };
        const callIndex = requests.length;
        requests.push(recorded);

        const reply = await activeHandler(recorded, callIndex);
        if (reply.status && reply.status >= 400) {
          res.writeHead(reply.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(reply.errorBody ?? { error: { message: 'Synthetic error' } }));
          return;
        }
        sendSseCompletion(res, parsedBody.model ?? 'lab', reply);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err) } }));
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'lab', object: 'model' }] }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `Unhandled route ${req.method} ${pathname}` } }));
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/v1`;

  return {
    port,
    baseUrl,
    requests,
    resetRequests(): void {
      requests.length = 0;
    },
    setHandler(handler: SyntheticLlmHandler): void {
      activeHandler = handler;
    },
    writeModelsJson(stateDir: string, providerId = 'synthetic-lab', modelId = 'lab'): string {
      const modelsPath = join(stateDir, 'models.json');
      mkdirSync(dirname(modelsPath), { recursive: true });
      writeFileSync(
        modelsPath,
        JSON.stringify(
          {
            providers: {
              [providerId]: {
                baseUrl,
                api: 'openai-completions',
                apiKey: 'synthetic-test-key',
                models: [
                  {
                    id: modelId,
                    name: 'Synthetic Lab Model',
                    input: ['text'],
                    reasoning: false,
                    contextWindow: 128_000,
                    maxTokens: 2_048,
                  },
                ],
              },
            },
          },
          null,
          2,
        ),
        'utf8',
      );
      resetModelRegistry();
      return modelsPath;
    },
    async close(): Promise<void> {
      const closeAll = (server as http.Server & { closeAllConnections?: () => void }).closeAllConnections;
      closeAll?.call(server);
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
