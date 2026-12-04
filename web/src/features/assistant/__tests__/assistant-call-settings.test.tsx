// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AssistantCallSettings } from '../assistant-call-settings';

vi.mock('@/components/ui/popover-select', () => ({
  Select: ({ children, ...props }: import('react').SelectHTMLAttributes<HTMLSelectElement>) => <select {...props}>{children}</select>,
  SelectOption: ({ children, ...props }: import('react').OptionHTMLAttributes<HTMLOptionElement>) => <option {...props}>{children}</option>,
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('shows a published Cloud realtime model without a global model and saves its per-Ada selection', async () => {
  const save = vi.fn(async () => true);
  await act(async () => root.render(<AssistantCallSettings preferences={{ naturalModel: 'xopc-cloud/realtime' }}
    settings={{ credentialSource: 'env', defaultForNatural: true, voice: 'default', legacyModel: null,
      naturalModels: [{ id: 'xopc-cloud/realtime', name: 'XOPC Cloud Realtime', tools: false }] }}
    failed={false} disabled={false} zh onChange={save} />));
  expect(container.querySelector('[aria-label="通话引擎"]')).toBeNull();
  const select = container.querySelector<HTMLSelectElement>('[aria-label="自然语音模型"]')!;
  expect([...select.options].map(option => option.textContent)).toContain('XOPC Cloud Realtime · 仅对话');
  expect(container.textContent).toContain('不能交办任务');
  expect(container.textContent).not.toContain('不可用');
  await act(async () => { select.value = 'inherit'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(save).toHaveBeenLastCalledWith({ naturalModel: null });
  await act(async () => { select.value = 'xopc-cloud/realtime'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(save).toHaveBeenLastCalledWith({ naturalModel: 'xopc-cloud/realtime' });
});
