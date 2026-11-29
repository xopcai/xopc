import { describe, expect, it } from 'vitest';

import { discoverCloudCompanionTarget } from '../gateway/cloud-companion-discovery.js';

describe('Electron Cloud Companion Platform Discovery (/.well-known/xopc-platform)', () => {
  it('resolves Brain Gateway origin, managedRuntime capability, and local saved XOPC Cloud token status', async () => {
    const mockFetch: typeof fetch = async (input) => {
      expect(String(input)).toBe('https://console.xopc.ai/.well-known/xopc-platform');
      return new Response(
        JSON.stringify({
          schemaVersion: '1',
          platformId: 'xopc-cloud',
          displayName: 'XOPC Cloud',
          deploymentMode: 'cloud',
          region: 'ap-east-1',
          endpoints: {
            authorizationServer: 'https://console.xopc.ai',
            controlApi: 'https://console.xopc.ai/api/v1',
            modelApi: 'https://router.xopc.ai/v1',
            storeApi: 'https://store.xopc.ai/api/v1',
            agentApi: 'https://brain.xopc.ai/api/v1/brain',
            realtime: 'wss://brain.xopc.ai/api/v1/brain/ws/endpoints',
          },
          capabilities: {
            models: true,
            connectors: true,
            tunnels: true,
            shares: true,
            managedRuntime: true,
            runtimeFleet: true,
            traceUpload: false,
            a2a: false,
          },
          protocols: {
            xopc: { min: '1', max: '1' },
            mcp: ['2025-11-25'],
            a2a: [],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const discovered = await discoverCloudCompanionTarget({
      platformUrl: 'https://console.xopc.ai',
      fetchImpl: mockFetch,
      resolveSavedCloudToken: async () => 'oauth_jwt_token_123',
    });

    expect(discovered).toEqual({
      platformUrl: 'https://console.xopc.ai',
      platformId: 'xopc-cloud',
      displayName: 'XOPC Cloud',
      region: 'ap-east-1',
      deploymentMode: 'cloud',
      managedRuntime: true,
      brainOrigin: 'https://brain.xopc.ai',
      consoleLoginUrl: 'https://console.xopc.ai/access/models',
      hasSavedCloudToken: true,
    });
  });

  it('rejects non-HTTPS non-loopback platform URLs fail-closed', async () => {
    await expect(
      discoverCloudCompanionTarget({
        platformUrl: 'http://insecure.example.com',
      }),
    ).rejects.toThrow('HTTPS');
  });
});
