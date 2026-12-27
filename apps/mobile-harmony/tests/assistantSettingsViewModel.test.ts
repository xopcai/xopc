import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  return { request: vi.fn(), connectionRevision: vi.fn(), assertConnection: vi.fn() };
});
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({ gatewaySession: mocks }));
vi.mock('@kit.NetworkKit', () => ({ http: {} }));
import { XopcHttpError } from '../entry/src/main/ets/service/transport.ets';
import { XopcAssistantSettingsViewModel } from '../entry/src/main/ets/viewmodel/assistantSettingsViewModel.ets';
import { XOPC_HIGGS_REALTIME_REF, type XopcAssistantRecord, type XopcBosonVoiceSettings } from '../entry/src/main/ets/model/assistant.ets';

const record: XopcAssistantRecord = {
  agentId: 'assistant',
  conversationId: 'fixed',
  state: 'ready',
  displayName: 'Ada',
  appearance: 'loopi',
  errorMessage: null,
  revision: 7,
  voiceCallPreferences: { naturalModel: 'xopc-cloud/omni-fast', higgsVoice: 'chloe' },
  messageReactionsEnabled: true,
};

const bosonSettings: XopcBosonVoiceSettings = {
  credentialSource: 'credential',
  defaultForNatural: false,
  voice: 'default',
  legacyModel: 'xopc-cloud/omni-fast',
  legacyModelLabel: 'Omni Fast',
  naturalModels: [
    { id: 'xopc-cloud/omni-fast', name: 'Omni Fast', tools: true },
    { id: 'xopc-cloud/omni-chat', name: 'Omni Chat', tools: false },
  ],
};

describe('Assistant settings on HarmonyOS', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.connectionRevision.mockReturnValue(1);
    mocks.request.mockImplementation(async (path: string) => {
      if (path === '/api/assistant') return JSON.stringify({ ok: true, payload: record });
      if (path === '/api/voice/boson') return JSON.stringify({ ok: true, payload: bosonSettings });
      return JSON.stringify({ ok: true, payload: record });
    });
  });

  it('loads assistant profile and /api/voice/boson without calling legacy voice endpoints', async () => {
    const model = new XopcAssistantSettingsViewModel();
    await model.load(record);
    expect(model.bosonSettings).toEqual(bosonSettings);
    expect(mocks.request.mock.calls.map(([path]) => path)).toEqual(['/api/assistant', '/api/voice/boson']);
    expect(mocks.request.mock.calls.some(([path]) => path.includes('tts-voices') || path.includes('/realtime/status'))).toBe(false);
  });

  it('sends strict profile PATCH payload without legacy fields', async () => {
    const model = new XopcAssistantSettingsViewModel();
    await model.load(record);
    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: { ...record, revision: 8, displayName: 'Nova' },
    }));
    await model.saveProfile('Nova', 'loopi', 'xopc-cloud/omni-fast', 'chloe', true);
    const patch = JSON.parse(mocks.request.mock.calls.at(-1)![2]) as Record<string, unknown>;
    expect(patch).toEqual({ revision: 7, displayName: 'Nova', appearance: 'loopi' });
    expect(patch).not.toHaveProperty('voicePreference');
    expect(patch).not.toHaveProperty('openingGreetingEnabled');
    expect(patch).not.toHaveProperty('enginePreference');
    expect(model.record?.revision).toBe(8);
  });

  it('persists naturalModel and higgsVoice changes including null reset to system', async () => {
    const model = new XopcAssistantSettingsViewModel();
    await model.load(record);
    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: { ...record, revision: 8, voiceCallPreferences: { naturalModel: XOPC_HIGGS_REALTIME_REF, higgsVoice: 'oliver' } },
    }));
    await model.saveProfile('Ada', 'loopi', XOPC_HIGGS_REALTIME_REF, 'oliver');
    expect(JSON.parse(mocks.request.mock.calls.at(-1)![2]).voiceCallPreferences).toEqual({
      naturalModel: XOPC_HIGGS_REALTIME_REF,
      higgsVoice: 'oliver',
    });

    mocks.request.mockResolvedValueOnce(JSON.stringify({
      ok: true,
      payload: { ...record, revision: 9, voiceCallPreferences: {} },
    }));
    await model.saveProfile('Ada', 'loopi', null, null);
    expect(JSON.parse(mocks.request.mock.calls.at(-1)![2]).voiceCallPreferences).toEqual({
      naturalModel: null,
      higgsVoice: null,
    });
  });

  it('does not load or write advanced outreach settings while editing a profile', async () => {
    const model = new XopcAssistantSettingsViewModel();
    await model.load(record);
    mocks.request.mockResolvedValueOnce(JSON.stringify({ ok: true, payload: record }));
    await model.saveProfile('Ada', 'loopi');
    expect(mocks.request.mock.calls.some(([path]) => path.includes('/proactivity'))).toBe(false);
  });

  it('retains the profile and reports a rejected stale save', async () => {
    const model = new XopcAssistantSettingsViewModel();
    await model.load(record);
    mocks.request.mockRejectedValueOnce(new Error('Settings changed; reload before saving'));
    expect(await model.saveProfile('Changed', 'loopi')).toBeNull();
    expect(model.record).toEqual(record);
    expect(model.error).toContain('reload');
    expect(model.saving).toBe(false);
  });

  it('rebases a stale save once while preserving unchanged remote fields', async () => {
    const model = new XopcAssistantSettingsViewModel();
    await model.load(record);
    const latest: XopcAssistantRecord = { ...record, revision: 8, appearance: 'loopi-care' };
    mocks.request.mockRejectedValueOnce(new XopcHttpError(409))
      .mockResolvedValueOnce(JSON.stringify({ ok: true, payload: latest }))
      .mockResolvedValueOnce(JSON.stringify({ ok: true, payload: { ...latest, revision: 9, displayName: 'Nova' } }));
    expect((await model.saveProfile('Nova', 'loopi'))?.revision).toBe(9);
    const patch = JSON.parse(mocks.request.mock.calls.at(-1)![2]);
    expect(patch).toEqual({ revision: 8, displayName: 'Nova', appearance: 'loopi-care' });
    expect(model.error).toBe('');
    expect(model.saving).toBe(false);
  });

  it('does not overwrite a concurrent edit to the same field', async () => {
    const model = new XopcAssistantSettingsViewModel();
    await model.load(record);
    mocks.request.mockRejectedValueOnce(new XopcHttpError(409))
      .mockResolvedValueOnce(JSON.stringify({ ok: true, payload: { ...record, revision: 8, displayName: 'Web name' } }));
    const before = mocks.request.mock.calls.length;
    expect(await model.saveProfile('Phone name', 'loopi')).toBeNull();
    expect(mocks.request.mock.calls.length - before).toBe(2);
    expect(model.error).toBe('ASSISTANT_PROFILE_CONFLICT');
    expect(model.record?.displayName).toBe('Ada');
    expect(model.saving).toBe(false);
  });

  it('stops after a second conflict and allows another explicit save attempt', async () => {
    const model = new XopcAssistantSettingsViewModel();
    await model.load(record);
    mocks.request.mockRejectedValueOnce(new XopcHttpError(409))
      .mockResolvedValueOnce(JSON.stringify({ ok: true, payload: { ...record, revision: 8 } }))
      .mockRejectedValueOnce(new XopcHttpError(409));
    expect(await model.saveProfile('Nova', 'loopi')).toBeNull();
    expect(model.error).toBe('HTTP_409');
    expect(model.saving).toBe(false);
  });

  it('retries a naturalModel edit without overwriting a higgsVoice changed on Web', async () => {
    const model = new XopcAssistantSettingsViewModel();
    await model.load(record);
    const latest: XopcAssistantRecord = {
      ...record,
      revision: 8,
      voiceCallPreferences: { naturalModel: 'xopc-cloud/omni-fast', higgsVoice: 'oliver' },
    };
    mocks.request.mockRejectedValueOnce(new XopcHttpError(409))
      .mockResolvedValueOnce(JSON.stringify({ ok: true, payload: latest }))
      .mockResolvedValueOnce(JSON.stringify({
        ok: true,
        payload: { ...latest, revision: 9, voiceCallPreferences: { naturalModel: XOPC_HIGGS_REALTIME_REF, higgsVoice: 'oliver' } },
      }));
    expect((await model.saveProfile('Ada', 'loopi', XOPC_HIGGS_REALTIME_REF, 'chloe'))?.voiceCallPreferences).toEqual({
      naturalModel: XOPC_HIGGS_REALTIME_REF,
      higgsVoice: 'oliver',
    });
    expect(JSON.parse(mocks.request.mock.calls.at(-1)![2]).voiceCallPreferences).toEqual({
      naturalModel: XOPC_HIGGS_REALTIME_REF,
    });
  });

  it('keeps profile editing available when /api/voice/boson is unavailable', async () => {
    mocks.request.mockImplementation(async (path: string) => {
      if (path === '/api/assistant') return JSON.stringify({ ok: true, payload: record });
      throw new Error('Unavailable');
    });
    const model = new XopcAssistantSettingsViewModel();
    await model.load(record);
    expect(model.record).toEqual(record);
    expect(model.bosonSettings).toBeNull();
    expect(model.loading).toBe(false);
    expect(model.voiceError).toBe('Unavailable');
  });

  it('ignores profile results after leaving the screen or changing connections', async () => {
    const model = new XopcAssistantSettingsViewModel();
    await model.load(record);
    let resolve!: (value: string) => void;
    mocks.request.mockImplementationOnce(() => new Promise<string>(done => { resolve = done; }));
    const pending = model.saveProfile('Changed', 'loopi');
    model.dispose();
    resolve(JSON.stringify({ ok: true, payload: { ...record, displayName: 'Changed' } }));
    expect(await pending).toBeNull();
    expect(model.record?.displayName).toBe('Ada');
    mocks.assertConnection.mockImplementation(() => { throw new Error('GATEWAY_CHANGED'); });
    const second = new XopcAssistantSettingsViewModel();
    await second.load(record);
    expect(second.error).toBe('GATEWAY_CHANGED');
  });
});
