// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  preview: vi.fn(),
  apply: vi.fn(),
  profile: vi.fn(),
  complete: vi.fn(),
}));

vi.mock('@/lib/electron-env', () => ({ isElectron: () => false }));
vi.mock('@/lib/electron-window-chrome', () => ({ isElectronDarwin: () => false, isElectronWin32: () => false }));
vi.mock('@/components/brand/loopi', () => ({ Loopi: () => null }));
vi.mock('@/features/onboarding/desktop-onboarding-bootstrap', () => ({
  ensureDefaultAssistantRecord: vi.fn(),
  prefetchDesktopOnboardingContext: vi.fn(),
  prefetchExternalRuntimesFast: vi.fn(async () => []),
}));
vi.mock('@/features/settings/models-hub/connected-providers-grid', () => ({
  useConnectedProviders: () => ({ cards: [], builtinRows: [], customConfig: {}, loading: false }),
}));
vi.mock('@/features/settings/models-hub/provider-setup-api', () => ({
  previewModelSetup: api.preview,
  applyModelSetup: api.apply,
}));
vi.mock('@/features/settings/models-hub/oauth-provider-connect', () => ({
  OAuthProviderConnect: () => null,
}));
vi.mock('@/features/onboarding/onboarding-provider-grid', () => ({
  OnboardingProviderGrid: ({ onSelect }: { onSelect: (id: string) => void }) => (
    <button onClick={() => onSelect('deepseek')}>Choose provider</button>
  ),
}));
vi.mock('@/features/settings/models-hub/add-provider-dialog', () => ({
  AddProviderDialog: ({ open, onSaved }: { open: boolean; onSaved: (id: string) => void }) => (
    open ? (
      <div role="dialog">
        <button onClick={() => onSaved('deepseek')}>Save key</button>
        <button onClick={() => onSaved('xopc-cloud')}>Save cloud</button>
      </div>
    ) : null
  ),
}));
vi.mock('@/features/user-model/user-model-api', () => ({
  fetchUserProfile: async () => ({ profile: { callName: '' }, suggestedCallName: 'Mic' }),
  updateUserProfile: api.profile,
  detectBrowserTimezone: () => 'Asia/Shanghai',
}));

import { useLocaleStore } from '@/stores/locale-store';
import { OnboardingCard } from '../onboarding-card';

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const renderCard = async () => {
  await act(async () => root.render(<OnboardingCard onComplete={api.complete} onDismiss={() => {}} />));
};

const click = async (name: string) => act(async () => {
  const button = [...container.querySelectorAll('button')].find((item) => item.textContent === name);
  if (!button) throw new Error(`Button not found: ${name}`);
  button.click();
});

describe('web onboarding card', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.preview.mockResolvedValue({
      configured: true,
      revision: 'fresh',
      uses: [{ id: 'chat', recommended: 'xopc-cloud/chat', selected: true }],
    });
    api.apply.mockResolvedValue(undefined);
    api.profile.mockResolvedValue(undefined);
    api.complete.mockResolvedValue(undefined);
    useLocaleStore.setState({ language: 'en' });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('uses a two-step provider and key flow, saves the suggested call name once on completion, and enters chat', async () => {
    await renderCard();
    expect(container.querySelector('[data-step="provider"]')).not.toBeNull();
    expect(container.querySelector('h1')?.textContent).toBe('Choose an AI service');
    expect(container.querySelector('input')).toBeNull();
    expect(container.textContent).not.toContain('What should I call you?');
    expect(api.profile).not.toHaveBeenCalled();

    await click('Choose provider');
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(api.complete).not.toHaveBeenCalled();

    await click('Save key');
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).not.toContain('You’re ready to go');
    expect(api.profile).toHaveBeenCalledExactlyOnceWith({ callName: 'Mic', timezone: 'Asia/Shanghai', locale: 'en-US' });
    expect(api.complete).toHaveBeenCalledOnce();
    expect(api.apply).not.toHaveBeenCalled();
  });

  it('finishes a cloud provider from the key step without a success screen', async () => {
    await renderCard();
    await click('Choose provider');
    await click('Save cloud');
    expect(api.apply).toHaveBeenCalledOnce();
    expect(api.profile).toHaveBeenCalledOnce();
    expect(api.complete).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain('You’re ready to go');
  });

  it('still completes web setup when silent profile save fails', async () => {
    api.profile.mockRejectedValueOnce(new Error('HTTP 500'));
    await renderCard();
    await click('Choose provider');
    await click('Save key');
    expect(api.profile).toHaveBeenCalledOnce();
    expect(api.complete).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});
