// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import { normalizeAgentMessages } from '@/features/chat/messages/agent-messages';
import { AsyncHandleTriggerCard } from '@/features/chat/messages/async-handle-trigger-card';
import { dedupeTaskTriggerMessages } from '@/features/chat/messages/task-trigger-messages';
import { useLocaleStore } from '@/stores/locale-store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
  useLocaleStore.setState({ language: 'en' });
});

describe('AsyncHandleTriggerCard', () => {
  it('normalizes, dedupes, and renders collapsed output that expands on demand', () => {
    useLocaleStore.setState({ language: 'zh' });
    const trigger = {
      handleId: '8f81e672-9058-4c42-b98b-63c050f82414',
      kind: 'command' as const,
      status: 'failed' as const,
      label: 'acemusic.exe service start',
      durationSec: 576.1,
      output: 'Command exited with code 1\n- requests==2.34.2',
    };

    const rows = normalizeAgentMessages([
      { role: 'task', turnId: 'run-1', asyncHandleTrigger: trigger, timestamp: 100 },
      { role: 'task', turnId: 'run-2', asyncHandleTrigger: trigger, timestamp: 110 },
      { role: 'assistant', turnId: 'run-2', startsNewBubble: true, content: 'Command failed; retrying.' },
    ]);
    expect(rows.filter((row) => row.role === 'task')).toHaveLength(1);
    expect(rows[0]?.asyncHandleTrigger).toEqual(trigger);

    const deduped = dedupeTaskTriggerMessages([
      { role: 'task', turnId: 'run-1', content: [], asyncHandleTrigger: trigger },
      { role: 'task', turnId: 'run-2', content: [], asyncHandleTrigger: trigger },
    ]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.turnId).toBe('run-2');

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root?.render(<AsyncHandleTriggerCard trigger={trigger} />));

    expect(container.querySelector('[data-async-handle-trigger]')?.textContent).toContain('后台命令执行失败');
    expect(container.textContent).toContain('acemusic.exe service start');
    expect(container.textContent).toContain('9m 36s');
    // Raw output is collapsed by default so it does not flood the chat view.
    expect(container.textContent).not.toContain('requests==2.34.2');

    const toggle = container.querySelector('button');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    act(() => toggle?.click());

    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('Command exited with code 1');
    expect(container.textContent).toContain('requests==2.34.2');
  });
});
