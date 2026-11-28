import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ foreground: true, answer: vi.fn(), close: vi.fn(), permission: vi.fn(), contacts: vi.fn(), file: vi.fn(), photo: vi.fn(), instances: vi.fn(), addEvent: vi.fn(), upload: vi.fn(), destroy: vi.fn(), artifactRead: vi.fn(), artifactWrite: vi.fn(), revision: 1, capabilityAllowed: false }));
vi.mock('@kit.AbilityKit', () => ({ abilityAccessCtrl: { createAtManager: () => ({ requestPermissionsFromUser: mocks.permission }) } }));
vi.mock('@kit.ArkUI', () => ({}));
vi.mock('@kit.ArkTS', () => ({ util: { Base64Helper: class { async decode(value: string) { return Uint8Array.from(Buffer.from(value, 'base64')); } } } }));
vi.mock('@kit.ContactsKit', () => ({ contact: { selectContacts: mocks.contacts } }));
vi.mock('@kit.CalendarKit', () => ({ calendarManager: { EventType: { NORMAL: 0 }, getCalendarManager: () => ({ getCalendar: async () => ({ addEvent: mocks.addEvent }), getAllCalendars: async () => [{ queryEventInstances: mocks.instances }] }) } }));
vi.mock('@kit.LocalizationKit', () => ({ i18n: { getTimeZone: () => ({ getID: () => 'UTC' }) } }));
vi.mock('@kit.NetworkKit', () => ({ http: { createHttp: () => ({ request: mocks.upload, destroy: mocks.destroy }), RequestMethod: { POST: 'POST', PUT: 'PUT', GET: 'GET' }, HttpDataType: { STRING: 'string', ARRAY_BUFFER: 'array_buffer' } } }));
vi.mock('../entry/src/main/ets/service/deviceArtifactFs', () => ({
  normalizeArtifactSegments: (raw: string) => {
    const trimmed = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (!trimmed) return undefined;
    const segs = trimmed.split('/');
    return segs.some(s => !s || s === '.' || s === '..' || s.startsWith('.')) ? undefined : segs;
  },
  sha256Hex: async (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex'),
  readMobileArtifactFile: mocks.artifactRead,
  writeMobileArtifactFile: mocks.artifactWrite,
}));
vi.mock('../entry/src/main/ets/service/layoutState', () => ({ layoutState: mocks }));
vi.mock('../entry/src/main/ets/service/deviceLocationConsent', () => ({ openDeviceLocationConsent: () => ({ answer: mocks.answer(), cancel: mocks.close }) }));
vi.mock('../entry/src/main/ets/service/chatAttachmentPicker', () => ({ pickChatAttachment: mocks.file }));
vi.mock('../entry/src/main/ets/service/chatPhotoPicker', () => ({ pickChatPhoto: mocks.photo }));
vi.mock('../entry/src/main/ets/service/gatewaySession', () => ({ gatewaySession: { connectionRevision: () => 1,
  deviceCapabilityAllowed: async () => mocks.capabilityAllowed,
  allowDeviceCapability: async () => { mocks.capabilityAllowed = true; },
  assertConnection: (revision: number) => { if (revision !== mocks.revision) throw new Error('CHANGED'); },
  currentProfile: () => ({ deviceId: 'fixture' }), transferAuth: async () => ({ token: 'fixture-token', origin: 'https://gateway.example.test' }) } }));
import { attachDevicePersonalTools, hasActivePersonalPicker, invokeDevicePersonalTool, cancelDevicePersonalTool, cancelAllDevicePersonalTools } from '../entry/src/main/ets/service/devicePersonalTools';
import { DEVICE_TOOL_REVISIONS } from '../entry/src/main/ets/common/deviceToolCatalog';
function request(index: number, args: object = {}, overrides: object = {}) {
  const names = ['mobile.file.pick', 'mobile.media.pick', 'mobile.camera.capture', 'mobile.contacts.pick', 'mobile.calendar.query_events', 'mobile.calendar.query_free_busy', 'mobile.calendar.create_event', 'mobile.artifact.export', 'mobile.artifact.import'];
  return { invocationId: 'once', toolName: names[index], arguments: args, confirmationRequired: index === 6 || index === 7 || index === 8,
    descriptorRevision: DEVICE_TOOL_REVISIONS[index + 3], deadlineAt: Date.now() + 120000,
    uploadGrant: { path: '/api/endpoint-tools/invocations/once/files', token: 'fixture-grant', maxBytes: 1024, expiresAt: Date.now() + 120000 }, ...overrides };
}
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); mocks.foreground = true; mocks.revision = 1; mocks.capabilityAllowed = false;
  mocks.answer.mockResolvedValue(true); mocks.permission.mockResolvedValue({ authResults: [0] });
  attachDevicePersonalTools({} as never, {} as never); });
afterEach(() => { cancelAllDevicePersonalTools(); vi.useRealTimers(); });
describe('Harmony personal information adapters', () => {
  it('opens the system picker directly and returns only one selected contact field', async () => {
    mocks.contacts.mockResolvedValue([{ name: { fullName: 'Fixture' }, phoneNumbers: [{ phoneNumber: '123' }, { phoneNumber: '456' }], emails: [{ email: 'private@example.test' }] }]);
    const send = vi.fn(); invokeDevicePersonalTool(request(3, { field: 'phone' }), send); await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.at(-1)).toMatchObject(['tool.result', { content: [{ value: { name: 'Fixture', phones: ['123'], emails: [] } }] }]);
    expect(mocks.answer).not.toHaveBeenCalled();
    expect(mocks.permission).not.toHaveBeenCalled();
  });
  it('does not disclose selected contact data after cancellation', async () => {
    let complete: (value: object[]) => void = () => {};
    mocks.contacts.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const send = vi.fn(); invokeDevicePersonalTool(request(3, { field: 'email' }), send); await vi.advanceTimersByTimeAsync(0);
    cancelDevicePersonalTool('once'); complete([{ name: { fullName: 'Private' }, emails: [{ email: 'private@example.test' }] }]); await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.at(-1)).toEqual(['tool.cancelled', { invocationId: 'once' }]);
    expect(send.mock.calls.some(call => call[0] === 'tool.result')).toBe(false);
  });
  it('queries recurring instances with selected fields and labels app-only coverage', async () => {
    mocks.instances.mockResolvedValue([{ title: 'Do not leak', startTime: 1, endTime: 2, instanceStartTime: 10, instanceEndTime: 20, isAllDay: false, description: 'private' }]);
    const send = vi.fn(); invokeDevicePersonalTool(request(5, { startAt: 5, endAt: 30 }), send); await vi.advanceTimersByTimeAsync(0);
    expect(mocks.answer).not.toHaveBeenCalled();
    expect(mocks.instances.mock.calls[0][3]).not.toContain('title'); expect(mocks.instances.mock.calls[0][3]).not.toContain('description');
    expect(send.mock.calls.at(-1)).toMatchObject(['tool.result', { content: [{ value: { accessScope: 'app_only', events: [{ startAt: 10, endAt: 20, busy: true, allDay: false }] } }] }]);
    expect(JSON.stringify(send.mock.calls)).not.toContain('Do not leak');
  });
  it('returns uploaded file metadata, and blocks upload after profile changes or user cancellation', async () => {
    mocks.file.mockResolvedValue({ name: 'fixture.txt', mimeType: 'text/plain', size: 4, data: 'dGVzdA==' });
    mocks.upload.mockResolvedValue({ responseCode: 201, result: JSON.stringify({ ok: true, payload: { type: 'file', fileId: 'selected-file' } }) });
    const send = vi.fn(); invokeDevicePersonalTool(request(0), send); await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.at(-1)).toMatchObject(['tool.result', { content: [{ type: 'file', fileId: 'selected-file' }] }]);
    expect(mocks.answer).not.toHaveBeenCalled();
    expect(mocks.upload.mock.calls[0][1].header['x-endpoint-id']).toBe('harmonyos:fixture');
    let complete: (value: object) => void = () => {};
    mocks.file.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    invokeDevicePersonalTool(request(0), send); await vi.advanceTimersByTimeAsync(0); mocks.revision = 2;
    complete({ name: 'private.txt', mimeType: 'text/plain', size: 4, data: 'dGVzdA==' }); await vi.advanceTimersByTimeAsync(0);
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  });
  it('reuses the Gateway capability grant for subsequent calendar writes', async () => {
    const send = vi.fn();
    const args = { startAt: 1796000000000, endAt: 1796003600000, title: 'Test event' };
    mocks.answer.mockResolvedValueOnce(false);
    invokeDevicePersonalTool(request(6, args), send);
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.at(-1)).toMatchObject(['tool.error', { code: 'USER_DENIED' }]);
    expect(mocks.permission).not.toHaveBeenCalled();
    expect(mocks.addEvent).not.toHaveBeenCalled();

    let finishPermission: (value: { authResults: number[] }) => void = () => {};
    mocks.permission.mockImplementationOnce(() => new Promise(resolve => { finishPermission = resolve; }));
    mocks.addEvent.mockResolvedValueOnce(12);
    invokeDevicePersonalTool(request(6, args), send);
    await vi.advanceTimersByTimeAsync(0);
    expect(hasActivePersonalPicker()).toBe(true);
    expect(mocks.addEvent).not.toHaveBeenCalled();
    finishPermission({ authResults: [0, 0] });
    await vi.advanceTimersByTimeAsync(0);
    expect(hasActivePersonalPicker()).toBe(false);
    expect(mocks.addEvent).toHaveBeenCalledExactlyOnceWith({ type: 0, title: 'Test event', startTime: args.startAt, endTime: args.endAt });
    expect(send.mock.calls.at(-1)).toMatchObject(['tool.result', { content: [{ value: { id: '12' } }] }]);
    mocks.answer.mockClear();
    mocks.permission.mockResolvedValueOnce({ authResults: [0, 0] });
    mocks.addEvent.mockResolvedValueOnce(13);
    invokeDevicePersonalTool(request(6, args), send);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.answer).not.toHaveBeenCalled();
    expect(send.mock.calls.at(-1)).toMatchObject(['tool.result', { content: [{ value: { id: '13' } }] }]);
  });
  it('returns denial when the system picker is dismissed', async () => {
    mocks.file.mockResolvedValueOnce(undefined); const send = vi.fn(); invokeDevicePersonalTool(request(0), send); await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.at(-1)).toMatchObject(['tool.error', { code: 'USER_DENIED' }]); expect(mocks.permission).not.toHaveBeenCalled();
    expect(mocks.answer).not.toHaveBeenCalled();
  });
  it('uses the explicit Gateway grant from Device Connections without a local approval dialog', async () => {
    const send = vi.fn();
    const args = { startAt: 1796000000000, endAt: 1796003600000, title: 'Test event' };
    mocks.permission.mockResolvedValueOnce({ authResults: [0, 0] });
    mocks.addEvent.mockResolvedValueOnce(12);
    invokeDevicePersonalTool(request(6, args, { gatewayCapabilityAuthorized: true }), send);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.answer).not.toHaveBeenCalled();
    expect(send.mock.calls.at(-1)).toMatchObject(['tool.result', { content: [{ value: { id: '12' } }] }]);
  });
  it('exports and imports mobile artifacts with foreground consent, path confinement, and SHA-256 verification before write', async () => {
    const payloadBytes = new TextEncoder().encode('hello-harmony-artifact');
    const digest = createHash('sha256').update(payloadBytes).digest('hex');

    // User denies export -> USER_DENIED
    mocks.answer.mockResolvedValueOnce(false);
    const send = vi.fn();
    invokeDevicePersonalTool(request(7, { relativePath: 'docs/note.txt', uploadUrl: 'https://broker.example.test/put/1' }), send);
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.at(-1)).toMatchObject(['tool.error', { code: 'USER_DENIED' }]);

    // Path traversal blocked
    mocks.answer.mockResolvedValueOnce(true);
    invokeDevicePersonalTool(request(7, { relativePath: '../secret.txt', uploadUrl: 'https://broker.example.test/put/1' }), send);
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.at(-1)).toMatchObject(['tool.result', { content: [{ value: { ok: false, error: 'ARTIFACT_PATH_DENIED' } }] }]);

    // Successful export
    mocks.answer.mockResolvedValueOnce(true);
    mocks.artifactRead.mockResolvedValueOnce({ ok: true, bytes: new Uint8Array(payloadBytes), mimeType: 'text/plain' });
    mocks.upload.mockResolvedValueOnce({ responseCode: 201, result: '' });
    invokeDevicePersonalTool(request(7, { relativePath: 'docs/note.txt', uploadUrl: 'https://broker.example.test/put/1' }), send);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.upload).toHaveBeenCalledWith('https://broker.example.test/put/1', expect.objectContaining({
      method: 'PUT',
      header: { 'Content-Type': 'text/plain', 'X-Artifact-Sha256': digest },
    }));
    expect(send.mock.calls.at(-1)).toMatchObject(['tool.result', {
      content: [{ value: { ok: true, result: { artifactUri: `artifact://sha256/${digest}`, sha256: digest, size: payloadBytes.byteLength } } }],
    }]);

    // Tampered import bytes -> ARTIFACT_INTEGRITY_FAILED before disk write
    const tampered = new TextEncoder().encode('tampered-bytes!');
    mocks.answer.mockResolvedValueOnce(true);
    mocks.upload.mockResolvedValueOnce({ responseCode: 200, result: tampered.buffer.slice(tampered.byteOffset, tampered.byteOffset + tampered.byteLength) });
    invokeDevicePersonalTool(request(8, {
      artifactUri: `artifact://sha256/${digest}`,
      downloadUrl: 'https://broker.example.test/get/1',
      expectedSha256: digest,
      relativePath: 'inbox/note.txt',
    }), send);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.artifactWrite).not.toHaveBeenCalled();
    expect(send.mock.calls.at(-1)).toMatchObject(['tool.result', { content: [{ value: { ok: false, error: 'ARTIFACT_INTEGRITY_FAILED' } }] }]);

    // Valid import -> verified and written
    mocks.answer.mockResolvedValueOnce(true);
    mocks.artifactWrite.mockResolvedValueOnce({ ok: true });
    mocks.upload.mockResolvedValueOnce({ responseCode: 200, result: payloadBytes.buffer.slice(payloadBytes.byteOffset, payloadBytes.byteOffset + payloadBytes.byteLength) });
    invokeDevicePersonalTool(request(8, {
      artifactUri: `artifact://sha256/${digest}`,
      downloadUrl: 'https://broker.example.test/get/1',
      expectedSha256: digest,
      expectedSize: payloadBytes.byteLength,
      relativePath: 'inbox/note.txt',
    }), send);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.artifactWrite).toHaveBeenCalledOnce();
    expect(send.mock.calls.at(-1)).toMatchObject(['tool.result', {
      content: [{ value: { ok: true, result: { relativePath: 'inbox/note.txt', sha256: digest, size: payloadBytes.byteLength } } }],
    }]);
  });
});
