import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  normalizeRepoSlug,
  normalizeSha256,
  normalizeVersion,
  publishCaskToTap,
  renderHomebrewCask,
  resolveChecksumsFromDir,
  resolveChecksumsFromRelease,
} from '../update-homebrew-cask.mjs';

const ARM_SHA = '1b02a74cac9a99178cd2cb78c9d702d442fc95d9051416e6673c743ba19decf7';
const X64_SHA = 'f0bdde7ae386b958e98b3ecee92dec3ce10975861349d2df63dbeeaae9ae04fa';

describe('update-homebrew-cask', () => {
  it('normalizes versions, repo slugs, and SHA-256 digests', () => {
    expect(normalizeVersion('v0.0.612')).toBe('0.0.612');
    expect(normalizeVersion('0.0.612')).toBe('0.0.612');
    expect(() => normalizeVersion('mobile-android-v0.0.247')).toThrow(/Invalid xopc release version/);

    expect(normalizeRepoSlug('xopcai/xopc')).toBe('xopcai/xopc');
    expect(() => normalizeRepoSlug('xopcai/xopc"bad')).toThrow(/Invalid GitHub/);

    expect(normalizeSha256(`sha256:${ARM_SHA.toUpperCase()}`, 'arm64')).toBe(ARM_SHA);
    expect(() => normalizeSha256('not-a-sha', 'arm64')).toThrow(/Invalid SHA-256/);
  });

  it('renders a valid dual-arch Homebrew cask formula', () => {
    const rb = renderHomebrewCask({
      version: 'v0.0.612',
      arm64Sha256: `sha256:${ARM_SHA}`,
      x64Sha256: X64_SHA,
    });

    expect(rb).toContain('cask "xopc" do');
    expect(rb).toContain('arch arm: "arm64", intel: "x64"');
    expect(rb).toContain('version "0.0.612"');
    expect(rb).toContain(`sha256 arm:   "${ARM_SHA}",`);
    expect(rb).toContain(`intel: "${X64_SHA}"`);
    expect(rb).toContain('url "https://github.com/xopcai/xopc/releases/download/v#{version}/xopc-#{version}-#{arch}.dmg"');
    expect(rb).toContain('depends_on macos: :ventura');
    expect(rb).toContain('app "xopc.app"');
    expect(rb).toContain('regex(/^v(\\d+(?:\\.\\d+)+)$/i)');
  });

  it('computes checksums from nested macOS DMG files in a release directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-cask-test-'));
    try {
      const macDir = join(root, 'xopc-electron-macos-x64-arm64');
      mkdirSync(macDir, { recursive: true });
      const armBytes = Buffer.from('fake-arm64-dmg-payload');
      const x64Bytes = Buffer.from('fake-x64-dmg-payload');
      writeFileSync(join(macDir, 'xopc-0.0.612-arm64.dmg'), armBytes);
      writeFileSync(join(macDir, 'xopc-0.0.612-x64.dmg'), x64Bytes);

      const resolved = await resolveChecksumsFromDir(root, 'v0.0.612');
      expect(resolved.version).toBe('0.0.612');
      expect(resolved.arm64Sha256).toBe(createHash('sha256').update(armBytes).digest('hex'));
      expect(resolved.x64Sha256).toBe(createHash('sha256').update(x64Bytes).digest('hex'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reads checksums from GitHub Release API asset digests', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        assets: [
          { name: 'xopc-0.0.612-arm64.dmg', digest: `sha256:${ARM_SHA}` },
          { name: 'xopc-0.0.612-x64.dmg', digest: `sha256:${X64_SHA}` },
        ],
      }),
    });

    const resolved = await resolveChecksumsFromRelease({
      tag: 'v0.0.612',
      token: 'test-token',
      fetchImpl: fetchMock,
    });
    expect(resolved).toEqual({
      version: '0.0.612',
      arm64Sha256: ARM_SHA,
      x64Sha256: X64_SHA,
    });
  });

  it('skips GitHub API PUT when tap cask content is already up to date', async () => {
    const content = renderHomebrewCask({
      version: '0.0.612',
      arm64Sha256: ARM_SHA,
      x64Sha256: X64_SHA,
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        sha: 'existing-blob-sha',
        content: Buffer.from(content, 'utf8').toString('base64'),
      }),
    });

    const result = await publishCaskToTap({
      content,
      version: '0.0.612',
      token: 'test-token',
      fetchImpl: fetchMock,
    });

    expect(result).toEqual({ updated: false, sha: 'existing-blob-sha', version: '0.0.612' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('publishes updated cask content via GitHub Contents API', async () => {
    const content = renderHomebrewCask({
      version: '0.0.612',
      arm64Sha256: ARM_SHA,
      x64Sha256: X64_SHA,
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'Not Found' })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({
          content: { sha: 'new-blob-sha' },
          commit: { sha: 'commit-123' },
        }),
      });

    const result = await publishCaskToTap({
      content,
      version: '0.0.612',
      token: 'test-token',
      fetchImpl: fetchMock,
    });

    expect(result).toEqual({
      updated: true,
      sha: 'new-blob-sha',
      commitSha: 'commit-123',
      version: '0.0.612',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const putInit = fetchMock.mock.calls[1][1];
    expect(putInit.method).toBe('PUT');
    expect(JSON.parse(putInit.body).message).toBe('Update xopc cask to 0.0.612');
  });
});
