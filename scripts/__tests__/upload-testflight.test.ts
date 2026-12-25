import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { uploadTestFlight } from '../upload-testflight.mjs';

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const env = {
  APP_STORE_CONNECT_API_KEY: 'test-key',
  APP_STORE_CONNECT_API_ISSUER: 'test-issuer',
  APP_STORE_CONNECT_PRIVATE_KEY_BASE64: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
};
const identity = { version: '0.0.235', buildNumber: '1000.89.1' };
const ipa = Buffer.from('abcdefgh');

function simulateApple({ existingState, brokenRanges = false }: { existingState?: string; brokenRanges?: boolean } = {}) {
  const requests: string[] = [];
  const parts: string[] = [];
  const upload = { id: 'upload-1', attributes: { state: { state: existingState ?? 'AWAITING_UPLOAD' } } };
  const fetchImpl = vi.fn(async (input: URL | string | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? 'GET';
    const route = `${method} ${url.pathname}`;
    requests.push(route);
    switch (route) {
      case 'GET /v1/apps':
        expect(url.searchParams.get('filter[bundleId]')).toBe('ai.xopc.xopc');
        return Response.json({ data: [{ id: 'app-1' }] });
      case 'GET /v1/builds':
        return Response.json({ data: [] });
      case 'GET /v1/apps/app-1/buildUploads':
        expect(url.searchParams.get('filter[cfBundleVersion]')).toBe(identity.buildNumber);
        return Response.json({ data: existingState ? [upload] : [] });
      case 'POST /v1/buildUploads':
        return Response.json({ data: upload });
      case 'GET /v1/buildUploads/upload-1/buildUploadFiles':
        return Response.json({ data: [] });
      case 'POST /v1/buildUploadFiles':
        return Response.json({
          data: {
            id: 'file-1',
            attributes: {
              assetDeliveryState: { state: 'AWAITING_UPLOAD' },
              uploadOperations: [4, brokenRanges ? 1 : 0].map((offset) => ({
                offset, length: 4, method: 'PUT',
                url: `https://upload.example/part/${offset}`,
                requestHeaders: [{ name: 'content-type', value: 'application/octet-stream' }],
              })),
            },
          },
        });
      case 'PUT /part/0':
      case 'PUT /part/4':
        expect(new Headers(init?.headers).has('authorization')).toBe(false);
        parts.push(Buffer.from(init?.body as Uint8Array).toString());
        return new Response(null, { status: 200 });
      case 'PATCH /v1/buildUploadFiles/file-1':
        expect(JSON.parse(String(init?.body)).data.attributes).toEqual({ uploaded: true });
        return Response.json({ data: { id: 'file-1' } });
      case 'GET /v1/buildUploads/upload-1':
        return Response.json({ data: { ...upload, attributes: { state: { state: 'PROCESSING' } } } });
      default:
        throw new Error(`Unexpected request ${route}`);
    }
  });
  return { fetchImpl, requests, parts };
}

describe('TestFlight IPA upload', () => {
  it('sends the requested byte ranges and waits for the Apple receipt after committing', async () => {
    const { fetchImpl, requests, parts } = simulateApple({ existingState: 'AWAITING_UPLOAD' });
    const result = await uploadTestFlight(ipa, identity, { env, fetchImpl, wait: async () => {} });
    expect(parts).toEqual(['abcd', 'efgh']);
    expect(requests).not.toContain('POST /v1/buildUploads');
    expect(requests.slice(-2)).toEqual(['PATCH /v1/buildUploadFiles/file-1', 'GET /v1/buildUploads/upload-1']);
    expect(result).toMatchObject({ buildUploadId: 'upload-1', uploadState: 'PROCESSING' });
  });

  it('recognizes an accepted upload before the corresponding build becomes visible', async () => {
    const { fetchImpl, requests } = simulateApple({ existingState: 'PROCESSING' });
    await expect(uploadTestFlight(ipa, identity, { env, fetchImpl })).resolves.toMatchObject({
      buildUploadId: 'upload-1',
    });
    expect(requests.every((request) => request.startsWith('GET '))).toBe(true);
  });

  it('rejects inconsistent byte ranges before transferring or committing the IPA', async () => {
    const { fetchImpl, requests } = simulateApple({ brokenRanges: true });
    await expect(uploadTestFlight(ipa, identity, { env, fetchImpl })).rejects.toThrow('invalid IPA upload instructions');
    expect(requests.some((request) => /^(PUT|PATCH) /.test(request))).toBe(false);
  });
});
