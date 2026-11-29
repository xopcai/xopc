import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const webSrcRoot = new URL('../', import.meta.url).pathname;

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'visual-tests') continue;
      out.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const sourceFiles = collectSourceFiles(webSrcRoot);

describe('Web design system architecture guard', () => {
  it('consumes generated design tokens and pure native system fonts', () => {
    const globals = readFileSync(join(webSrcRoot, 'styles/globals.css'), 'utf8');
    const generated = readFileSync(join(webSrcRoot, 'styles/tokens.generated.css'), 'utf8');
    const main = readFileSync(join(webSrcRoot, 'main.tsx'), 'utf8');

    expect(globals).toContain('@import "./tokens.generated.css";');
    expect(globals).not.toContain('Figtree');
    expect(globals).not.toContain('"Inter"');
    expect(main).not.toContain('@fontsource-variable/figtree');

    // Every color scheme must override --color-surface-rail and monotonic radii.
    for (const scheme of ['porcelain', 'emerald', 'clay']) {
      expect(generated).toContain(`html[data-color-scheme="${scheme}"]`);
      expect(generated).toContain(`html.dark[data-color-scheme="${scheme}"]`);
    }
    expect(generated).toContain('--radius-2xl:');
    expect(generated).toContain('--radius-composer:');
  });

  it('keeps core button and composer corner geometry aligned to tokens', () => {
    const button = readFileSync(join(webSrcRoot, 'components/ui/button.tsx'), 'utf8');
    const composerFrame = readFileSync(join(webSrcRoot, 'features/chat/composer/composer-frame.tsx'), 'utf8');

    expect(button).toContain('rounded-lg');
    expect(button).not.toContain('rounded-xl');
    expect(composerFrame).toContain('rounded-[var(--radius-composer)]');
  });

  it('forbids transition-all, font-bold, and duplicate rounded-[10px] across web/src', () => {
    const transitionAllOffenders: string[] = [];
    const fontBoldOffenders: string[] = [];
    const rounded10Offenders: string[] = [];

    for (const file of sourceFiles) {
      const rel = relative(webSrcRoot, file);
      const source = readFileSync(file, 'utf8');
      if (/\btransition-all\b/.test(source)) transitionAllOffenders.push(rel);
      if (/\bfont-bold\b/.test(source)) fontBoldOffenders.push(rel);
      if (source.includes('rounded-[10px]')) rounded10Offenders.push(rel);
    }

    expect(transitionAllOffenders, 'Use explicit transition properties instead of transition-all').toEqual([]);
    expect(fontBoldOffenders, 'Use font-semibold (600) instead of font-bold (700)').toEqual([]);
    expect(rounded10Offenders, 'Use rounded-lg instead of rounded-[10px]').toEqual([]);
  });

  it('enforces a non-increasing ratchet on legacy raw Tailwind palette classes', () => {
    const rawPaletteRe =
      /\b(?:bg|text|border|ring|from|to|via)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}\b/g;

    let total = 0;
    for (const file of sourceFiles) {
      const matches = readFileSync(file, 'utf8').match(rawPaletteRe);
      if (matches) total += matches.length;
    }

    // Ratchet ceiling: lower this number as legacy Tailwind palette classes are migrated to semantic tokens.
    expect(
      total,
      'Do not add new raw Tailwind color utilities; use semantic tokens (text-danger-fg, bg-success-soft, text-fg-muted, etc.)',
    ).toBeLessThanOrEqual(1120);
  });
});
