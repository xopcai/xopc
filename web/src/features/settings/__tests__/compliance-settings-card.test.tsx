// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_COMPLIANCE_POLICY,
  type WebComplianceConfigState,
} from '@/features/compliance/compliance-api';
import { useLocaleStore } from '@/stores/locale-store';

const mockUseComplianceConfig = vi.fn();
const mockSaveComplianceConfigPatch = vi.fn();

vi.mock('@/features/compliance/compliance-api', async () => {
  const actual = await vi.importActual<typeof import('@/features/compliance/compliance-api')>(
    '@/features/compliance/compliance-api',
  );
  return {
    ...actual,
    useComplianceConfig: () => mockUseComplianceConfig(),
    saveComplianceConfigPatch: (...args: unknown[]) => mockSaveComplianceConfigPatch(...args),
  };
});

import { ComplianceSettingsCard } from '../compliance-settings-card';

function makeComplianceState(
  overrides: Partial<WebComplianceConfigState> = {},
): WebComplianceConfigState {
  return {
    profile: 'off',
    identity: {},
    overrides: {},
    locked: false,
    source: 'config',
    availableProfiles: [],
    effective: {
      ...DEFAULT_COMPLIANCE_POLICY,
      configuredProfile: 'off',
      profile: 'off',
      source: 'config',
    },
    ...overrides,
  };
}

describe('ComplianceSettingsCard', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const initialLanguage = useLocaleStore.getState().language;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    mockSaveComplianceConfigPatch.mockReset();
    mockSaveComplianceConfigPatch.mockResolvedValue(null);
    const compliance = makeComplianceState();
    mockUseComplianceConfig.mockReturnValue({
      compliance,
      policy: compliance.effective,
      isLoading: false,
      error: null,
    });
    useLocaleStore.setState({ language: 'zh' });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useLocaleStore.setState({ language: initialLanguage });
  });

  async function openSelectOptions() {
    const trigger = container.querySelector<HTMLButtonElement>('#compliance-profile-select');
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger?.click();
    });
    return Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="option"]'));
  }

  it('auto-saves immediately when selecting a compliance profile and avoids "中国 GB" phrasing', async () => {
    await act(async () => {
      root.render(<ComplianceSettingsCard />);
    });

    const options = await openSelectOptions();
    const labels = options.map((el) => el.textContent?.trim() ?? '');
    expect(labels.some((text) => text.includes('中国 GB') || text.includes('GB 45438'))).toBe(false);
    expect(container.textContent).not.toContain('中国 GB');

    const fullOption = options.find((el) => el.textContent?.includes('完整'));
    expect(fullOption).toBeDefined();

    await act(async () => {
      fullOption?.click();
    });

    expect(mockSaveComplianceConfigPatch).toHaveBeenCalledTimes(1);
    expect(mockSaveComplianceConfigPatch).toHaveBeenCalledWith({ profile: 'cn-gb45438' });
    expect(container.textContent).toContain('已保存并热生效');
  });

  it('reverts the selected profile and shows an error when auto-save fails', async () => {
    mockSaveComplianceConfigPatch.mockRejectedValueOnce(new Error('Network error'));

    await act(async () => {
      root.render(<ComplianceSettingsCard />);
    });

    const options = await openSelectOptions();
    const minimalOption = options.find((el) => el.textContent?.includes('精简'));
    expect(minimalOption).toBeDefined();

    await act(async () => {
      minimalOption?.click();
    });

    const trigger = container.querySelector<HTMLButtonElement>('#compliance-profile-select');
    expect(trigger?.textContent).toContain('关闭');
    expect(container.textContent).toContain('Network error');
  });

  it('avoids "China GB" phrasing in English locale', async () => {
    useLocaleStore.setState({ language: 'en' });
    const compliance = makeComplianceState({
      profile: 'cn-gb45438',
      effective: {
        ...DEFAULT_COMPLIANCE_POLICY,
        configuredProfile: 'cn-gb45438',
        profile: 'cn-gb45438',
        source: 'config',
      },
    });
    mockUseComplianceConfig.mockReturnValue({
      compliance,
      policy: compliance.effective,
      isLoading: false,
      error: null,
    });

    await act(async () => {
      root.render(<ComplianceSettingsCard />);
    });

    const options = await openSelectOptions();
    const allText = `${container.textContent ?? ''} ${options.map((el) => el.textContent ?? '').join(' ')}`;
    expect(allText).not.toContain('China GB');
    expect(allText).toContain('Full (explicit + implicit labeling)');
  });

  it('saves trimmed identity fields independently without losing unsaved edits on profile switch', async () => {
    await act(async () => {
      root.render(<ComplianceSettingsCard />);
    });

    const inputs = container.querySelectorAll<HTMLInputElement>('input[type="text"]');
    expect(inputs.length).toBe(2);

    const setNativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setNativeValue?.call(inputs[0], '  my-org  ');
      inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
    });

    const options = await openSelectOptions();
    const minimalOption = options.find((el) => el.textContent?.includes('精简'));
    await act(async () => {
      minimalOption?.click();
    });

    expect(mockSaveComplianceConfigPatch).toHaveBeenCalledWith({ profile: 'minimal' });
    expect(inputs[0].value).toBe('  my-org  ');

    const saveButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .find((btn) => btn.textContent?.includes('保存身份标识'));
    expect(saveButton).toBeDefined();

    await act(async () => {
      saveButton?.click();
    });

    expect(mockSaveComplianceConfigPatch).toHaveBeenLastCalledWith({
      identity: {
        contentProducer: 'my-org',
        contentPropagator: null,
      },
    });
    expect(inputs[0].value).toBe('my-org');
  });
});
