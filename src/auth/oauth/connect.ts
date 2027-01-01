import { createHash, randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

import { resolveCredentialsDir } from '../../config/paths.js';
import { writeTextAtomic } from '../../infra/write-file-atomic.js';
import type { discoverConnect } from '../../platform/resolution.js';
import { withOAuthProviderLock } from '../oauth-provider-lock.js';

const scope = 'connectors:read connectors:manage connectors:execute offline_access';
const credentials = z.object({
  access_token: z.string().min(1), refresh_token: z.string().min(1), expires_in: z.number().positive(),
  scope: z.string().refine(value => scope.split(' ').every(item => value.split(' ').includes(item))),
});
const saved = credentials.extend({ expiresAt: z.number(), grant: z.string() });
const devices = new Map<string, { code: string; url: string; expires: number; interval: number; next: number }>();

export function browserLink(value: string, issuer: string, path: string) {
  const url = new URL(value);
  if (url.origin !== new URL(issuer).origin || url.pathname !== path || url.username || url.password || url.hash) {
    throw new Error('Untrusted Connect authorization URL');
  }
  return url.href;
}

export class ConnectOAuth {
  readonly backendId: string;
  private readonly file: string;
  constructor(readonly endpoint: Awaited<ReturnType<typeof discoverConnect>>, workspace: string | undefined, readonly signal: AbortSignal) {
    this.backendId = createHash('sha256').update(JSON.stringify([endpoint, workspace, 'local-owner'])).digest('hex');
    this.file = join(resolveCredentialsDir(), 'connect', this.backendId + '.json');
  }

  private async post(path: string, params: Record<string, string>) {
    const response = await fetch(this.endpoint.issuer + '/oauth/' + path, {
      method: 'POST', redirect: 'error', signal: this.signal,
      body: new URLSearchParams({ client_id: 'xopc-native', resource: this.endpoint.resource, ...params }),
    });
    const body = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok && !['authorization_pending','slow_down','invalid_grant','access_denied','expired_token'].includes(String(body?.error))) {
      throw new Error('Connect authorization service unavailable');
    }
    return body ?? {};
  }

  async start() {
    const result = await this.post('device_authorization', { scope, client_type: 'web', device_name: 'XOPC Connect' });
    const device = z.object({ device_code: z.string().min(1), verification_uri_complete: z.string(),
      interval: z.number().positive().default(5), expires_in: z.number().positive() }).safeParse(result);
    if (!device.success) throw new Error('Invalid Connect device authorization');
    const id = randomUUID();
    const url = browserLink(device.data.verification_uri_complete, this.endpoint.issuer, '/oauth/device');
    const expiresAt = Date.now() + device.data.expires_in * 1000;
    devices.set(this.backendId + id, { url, code: device.data.device_code, expires: expiresAt,
      interval: device.data.interval * 1000, next: Date.now() + device.data.interval * 1000 });
    setTimeout(() => devices.delete(this.backendId + id), device.data.expires_in * 1000).unref();
    return { attempt: { id, expiresAt }, url };
  }

  cancel(id: string) { devices.delete(this.backendId + id); }
  reopen(id: string) { return devices.get(this.backendId + id)?.url; }

  private async save(result: unknown, grant: string) {
    const parsed = credentials.safeParse(result);
    if (!parsed.success) throw new Error('Invalid Connect grant');
    this.signal.throwIfAborted();
    const token = { ...parsed.data, grant, expiresAt: Date.now() + parsed.data.expires_in * 1000 };
    await writeTextAtomic(this.file, JSON.stringify(token), { ensureDirMode: 0o700 });
    return token;
  }

  async poll(id: string) {
    const device = devices.get(this.backendId + id);
    if (!device || device.expires <= Date.now()) return 'expired';
    if (device.next > Date.now()) return 'pending';
    device.next = Date.now() + device.interval;
    const result = await this.post('token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: device.code });
    if (result.error === 'slow_down') {
      device.interval += 5000;
      device.next = Date.now() + device.interval;
    }
    if (result.error === 'authorization_pending' || result.error === 'slow_down') return 'pending';
    this.cancel(id);
    if (result.error) return 'expired';
    await withOAuthProviderLock(this.backendId, () => this.save(result, id));
    return 'connected';
  }

  async token(rejectedAccess?: string) {
    return withOAuthProviderLock(this.backendId, async () => {
      const raw = await readFile(this.file, 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!raw) return;
      const resultToken = saved.safeParse(JSON.parse(raw));
      if (!resultToken.success) throw new Error('Invalid saved Connect grant');
      const token = resultToken.data;
      if (token.access_token !== rejectedAccess && token.expiresAt > Date.now() + 30_000) return token;
      const result = await this.post('token', { grant_type: 'refresh_token', refresh_token: token.refresh_token });
      if (result.error === 'invalid_grant') {
        await rm(this.file, { force: true });
        return;
      }
      return this.save(result, token.grant);
    });
  }
}
