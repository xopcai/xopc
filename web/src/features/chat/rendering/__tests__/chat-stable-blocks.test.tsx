// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

const renders = vi.hoisted(() => new Map<string, number>());
vi.mock('streamdown', async importOriginal => {
  const original = await importOriginal<typeof import('streamdown')>();
  return { ...original, Block: (props: import('streamdown').BlockProps) => {
    renders.set(props.content, (renders.get(props.content) ?? 0) + 1);
    return createElement(original.Block, props);
  } };
});

import { ChatMarkdownRenderer } from '../markdown/chat-markdown-renderer';

it('does not rerender 100 completed blocks for each streaming tail delta', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(document.createElement('div'));
  const head = Array.from({ length: 100 }, (_, index) => `Completed paragraph ${index}.\n\n`).join('');
  const render = (tail: string) => act(() => root.render(
    <MemoryRouter><ChatMarkdownRenderer content={head + tail} streaming /></MemoryRouter>,
  ));
  try {
    render('Growing tail');
    const before = new Map(renders);
    expect(before.size).toBeGreaterThanOrEqual(100);
    for (let delta = 1; delta <= 10; delta++) render('Growing tail' + 'x'.repeat(delta));
    for (const [content, count] of before) {
      if (content.startsWith('Completed paragraph')) expect(renders.get(content), content).toBe(count);
    }
  } finally { act(() => root.unmount()); }
});

it('bypasses Streamdown blocks for 100KB un-fenced bare logs statically and across streaming deltas', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  renders.clear();
  const container = document.createElement('div');
  const root = createRoot(container);
  const line = '[2026-12-31 10:00:00] [stderr] FAIL src/my_module_name/test_runner_v2.ts:128 | expected <Record<string, unknown>> | $HOME/work_dir/foo_bar_baz (err_code=E_TIMEOUT_1)\n';
  const baseLog = line.repeat(Math.ceil(102_400 / line.length));
  try {
    act(() => root.render(
      <MemoryRouter><ChatMarkdownRenderer content={baseLog} streaming /></MemoryRouter>,
    ));
    expect(container.querySelector('[data-chat-log-block="true"]')).not.toBeNull();
    expect(renders.size).toBe(0);

    let growing = baseLog;
    for (let delta = 1; delta <= 10; delta++) {
      growing += `delta_${delta} ${line}`;
      act(() => root.render(
        <MemoryRouter><ChatMarkdownRenderer content={growing} streaming /></MemoryRouter>,
      ));
    }
    expect(renders.size).toBe(0);
    expect(container.querySelector('[data-chat-log-block="true"]')?.textContent).toContain('delta_10');

    // Final static commit also stays in the fast bare-log path.
    act(() => root.render(
      <MemoryRouter><ChatMarkdownRenderer content={growing} streaming={false} /></MemoryRouter>,
    ));
    expect(renders.size).toBe(0);
    expect(container.querySelector('[data-chat-log-block="true"]')).not.toBeNull();
  } finally { act(() => root.unmount()); }
});
