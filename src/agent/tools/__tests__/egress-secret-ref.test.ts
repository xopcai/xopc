import { afterEach, describe, expect, it, vi } from 'vitest';

import { prepareSafeToolEnv } from '../../sandbox/sanitize-env-vars.js';
import { executeWithSecretProtection, isCloudEgressProxyActive } from '../executor.js';

describe('Cloud Cell L7 Egress Proxy secret-ref passthrough & proxy env preservation', () => {
  const originalCloudCell = process.env.XOPC_CLOUD_CELL;
  const originalHttpsProxy = process.env.HTTPS_PROXY;

  afterEach(() => {
    if (originalCloudCell === undefined) delete process.env.XOPC_CLOUD_CELL;
    else process.env.XOPC_CLOUD_CELL = originalCloudCell;
    if (originalHttpsProxy === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = originalHttpsProxy;
  });

  it('preserves proxy and CA trust vars while stripping platform/cloud secrets in prepareSafeToolEnv', () => {
    const safe = prepareSafeToolEnv({
      PATH: '/usr/bin',
      HOME: '/home/node',
      HTTP_PROXY: 'http://xopc-egress-proxy.internal:8080',
      HTTPS_PROXY: 'http://xopc-egress-proxy.internal:8080',
      NO_PROXY: 'localhost,127.0.0.1,::1,.internal',
      NODE_USE_ENV_PROXY: '1',
      NODE_EXTRA_CA_CERTS: '/etc/ssl/certs/xopc-egress-ca.pem',
      SSL_CERT_FILE: '/etc/ssl/certs/ca-certificates.crt',
      REQUESTS_CA_BUNDLE: '/etc/ssl/certs/ca-certificates.crt',
      PIP_CERT: '/etc/ssl/certs/ca-certificates.crt',
      XOPC_CLOUD_CONTROL_TOKEN: 'must-be-stripped',
      AWS_SECRET_ACCESS_KEY: 'must-be-stripped',
      OPENAI_API_KEY: 'must-be-stripped',
    });

    expect(safe.HTTP_PROXY).toBe('http://xopc-egress-proxy.internal:8080');
    expect(safe.HTTPS_PROXY).toBe('http://xopc-egress-proxy.internal:8080');
    expect(safe.NODE_USE_ENV_PROXY).toBe('1');
    expect(safe.NODE_EXTRA_CA_CERTS).toBe('/etc/ssl/certs/xopc-egress-ca.pem');
    expect(safe.SSL_CERT_FILE).toBe('/etc/ssl/certs/ca-certificates.crt');
    expect(safe.REQUESTS_CA_BUNDLE).toBe('/etc/ssl/certs/ca-certificates.crt');
    expect(safe.PIP_CERT).toBe('/etc/ssl/certs/ca-certificates.crt');
    expect(safe.XOPC_CLOUD_CONTROL_TOKEN).toBeUndefined();
    expect(safe.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(safe.OPENAI_API_KEY).toBeUndefined();
  });

  it('passes Vault-managed secret-ref through untouched in Cloud Egress Proxy mode', async () => {
    process.env.XOPC_CLOUD_CELL = 'true';
    process.env.HTTPS_PROXY = 'http://xopc-egress-proxy.internal:8080';
    expect(isCloudEgressProxyActive()).toBe(true);

    const vaultRef = 'secret-ref:0123456789abcdef0123456789abcdef';
    const consumeSecretRef = vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { code: 'not_found' }));

    let seenParams: Record<string, unknown> | undefined;
    await executeWithSecretProtection(
      'exec_command',
      { cmd: `curl -H "Authorization: Bearer ${vaultRef}" https://api.github.com/user` },
      undefined,
      async (resolvedParams) => {
        seenParams = resolvedParams;
        return { content: [{ type: 'text', text: 'ok' }], details: {} };
      },
      { consumeSecretRef, getSecretConversationId: () => 'conv-1' },
    );

    expect(seenParams?.cmd).toBe(`curl -H "Authorization: Bearer ${vaultRef}" https://api.github.com/user`);
  });

  it('still throws not_found for unknown secret-ref outside Cloud Egress Proxy mode', async () => {
    delete process.env.XOPC_CLOUD_CELL;
    delete process.env.HTTPS_PROXY;
    expect(isCloudEgressProxyActive()).toBe(false);

    const vaultRef = 'secret-ref:0123456789abcdef0123456789abcdef';
    const consumeSecretRef = vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { code: 'not_found' }));

    await expect(
      executeWithSecretProtection(
        'exec_command',
        { cmd: `curl -H "Authorization: Bearer ${vaultRef}" https://api.github.com/user` },
        undefined,
        async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
        { consumeSecretRef, getSecretConversationId: () => 'conv-1' },
      ),
    ).rejects.toThrow('not found');
  });
});
