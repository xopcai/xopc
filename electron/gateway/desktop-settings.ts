import { readFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import { z } from 'zod';

import { writeTextAtomic } from '../../src/infra/write-file-atomic.js';

const cloudSchema = z.object({
  origin: z.string(),
  encryptedAccessToken: z.string(),
  encryptedRefreshToken: z.string(),
  accessTokenExpiresAt: z.number().int().positive().optional(),
  email: z.string().optional(),
  displayName: z.string().optional(),
});

const schema = z.object({
  uiPort: z.number().int().min(1).max(65535).optional(),
  mode: z.enum(['local', 'remote', 'cloud']),
  remote: z.object({
    origin: z.string(),
    encryptedCredential: z.string(),
    identity: z.object({ gatewayId: z.uuid(), publicKey: z.string() }).optional(),
  }).optional(),
  cloud: cloudSchema.optional(),
});
export type DesktopGatewaySettingsData = z.infer<typeof schema>;
export type DesktopCloudCredentials = {
  origin: string;
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt?: number;
  email?: string;
  displayName?: string;
};
export function normalizeGatewayOrigin(raw: string): string {
  const url = new URL(raw.trim());
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('Use an HTTPS Gateway address, or an HTTP loopback SSH tunnel');
  return url.origin;
}
export class DesktopGatewaySettings {
  constructor(private readonly path: string, private readonly encryption: { encrypt(value: string): Promise<Buffer>; decrypt(value: Buffer): Promise<string> }) {}
  async read(): Promise<DesktopGatewaySettingsData> {
    try { return schema.parse(JSON.parse(await readFile(this.path, 'utf8'))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { mode: 'local' }; throw error; }
  }
  async write(data: DesktopGatewaySettingsData): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeTextAtomic(this.path, JSON.stringify(schema.parse(data)), { mode: 0o600 });
  }
  async remote(data: DesktopGatewaySettingsData): Promise<{ origin: string; token: string }> {
    if (!data.remote) throw new Error('Configure the remote Gateway first');
    return { origin: normalizeGatewayOrigin(data.remote.origin), token: await this.encryption.decrypt(Buffer.from(data.remote.encryptedCredential, 'base64')) };
  }
  async configure(origin: string, credential?: string): Promise<DesktopGatewaySettingsData> {
    const current = await this.read();
    origin = normalizeGatewayOrigin(origin);
    const token = credential?.trim();
    if (token && (token.length > 8192 || /[\r\n]/.test(token))) throw new Error('Invalid Gateway credential');
    if (!token && current.remote?.origin !== origin) throw new Error('Enter the Gateway access token');
    return {
      uiPort: current.uiPort,
      mode: 'remote',
      ...(current.cloud ? { cloud: current.cloud } : {}),
      remote: {
        origin,
        encryptedCredential: token ? (await this.encryption.encrypt(token)).toString('base64') : current.remote!.encryptedCredential,
        ...(!token && current.remote?.origin === origin && current.remote.identity ? { identity: current.remote.identity } : {}),
      },
    };
  }
  async cloud(data: DesktopGatewaySettingsData): Promise<DesktopCloudCredentials> {
    if (!data.cloud) throw new Error('Sign in to XOPC Cloud first');
    return {
      origin: normalizeGatewayOrigin(data.cloud.origin),
      accessToken: await this.encryption.decrypt(Buffer.from(data.cloud.encryptedAccessToken, 'base64')),
      refreshToken: await this.encryption.decrypt(Buffer.from(data.cloud.encryptedRefreshToken, 'base64')),
      ...(data.cloud.accessTokenExpiresAt ? { accessTokenExpiresAt: data.cloud.accessTokenExpiresAt } : {}),
      ...(data.cloud.email ? { email: data.cloud.email } : {}),
      ...(data.cloud.displayName ? { displayName: data.cloud.displayName } : {}),
    };
  }
  async configureCloud(input: {
    origin: string;
    accessToken: string;
    refreshToken: string;
    accessTokenExpiresAt?: number;
    email?: string;
    displayName?: string;
  }): Promise<DesktopGatewaySettingsData> {
    const current = await this.read();
    const origin = normalizeGatewayOrigin(input.origin);
    return {
      uiPort: current.uiPort,
      mode: 'cloud',
      ...(current.remote ? { remote: current.remote } : {}),
      cloud: {
        origin,
        encryptedAccessToken: (await this.encryption.encrypt(input.accessToken)).toString('base64'),
        encryptedRefreshToken: (await this.encryption.encrypt(input.refreshToken)).toString('base64'),
        ...(input.accessTokenExpiresAt ? { accessTokenExpiresAt: input.accessTokenExpiresAt } : {}),
        ...(input.email ? { email: input.email } : {}),
        ...(input.displayName ? { displayName: input.displayName } : {}),
      },
    };
  }
  async clearCloud(nextMode: 'local' | 'remote' = 'local'): Promise<DesktopGatewaySettingsData> {
    const current = await this.read();
    return {
      uiPort: current.uiPort,
      mode: nextMode === 'remote' && current.remote ? 'remote' : 'local',
      ...(current.remote ? { remote: current.remote } : {}),
    };
  }
}
