// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { UnifiedDiffView } from '../unified-diff-view';

describe('UnifiedDiffView', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('renders classified diff lines with semantic styling tokens', () => {
    const diff = [
      'diff --git a/src/app.ts b/src/app.ts',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,2 +1,2 @@',
      '-export const a = 1;',
      '+export const a = 2;',
      ' export const b = 3;',
    ].join('\n');

    act(() => {
      root.render(<UnifiedDiffView diff={diff} />);
    });

    const lines = Array.from(container.querySelectorAll('div > div > div'));
    const findLine = (text: string) => lines.find((el) => el.textContent === text);

    expect(findLine('diff --git a/src/app.ts b/src/app.ts')?.className).toContain('font-semibold');
    expect(findLine('@@ -1,2 +1,2 @@')?.className).toContain('bg-accent-soft');
    expect(findLine('+export const a = 2;')?.className).toContain('bg-success-soft');
    expect(findLine('-export const a = 1;')?.className).toContain('bg-danger-soft');
    expect(container.textContent).toContain('export const b = 3;');
  });

  it('returns null for empty diff input', () => {
    act(() => {
      root.render(<UnifiedDiffView diff="" />);
    });
    expect(container.firstChild).toBeNull();
  });
});
