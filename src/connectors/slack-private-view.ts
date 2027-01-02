import { randomBytes, randomUUID } from 'node:crypto';
import { request } from 'node:https';
import { z } from 'zod';

const page = z.object({
  items: z.array(z.object({
    author: z.string().max(256),
    text: z.string().max(40000),
    postedAt: z.string().datetime(),
    permalink: z.string().regex(/^https:\/\/[a-z0-9-]+\.slack\.com\/archives\/C[A-Z0-9]+\/p[0-9]+$/),
  }).strict()).max(20),
  hasMore: z.boolean(),
}).strict();
const failure = z.object({ error: z.object({ code: z.enum([
  'scope_required', 'distribution_restricted', 'policy_denied', 'invalid_access_token', 'rate_limited',
  'connection_not_found', 'reauth_required', 'revision_changed', 'attempt_expired', 'timeout', 'cancelled',
]) }) });

type PrivateChannel = {
  ca: Buffer;
  cert: Buffer;
  key: Buffer;
  port: number;
  accessToken: string;
  signal: AbortSignal;
};

// Only the controlled host may supply TLS material and the loopback tunnel port.
// Never pass this response through a tool, transcript, event bus or fetch cache.
export async function renderSlackPrivateView(channel: PrivateChannel, connectionId: string, query: string, expectedEpoch: number) {
  const signal = AbortSignal.any([channel.signal, AbortSignal.timeout(20000)]);
  async function exchange<T>(path: string, schema: z.ZodType<T>, data?: object): Promise<T> {
    signal.throwIfAborted();
    const reply = await new Promise<{ status: number; raw: unknown }>((resolve, reject) => {
      const fail = () => reject(new Error('private_view_unavailable'));
      const req = request({
        hostname: '127.0.0.1', port: channel.port, path: '/v1/private-views' + path,
        method: data ? 'POST' : 'GET', signal, agent: false, rejectUnauthorized: true,
        ca: channel.ca, cert: channel.cert, key: channel.key, minVersion: 'TLSv1.2',
        headers: { Authorization: 'Bearer ' + channel.accessToken, 'Content-Type': 'application/json' },
      }, res => {
        res.on('error', fail);
        if (!res.headers['cache-control']?.includes('no-store') || !res.headers['content-type']?.startsWith('application/json')) {
          res.destroy();
          return fail();
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 1048576) {
            res.destroy();
            return fail();
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode ?? 0, raw: JSON.parse(Buffer.concat(chunks).toString()) });
          } catch { fail(); }
        });
      });
      req.on('error', fail);
      req.end(data ? JSON.stringify(data) : undefined);
    });
    signal.throwIfAborted();
    if (reply.status !== (data && !path ? 201 : 200)) {
      const reason = failure.safeParse(reply.raw);
      throw new Error(reason.success ? reason.data.error.code : 'private_view_unavailable');
    }
    const parsed = schema.safeParse(reply.raw);
    if (!parsed.success) throw new Error('private_view_unavailable');
    return parsed.data;
  }
  if (!z.string().uuid().safeParse(connectionId).success || !query.trim() || query.length > 500) {
    throw new Error('invalid_input');
  }
  const { revision } = await exchange('/' + connectionId + '/revision', z.object({ revision: z.string().max(256) }));
  if (revision.split('.')[1] !== String(expectedEpoch)) throw new Error('revision_changed');
  const intent = {
    name: 'slack_search_messages', connectionId, revision, interactionId: randomUUID(),
    sessionNonce: randomBytes(32).toString('base64url'),
  };
  const { viewId } = await exchange('', z.object({ viewId: z.string().uuid(), expiresIn: z.literal(60) }), intent);
  return exchange('/' + viewId + '/render', page, { ...intent, arguments: { query } });
}
