// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { messages } from '@/i18n/messages';
import { AddProviderDialog } from '../add-provider-dialog';

const api = vi.hoisted(() => ({ save: vi.fn(), preview: vi.fn(), apply: vi.fn() }));
vi.mock('../provider-setup-api', () => ({ previewModelSetup: api.preview, applyModelSetup: api.apply }));
vi.mock('@/features/settings/providers-api', async original => ({
  ...await original<typeof import('@/features/settings/providers-api')>(), patchProviderApiKeys: api.save,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('selects Unbound AI, saves the key separately and reviews the discovered model before switching', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const labels = messages('en').capabilitiesSettings.addProviderDialog;
  const profile = { id: 'unbound', name: 'Unbound AI', credential: 'api-key' };
  const model = { id: 'unbound/lab/example', name: 'Example' };
  api.preview.mockResolvedValueOnce({
    providerId: profile.id, profile, configured: false, revision: 'before', taskModels: {},
    uses: [{ id: 'chat', choices: [] }],
  }).mockResolvedValue({
    providerId: profile.id, profile, configured: true, revision: 'after', taskModels: {},
    uses: [{ id: 'chat', choices: [model], recommended: model.id }],
  });
  const button = (text: string) => Array.from(document.querySelectorAll('button'))
    .find(node => node.textContent?.includes(text))!;
  try {
    await act(async () => root.render(<MemoryRouter><AddProviderDialog open onOpenChange={vi.fn()}
      builtinRows={[{ id: 'unbound', name: profile.name, category: 'specialty', configured: false,
        supportsApiKey: true, supportsOAuth: false, apiKey: '', baseUrl: 'https://api.useunbound.ai/v1' }]}
      customConfig={null} labels={labels} language="en" onSaved={vi.fn()}
    /></MemoryRouter>));
    expect(button(profile.name).querySelector('img')).not.toBeNull();
    await act(async () => button(profile.name).click());
    const key = document.querySelector<HTMLInputElement>('#provider-setup-key')!;
    expect(key.type).toBe('password');
    expect(document.querySelector('a[href="https://useunbound.ai/settings/api/keys"]')).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(key, 'mock-key');
      key.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('Connect only').click());
    expect(api.save).toHaveBeenCalledWith({ unbound: 'mock-key' });
    expect(api.apply).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(model.name);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => button('Connect and apply').click());
    expect(api.apply).toHaveBeenCalledWith('unbound', expect.objectContaining({ selected: ['chat'] }), 'after');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
