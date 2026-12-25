import { expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ select: vi.fn(), open: vi.fn(), auth: vi.fn(), assert: vi.fn(), http: vi.fn(), request: vi.fn(), stat: vi.fn(), read: vi.fn(), close: vi.fn() }));
vi.mock('@kit.ArkTS', () => ({ util: { Base64Helper: class {
  encodeToStringSync(bytes: Uint8Array) { return Buffer.from(bytes).toString('base64'); }
} } }));
vi.mock('../entry/src/main/ets/service/deviceCrypto.ets', () => ({ XopcDeviceCrypto: class {
  uuid() { return 'id'; }
  async digest() { return 'digest'; }
} }));
vi.mock('@kit.AbilityKit', () => ({}));
vi.mock('@kit.NetworkKit', () => ({ http: { createHttp: mocks.http } }));
vi.mock('@kit.CoreFileKit', () => ({ fileIo: { OpenMode: { READ_ONLY: 0 }, open: mocks.open, stat: mocks.stat, read: mocks.read, close: mocks.close }, picker: {
  DocumentSelectOptions: class {}, DocumentViewPicker: class { select = mocks.select; },
}, fileUri: { FileUri: class { name = 'data.bin'; } } }));
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({ gatewaySession: {
  connectionRevision: () => 7, assertConnection: mocks.assert, transferAuth: mocks.auth, request: mocks.request,
} }));
vi.mock('../entry/src/main/ets/service/transport.ets', () => ({ XopcHttpError: class extends Error {} }));
import { XopcFileTransfer } from '../entry/src/main/ets/service/fileTransfer.ets';
it('does not upload a file selected for a previous Gateway after switching', async () => {
  mocks.select.mockResolvedValue(['file://old-selection']);
  mocks.assert.mockImplementation(() => { throw new Error('OPERATION_CANCELLED'); });
  await expect(new XopcFileTransfer().upload({} as never, 'old-space', '/')).rejects.toThrow('OPERATION_CANCELLED');
  expect(mocks.open).not.toHaveBeenCalled(); expect(mocks.auth).not.toHaveBeenCalled(); expect(mocks.http).not.toHaveBeenCalled();
});

it('continues at the acknowledged offset after a lost upload response', async () => {
  vi.useFakeTimers();
  try {
    mocks.assert.mockReset();
    mocks.select.mockResolvedValue(['file://data.bin']);
    mocks.open.mockResolvedValue({ fd: 0 });
    mocks.stat.mockResolvedValue({ size: 262145 });
    mocks.read.mockResolvedValue(262145);
    mocks.request.mockResolvedValueOnce('{"offset":262144}')
      .mockRejectedValueOnce(new Error('NO_VERIFIED_ROUTE'))
      .mockResolvedValueOnce(JSON.stringify({ offset: 262145, resource: {
        id: 'file', spaceId: 'space', kind: 'file', size: 262145, relativePath: 'data.bin',
      } }));
    const upload = new XopcFileTransfer().upload({} as never, 'space', '');
    await vi.advanceTimersByTimeAsync(600);
    expect((await upload)?.id).toBe('file');
    expect(mocks.request.mock.calls.map(args => JSON.parse(args[2]).offset)).toEqual([0, 262144, 262144]);
  } finally { vi.useRealTimers(); }
});
