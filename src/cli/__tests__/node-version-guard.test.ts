import { describe, expect, it, vi } from 'vitest';

import {
  MIN_NODE_VERSION_LABEL,
  ensureSupportedNodeVersion,
  formatUnsupportedNodeVersionMessage,
  isSupportedNodeVersion,
  parseNodeVersion,
} from '../node-version-guard.js';

describe('node-version-guard', () => {
  it('parses standard and prerelease Node.js versions', () => {
    expect(parseNodeVersion('26.12.1')).toEqual({ major: 26, minor: 12, patch: 1 });
    expect(parseNodeVersion('v26.12.1-nightly.20261231')).toEqual({ major: 26, minor: 12, patch: 1 });
    expect(parseNodeVersion('invalid')).toBeNull();
    expect(parseNodeVersion('26.12.')).toBeNull();
    expect(parseNodeVersion('27..0')).toBeNull();
    expect(parseNodeVersion('26. 12.1')).toBeNull();
  });

  it('enforces Node.js >= 26.12.1', () => {
    expect(MIN_NODE_VERSION_LABEL).toBe('26.12.1');
    expect(isSupportedNodeVersion('26.12.1')).toBe(true);
    expect(isSupportedNodeVersion('v26.12.2')).toBe(true);
    expect(isSupportedNodeVersion('26.13.0')).toBe(true);
    expect(isSupportedNodeVersion('27.0.0')).toBe(true);

    expect(isSupportedNodeVersion('26.12.0')).toBe(false);
    expect(isSupportedNodeVersion('26.11.9')).toBe(false);
    expect(isSupportedNodeVersion('24.10.0')).toBe(false);
    expect(isSupportedNodeVersion('22.14.0')).toBe(false);
    expect(isSupportedNodeVersion('20.19.0')).toBe(false);
    expect(isSupportedNodeVersion('')).toBe(false);
  });

  it('formats actionable recovery instructions for unsupported Node.js versions', () => {
    const message = formatUnsupportedNodeVersionMessage('22.14.0');
    expect(message).toContain('Node.js >= 26.12.1 (detected v22.14.0)');
    expect(message).toContain('brew install --cask xopcai/tap/xopc');
    expect(message).toContain('https://xopc.ai/en#download');
    expect(message).toContain('curl -fsSL https://xopc.ai/install.sh | bash');
    expect(message).toContain('irm https://xopc.ai/install.ps1 | iex');
  });

  it('exits with code 1 on unsupported versions and returns cleanly on supported versions', () => {
    const writeError = vi.fn();
    const exit = vi.fn((code: number): never => {
      throw new Error(`EXIT:${code}`);
    });

    expect(() => ensureSupportedNodeVersion('26.12.1', writeError, exit)).not.toThrow();
    expect(writeError).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();

    expect(() => ensureSupportedNodeVersion('22.14.0', writeError, exit)).toThrow('EXIT:1');
    expect(writeError).toHaveBeenCalledTimes(1);
    expect(writeError.mock.calls[0]?.[0]).toContain('brew install --cask xopcai/tap/xopc');
  });

  it('accepts the Node.js shipped with Electron 45 and keeps the standalone CLI minimum', () => {
    const writeError = vi.fn();
    const exit = vi.fn((code: number): never => {
      throw new Error(`EXIT:${code}`);
    });

    expect(() => ensureSupportedNodeVersion('24.22.0', writeError, exit, '45.0.0')).not.toThrow();
    expect(writeError).not.toHaveBeenCalled();

    expect(() => ensureSupportedNodeVersion('24.21.0', writeError, exit, '44.0.0')).toThrow('EXIT:1');
    expect(writeError).toHaveBeenLastCalledWith(expect.stringContaining('Update xopc Desktop'));

    expect(() => ensureSupportedNodeVersion('24.22.0', writeError, exit, '')).toThrow('EXIT:1');
    expect(writeError).toHaveBeenLastCalledWith(expect.stringContaining('Node.js >= 26.12.1'));
  });
});
