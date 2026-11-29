import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Chrome Browser Extension design token guard', () => {
  it('imports generated tokens instead of duplicating theme color blocks', () => {
    const styles = readFileSync(new URL('../sidepanel/styles.css', import.meta.url), 'utf8');
    const generated = readFileSync(new URL('../sidepanel/tokens.generated.css', import.meta.url), 'utf8');

    expect(styles).toContain("@import './tokens.generated.css';");
    expect(styles).not.toContain(":root[data-theme='dark']");
    for (const scheme of ['porcelain', 'emerald', 'clay']) {
      expect(generated).toContain(`:root[data-color-scheme='${scheme}']`);
    }
  });
});
