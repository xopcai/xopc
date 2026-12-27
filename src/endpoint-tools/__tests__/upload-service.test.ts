import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';

import { EndpointUploadService } from '../upload-service.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('EndpointUploadService', () => {
  it('bounds concurrent decodes and rechecks revoked grants after decoding', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-endpoint-upload-')); roots.push(root);
    const service = new EndpointUploadService(root);
    try {
      const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).png().toBuffer();
      const inputs = ['a', 'b', 'c'].map(invocationId => ({ invocationId, endpointId: 'desktop',
        token: service.createGrant(invocationId, 'desktop', Date.now(), 'ephemeral-frame').token,
        name: 'frame.png', mimeType: 'image/png', bytes }));
      const first = service.uploadValidated(inputs[0]).catch(error => error);
      const second = service.uploadValidated(inputs[1]);
      const duplicate = service.uploadValidated(inputs[0]).catch(error => error);
      const third = service.uploadValidated(inputs[2]).catch(error => error);
      service.abort('a');
      expect(await duplicate).toMatchObject({ code: 'UPLOAD_BUSY' });
      expect(await third).toMatchObject({ code: 'UPLOAD_BUSY' });
      expect(await first).toMatchObject({ code: 'INVALID_UPLOAD_GRANT' });
      const file = await second;
      service.abort('b');
      expect(service.takeEphemeralFrame(file.fileId, 'b')).toBeUndefined();
    } finally { service.close(); }
  });
  it('accepts grant-bound files and rejects forged result descriptors', () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-endpoint-upload-'));
    roots.push(root);
    const service = new EndpointUploadService(root);
    const grant = service.createGrant('invocation-1', 'endpoint-1', 1_000);
    const file = service.upload({
      invocationId: 'invocation-1',
      endpointId: 'endpoint-1',
      token: grant.token,
      name: 'result.txt',
      mimeType: 'text/plain',
      bytes: new TextEncoder().encode('result'),
      now: 1_001,
    });
    expect(() => service.validateAndClose('invocation-1', [{
      type: 'file',
      fileId: file.fileId,
      name: file.name,
      mimeType: file.mimeType,
      size: file.size,
      sha256: '0'.repeat(64),
    }])).toThrow('not valid');
  });

  it('closes a grant after a valid result', () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-endpoint-upload-'));
    roots.push(root);
    const service = new EndpointUploadService(root);
    const grant = service.createGrant('invocation-2', 'endpoint-1');
    const file = service.upload({
      invocationId: 'invocation-2', token: grant.token, name: 'a.txt',
      endpointId: 'endpoint-1',
      mimeType: 'text/plain', bytes: new TextEncoder().encode('a'),
    });
    service.validateAndClose('invocation-2', [{
      type: 'file', fileId: file.fileId, name: file.name, mimeType: file.mimeType,
      size: file.size, sha256: file.sha256,
    }]);
    expect(() => service.upload({
      invocationId: 'invocation-2', token: grant.token, name: 'b.txt',
      endpointId: 'endpoint-1',
      mimeType: 'text/plain', bytes: new TextEncoder().encode('b'),
    })).toThrow('invalid');
  });

  it('scopes getScopedFile to matching conversation/transcript and excludes ephemeral frames', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-endpoint-upload-'));
    roots.push(root);
    const service = new EndpointUploadService(root);
    try {
      const scope = { conversationId: 'conv-a', transcriptId: 'tr-1', actorPrincipalId: 'dev-1' };
      const grant = service.createGrant('inv-photo', 'android:dev-1', Date.now(), 'private', 'dev-1', scope);
      const jpeg = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } }).jpeg().toBuffer();
      const uploaded = await service.uploadValidated({
        invocationId: 'inv-photo',
        endpointId: 'android:dev-1',
        token: grant.token,
        name: 'photo.jpg',
        mimeType: 'image/jpeg',
        bytes: jpeg,
      });
      service.validateAndClose('inv-photo', [{
        type: 'file', fileId: uploaded.fileId, name: uploaded.name,
        mimeType: uploaded.mimeType, size: uploaded.size, sha256: uploaded.sha256,
      }]);

      expect(service.getScopedFile(uploaded.fileId, { conversationId: 'conv-a', transcriptId: 'tr-1' })?.fileId).toBe(uploaded.fileId);
      expect(service.getScopedFile(uploaded.fileId, { conversationId: 'conv-b', transcriptId: 'tr-1' })).toBeUndefined();
      expect(service.getScopedFile(uploaded.fileId, { conversationId: 'conv-a', transcriptId: 'tr-2' })).toBeUndefined();
      rmSync(uploaded.path, { force: true });
      expect(service.readFile(uploaded.fileId)).toBeUndefined();

      const frameGrant = service.createGrant('inv-frame', 'desktop:1', Date.now(), 'ephemeral-frame', 'dev-2', scope);
      const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'blue' } }).png().toBuffer();
      const frame = await service.uploadValidated({
        invocationId: 'inv-frame',
        endpointId: 'desktop:1',
        token: frameGrant.token,
        name: 'frame.png',
        mimeType: 'image/png',
        bytes: png,
      });
      service.validateAndClose('inv-frame', [{
        type: 'file', fileId: frame.fileId, name: frame.name,
        mimeType: frame.mimeType, size: frame.size, sha256: frame.sha256,
      }]);
      expect(service.getScopedFile(frame.fileId, { conversationId: 'conv-a', transcriptId: 'tr-1' })).toBeUndefined();
    } finally {
      service.close();
    }
  });
});
