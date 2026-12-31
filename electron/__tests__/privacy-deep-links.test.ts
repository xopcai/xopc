import { beforeEach, describe, expect, it, vi } from 'vitest';

const openExternalMock = vi.fn();

vi.mock('electron', () => ({
  shell: {
    openExternal: (...args: unknown[]) => openExternalMock(...args),
  },
}));

import {
  isPrivacyPaneKind,
  openMacosPrivacyPane,
  openWinPrivacyPane,
} from '../ipc/privacy-deep-links.js';

describe('privacy-deep-links', () => {
  beforeEach(() => {
    openExternalMock.mockReset();
    openExternalMock.mockResolvedValue(undefined);
  });

  it('validates allowlisted system settings pane kinds', () => {
    expect(isPrivacyPaneKind('fullDisk')).toBe(true);
    expect(isPrivacyPaneKind('storage')).toBe(true);
    expect(isPrivacyPaneKind('screen')).toBe(true);
    expect(isPrivacyPaneKind('arbitrary')).toBe(false);
    expect(isPrivacyPaneKind(null)).toBe(false);
  });

  it('opens macOS Storage settings with Ventura+ URL and falls back on error', async () => {
    openExternalMock.mockRejectedValueOnce(new Error('unsupported')).mockResolvedValueOnce(undefined);

    await expect(openMacosPrivacyPane('storage')).resolves.toBe(true);

    expect(openExternalMock).toHaveBeenNthCalledWith(
      1,
      'x-apple.systempreferences:com.apple.settings.Storage',
    );
    expect(openExternalMock).toHaveBeenNthCalledWith(
      2,
      'x-apple.systempreferences:com.apple.SystemProfiler.StorageExtension',
    );
  });

  it('opens Windows Storage Sense settings with fallback', async () => {
    openExternalMock.mockRejectedValueOnce(new Error('unsupported')).mockResolvedValueOnce(undefined);

    await expect(openWinPrivacyPane('storage')).resolves.toBe(true);

    expect(openExternalMock).toHaveBeenNthCalledWith(1, 'ms-settings:storagesense');
    expect(openExternalMock).toHaveBeenNthCalledWith(2, 'ms-settings:system');
  });
});
