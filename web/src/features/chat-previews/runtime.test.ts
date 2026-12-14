import { describe, expect, it } from 'vitest';

import {
  buildChatPreviewSrcDoc,
  parseChatPreviewRuntimeMessage,
} from './runtime';

describe('chat preview runtime', () => {
  it('builds an isolated document without network access', () => {
    const sourceHash = 'a'.repeat(64);
    const doc = buildChatPreviewSrcDoc({
      previewId: crypto.randomUUID(),
      sourceHash,
      markup: '<main>Login</main>',
      styles: 'main { color: red; }',
      script: "console.log('</script>')",
      createdAt: 1,
    }, crypto.randomUUID());
    expect(doc).toContain("connect-src 'none'");
    expect(doc).toContain('<main>Login</main>');
    expect(doc).not.toContain("console.log('</script>')");
  });

  it('injects dark mode color-scheme and sanitized host CSS variables when theme is provided', () => {
    const sourceHash = 'b'.repeat(64);
    const doc = buildChatPreviewSrcDoc(
      {
        previewId: crypto.randomUUID(),
        sourceHash,
        markup: '<main>Dashboard</main>',
        styles: '',
        script: '',
        createdAt: 1,
      },
      crypto.randomUUID(),
      {
        mode: 'dark',
        variables: {
          '--color-surface-panel': '#2B2420',
          '--color-fg': '#F3EAE1',
          'invalid-key': 'red',
          '--color-accent': '#D4A08C;}</style><script>alert(1)</script>',
        },
      },
    );
    expect(doc).toContain('data-theme="dark"');
    expect(doc).toContain('color-scheme:dark');
    expect(doc).toContain('--color-surface-panel:#2B2420');
    expect(doc).toContain('--color-fg:#F3EAE1');
    expect(doc).not.toContain('invalid-key');
    expect(doc).not.toContain('<script>alert(1)</script>');
  });

  it('rejects unversioned and malformed runtime messages', () => {
    const channel = crypto.randomUUID();
    expect(parseChatPreviewRuntimeMessage({
      source: 'xopc-chat-preview', version: 1, channel, type: 'ready',
    })?.type).toBe('ready');
    expect(parseChatPreviewRuntimeMessage({
      source: 'xopc-chat-preview', channel, type: 'ready',
    })).toBeNull();
  });
});
