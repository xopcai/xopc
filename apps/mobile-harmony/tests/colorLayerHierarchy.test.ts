import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const sourceRoot = new URL('../entry/src/main/ets/', import.meta.url);

function arkUiSources(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...arkUiSources(path));
    else if (entry.name.endsWith('.ets')) files.push(path);
  }
  return files;
}

describe('color-based visual hierarchy', () => {
  it('separates application surfaces without decorative borders, shadows, or dividers', () => {
    for (const file of arkUiSources(sourceRoot.pathname)) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(/\.(?:border|outline|shadow)\s*\(/);
      expect(source, file).not.toMatch(/\bDivider\s*\(/);
      expect(source, file).not.toMatch(/\.divider\s*\(/);
    }
  });

  it('uses semantic surface colors for shared settings and list rows', () => {
    const components = readFileSync(new URL('../entry/src/main/ets/view/MobileComponents.ets', import.meta.url), 'utf8');
    const settings = readFileSync(new URL('../entry/src/main/ets/view/SettingsView.ets', import.meta.url), 'utf8');

    expect(components).toContain('.backgroundColor(this.attention ? this.colors.attentionFill : this.colors.panel)');
    expect(components).toContain('.backgroundColor(this.colors.input)\n      .borderRadius(this.colors.corner(23)).fontColor(this.colors.foreground)');
    expect(settings).toContain('selected ? this.colors.accentSoft : this.colors.panel');
    expect(settings).toContain('this.selectedScheme === scheme ? this.colors.accentSoft : this.colors.panel');
  });

  it('sets an explicit theme backgroundColor on every NavDestination so safe areas never fall back to white', () => {
    const missing: string[] = [];
    for (const file of arkUiSources(sourceRoot.pathname)) {
      const source = readFileSync(file, 'utf8');
      let searchIndex = 0;
      while (true) {
        const start = source.indexOf('NavDestination()', searchIndex);
        if (start < 0) break;
        const openBrace = source.indexOf('{', start);
        if (openBrace < 0) break;
        let depth = 0;
        let closeBrace = -1;
        for (let i = openBrace; i < source.length; i++) {
          if (source[i] === '{') depth++;
          else if (source[i] === '}') {
            depth--;
            if (depth === 0) {
              closeBrace = i;
              break;
            }
          }
        }
        expect(closeBrace, file).toBeGreaterThan(openBrace);
        let cursor = closeBrace + 1;
        let hasBackgroundColor = false;
        while (cursor < source.length) {
          while (cursor < source.length && /\s/.test(source[cursor])) cursor++;
          if (source[cursor] !== '.') break;
          const match = /^\.([a-zA-Z0-9_]+)\s*\(/.exec(source.slice(cursor));
          if (!match) break;
          if (match[1] === 'backgroundColor') {
            hasBackgroundColor = true;
            break;
          }
          let parenDepth = 0;
          let i = cursor + match[0].length - 1;
          for (; i < source.length; i++) {
            if (source[i] === '(') parenDepth++;
            else if (source[i] === ')') {
              parenDepth--;
              if (parenDepth === 0) break;
            }
          }
          cursor = i + 1;
        }
        if (!hasBackgroundColor) {
          const line = source.slice(0, start).split('\n').length;
          missing.push(`${file}:${line}`);
        }
        searchIndex = closeBrace + 1;
      }
    }
    expect(missing).toEqual([]);
  });

  it('syncs the HarmonyOS window and root containers to the active theme surface across safe areas', () => {
    const colorResources = JSON.parse(
      readFileSync(new URL('../entry/src/main/resources/base/element/color.json', import.meta.url), 'utf8'),
    ) as { color: Array<{ name: string; value: string }> };
    const colorByName = new Map(colorResources.color.map((entry) => [entry.name, entry.value]));
    const palette = readFileSync(new URL('../entry/src/main/ets/common/themePalette.ets', import.meta.url), 'utf8');
    const generatedTokens = readFileSync(new URL('../entry/src/main/ets/common/generatedTokens.ets', import.meta.url), 'utf8');
    const ability = readFileSync(new URL('../entry/src/main/ets/entryability/EntryAbility.ets', import.meta.url), 'utf8');
    const index = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
    const home = readFileSync(new URL('../entry/src/main/ets/view/HomeView.ets', import.meta.url), 'utf8');
    const notes = readFileSync(new URL('../entry/src/main/ets/view/NotesView.ets', import.meta.url), 'utf8');

    expect(palette).toContain('xopcGeneratedSurfaceHex(scheme, dark)');
    for (const scheme of ['default', 'porcelain', 'emerald', 'clay']) {
      for (const mode of ['light', 'dark']) {
        const expectedHex = colorByName.get(`theme_${scheme}_surface_${mode}`);
        expect(expectedHex, `theme_${scheme}_surface_${mode}`).toBeTruthy();
        expect(generatedTokens).toContain(expectedHex);
      }
    }

    expect(ability).toContain('this.mainWindow?.setWindowBackgroundColor(surfaceColor)');
    expect(ability).toContain("navigationBarColor: '#00000000'");
    expect(ability).toContain('navigationBarContentColor: barContentColor');
    expect(index.match(/\.backgroundColor\(this\.colors\.surface\)\s*\n\s*\.expandSafeArea\(\[SafeAreaType\.SYSTEM\], \[SafeAreaEdge\.TOP, SafeAreaEdge\.BOTTOM\]\)/g)).toHaveLength(3);
    expect(home).toMatch(/\.backgroundColor\(this\.colors\.surface\)\s*\n\s*\.expandSafeArea\(\[SafeAreaType\.SYSTEM\], \[SafeAreaEdge\.TOP, SafeAreaEdge\.BOTTOM\]\)/);
    expect(home).toContain(".width('100%').layoutWeight(1).clip(this.showBottomTabBar || this.showGlobalMusicMiniPlayer)");
    expect(notes).toContain('backgroundColor: this.colors.surface,');
  });
});
