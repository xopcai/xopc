import { describe, expect, it, vi } from 'vitest';

import { findStaticChunkCycles, noCircularChunksPlugin } from '../vite-chunk-cycle-guard.mjs';

describe('vite-chunk-cycle-guard', () => {
  it('returns no cycles for an acyclic chunk graph and ignores assets', () => {
    const bundle = {
      'assets/index.js': { type: 'chunk', fileName: 'assets/index.js', imports: ['assets/vendor.js'] },
      'assets/chat-page.js': { type: 'chunk', fileName: 'assets/chat-page.js', imports: ['assets/index.js', 'assets/shared.js'] },
      'assets/shared.js': { type: 'chunk', fileName: 'assets/shared.js', imports: ['assets/vendor.js'] },
      'assets/vendor.js': { type: 'chunk', fileName: 'assets/vendor.js', imports: [] },
      'assets/style.css': { type: 'asset', fileName: 'assets/style.css' },
    };

    expect(findStaticChunkCycles(bundle)).toEqual([]);
  });

  it('detects 2-chunk and 3-chunk circular static ESM imports', () => {
    const bundle = {
      'assets/chunk-a.js': { type: 'chunk', fileName: 'assets/chunk-a.js', imports: ['assets/chunk-b.js'] },
      'assets/chunk-b.js': { type: 'chunk', fileName: 'assets/chunk-b.js', imports: ['assets/chunk-c.js'] },
      'assets/chunk-c.js': { type: 'chunk', fileName: 'assets/chunk-c.js', imports: ['assets/chunk-a.js'] },
      'assets/vendor.js': { type: 'chunk', fileName: 'assets/vendor.js', imports: [] },
    };

    expect(findStaticChunkCycles(bundle)).toEqual([
      ['assets/chunk-a.js', 'assets/chunk-b.js', 'assets/chunk-c.js', 'assets/chunk-a.js'],
    ]);
  });

  it('fails the build in generateBundle when a cycle is emitted', () => {
    const plugin = noCircularChunksPlugin();
    const error = vi.fn((message: string) => {
      throw new Error(message);
    });
    const hook = plugin.generateBundle;
    expect(typeof hook).toBe('function');

    const bundle = {
      'assets/a.js': { type: 'chunk', fileName: 'assets/a.js', imports: ['assets/b.js'] },
      'assets/b.js': { type: 'chunk', fileName: 'assets/b.js', imports: ['assets/a.js'] },
    };

    expect(() =>
      (hook as (this: { error: (msg: string) => never }, options: unknown, bundle: unknown) => void).call(
        { error },
        {},
        bundle,
      ),
    ).toThrow(/circular static ESM chunk import cycle/i);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('passes generateBundle when the emitted graph is acyclic', () => {
    const plugin = noCircularChunksPlugin();
    const error = vi.fn();
    const hook = plugin.generateBundle;

    const bundle = {
      'assets/a.js': { type: 'chunk', fileName: 'assets/a.js', imports: ['assets/b.js'] },
      'assets/b.js': { type: 'chunk', fileName: 'assets/b.js', imports: [] },
    };

    expect(() =>
      (hook as (this: { error: (msg: string) => never }, options: unknown, bundle: unknown) => void).call(
        { error },
        {},
        bundle,
      ),
    ).not.toThrow();
    expect(error).not.toHaveBeenCalled();
  });
});
