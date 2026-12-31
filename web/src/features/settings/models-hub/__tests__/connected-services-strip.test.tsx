// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConnectedServicesStrip } from '../connected-services-strip';
import type { ConnectedProvidersData } from '../connected-providers-grid';

const swrState = vi.hoisted((): { data: unknown } => ({ data: undefined }));
vi.mock('swr', () => ({ default: () => ({ data: swrState.data }) }));

describe('ConnectedServicesStrip', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    swrState.data = undefined;
  });

  it('renders connected service pills with Credits for XOPC Cloud and invokes callbacks', () => {
    swrState.data = {
      balance: { availableCreditMicro: '24800000' },
    };
    const onAdd = vi.fn();
    const onManage = vi.fn();
    const onOpenCloudAccount = vi.fn();
    const data = {
      cards: [
        { id: 'xopc-cloud', name: 'XOPC Cloud', configured: true, isCustom: false, modelCount: 14 },
        { id: 'openai', name: 'OpenAI', configured: true, isCustom: false, modelCount: 12 },
      ],
      loading: false,
      builtinRows: [],
      customConfig: null,
      allModels: [],
    } as ConnectedProvidersData;

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    act(() => {
      root.render(
        <ConnectedServicesStrip
          data={data}
          zh
          onAdd={onAdd}
          onManage={onManage}
          onOpenCloudAccount={onOpenCloudAccount}
        />,
      );
    });

    const buttons = [...container.querySelectorAll('button')];
    expect(buttons).toHaveLength(3);
    expect(buttons[0].textContent).toContain('XOPC Cloud');
    expect(buttons[0].textContent).toContain('2480 Credits');
    expect(buttons[1].textContent).toContain('OpenAI');
    expect(buttons[1].textContent).toContain('12 模型');

    act(() => buttons[0].click());
    expect(onOpenCloudAccount).toHaveBeenCalledOnce();

    act(() => buttons[1].click());
    expect(onManage).toHaveBeenCalledWith('openai', false);

    act(() => buttons[2].click());
    expect(onAdd).toHaveBeenCalledOnce();
  });
});
