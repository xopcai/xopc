// @vitest-environment jsdom
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';

import { useGatewayStore } from '@/stores/gateway-store';
import {
  clearPendingSessionCommand, confirmSessionCommand, readPendingSessionCommand, readSessionTranscript,
  rememberSessionTranscript, savePendingSessionCommand, type PendingSessionCommand,
} from '../session/local-session-drafts';

vi.stubGlobal('indexedDB', new IDBFactory());
const command = (clientMessageId: string): PendingSessionCommand => ({
  kind: 'append', clientMessageId, expectedTranscriptId: 'transcript', configVersion: 1,
  delivery: 'next', input: { content: 'follow-up' },
});
describe('pending command acknowledgement', () => {
  it('cannot erase a newer window submission when an older receipt arrives late', async () => {
    useGatewayStore.setState({ conversationId: 'receipt-cas-test' });
    await savePendingSessionCommand('conversation', command('old'));
    await clearPendingSessionCommand('conversation', 'old');
    await savePendingSessionCommand('conversation', command('new'));
    await clearPendingSessionCommand('conversation', 'old');
    expect(await readPendingSessionCommand('conversation')).toEqual(command('new'));
    await clearPendingSessionCommand('conversation', 'new');
    expect(await readPendingSessionCommand('conversation')).toBeUndefined();
  });
});

describe('history transcript identity', () => {
  it('serializes immediate sends behind a pending history write', async () => {
    useGatewayStore.setState({ conversationId: 'pending-write' });
    await rememberSessionTranscript('chat', 'previous');
    const write = rememberSessionTranscript('chat', 'current');
    expect(await readSessionTranscript('chat')).toBe('current');
    await write;
  });

  it('keeps a failed refresh scoped until a new receipt supersedes it', async () => {
    useGatewayStore.setState({ conversationId: 'failed-write' });
    await rememberSessionTranscript('chat', 'previous');
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
      throw new Error('Storage full');
    });
    try {
      await expect(rememberSessionTranscript('chat', 'current')).rejects.toThrow('Storage full');
    } finally {
      put.mockRestore();
    }
    expect(await readSessionTranscript('chat')).toBe('current');
    useGatewayStore.setState({ conversationId: 'other-user' });
    expect(await readSessionTranscript('chat')).toBeUndefined();
    useGatewayStore.setState({ conversationId: 'failed-write' });
    await confirmSessionCommand('chat', 'reset');
    expect(await readSessionTranscript('chat')).toBe('reset');
  });
});
