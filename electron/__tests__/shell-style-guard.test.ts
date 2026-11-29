import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const electronRoot = new URL('../', import.meta.url).pathname;

describe('Electron shell design token guard', () => {
  it('routes window chrome, loading pages, and embedded browser through generated shell-tokens', () => {
    const main = readFileSync(join(electronRoot, 'main.ts'), 'utf8');
    const loading = readFileSync(join(electronRoot, 'loading-page.ts'), 'utf8');
    const browserHost = readFileSync(join(electronRoot, 'browser/browser-host.ts'), 'utf8');

    expect(main).toContain("from './generated/shell-tokens.js'");
    expect(loading).toContain("from './generated/shell-tokens.js'");
    expect(browserHost).toContain("from '../generated/shell-tokens.js'");

    // Ban legacy Apple blue/green and Tailwind Slate/Blue drift in splash/recovery/crash pages.
    for (const banned of ['#f8fafc', '#0f172a', '#020617', '#1e293b', '#2563eb', '#34c759', 'rgba(0, 122, 255']) {
      expect(loading.toLowerCase(), `loading-page.ts must not contain legacy ${banned}`).not.toContain(banned);
    }
    expect(loading).not.toContain('backdrop-filter: blur(32px)');
  });

  it('replaces legacy WeChat Green and Tailwind Blue with unified Loop Blue in screenshot HUD', () => {
    for (const rel of [
      'screenshot/overlay.html',
      'screenshot/pin.html',
      'screenshot/canvas-renderer.ts',
      'screenshot/overlay-worker.ts',
    ]) {
      const source = readFileSync(join(electronRoot, rel), 'utf8').toLowerCase();
      expect(source, `${rel} must not use legacy WeChat green #07c160`).not.toContain('#07c160');
      expect(source, `${rel} must not use legacy Tailwind blue #2563eb`).not.toContain('#2563eb');
    }
  });
});
