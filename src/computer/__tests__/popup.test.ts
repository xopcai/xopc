import { describe, expect, it, vi } from 'vitest';

import { selectNativeOption } from '../popup.js';
import type { ComputerProgramHost } from '../program-runtime.js';

const popup = { role: 'AXPopUpButton', ref: 'e1', element_index: '1', label: 'Display mode',
  value: 'Auto', semanticActions: ['activate'] };
const menu = { role: 'AXMenu', ref: 'e2', element_index: '2', parent_index: '1' };
const option = { role: 'AXMenuItem', ref: 'e3', parent_index: '2', label: 'Manual', semanticActions: ['activate'] };
const initial = { snapshotId: 'initial', truncated: false, elements: [popup] };
const signal = new AbortController().signal;
const args = { snapshotId: 'initial', ref: 'e1', label: 'Manual' };

describe('selectNativeOption', () => {
  it('uses the intended popup subtree and waits for dismissal before returning a selected snapshot', async () => {
    const open = { snapshotId: 'open', truncated: false, elements: [popup, menu, option,
      { ...option, ref: 'other', parent_index: '20' }] };
    const current = { ...popup, value: 'Manual' };
    const selected = { snapshotId: 'ready', truncated: false, elements: [current] };
    const host = vi.fn<ComputerProgramHost>().mockResolvedValueOnce(open)
      .mockResolvedValueOnce({ ...open, snapshotId: 'closing', elements: [current, menu, option] })
      .mockResolvedValueOnce(selected);
    await expect(selectNativeOption(args, host, { signal, remainingInputs: 2, state: () => initial }))
      .resolves.toMatchObject({ status: 'selected', snapshotId: 'ready' });
    expect(host.mock.calls).toEqual([
      ['act', { snapshotId: 'initial', action: { kind: 'activate', ref: 'e1' } }, signal],
      ['act', { snapshotId: 'open', action: { kind: 'activate', ref: 'e3' } }, signal],
      ['observe', {}, signal],
    ]);
  });

  it('checks coverage and budget before opening and declines duplicate options', async () => {
    const host = vi.fn<ComputerProgramHost>();
    await expect(selectNativeOption(args, host, { signal, remainingInputs: 2, state: () => ({ ...initial, truncated: true }) }))
      .resolves.toMatchObject({ status: 'observation_required' });
    await expect(selectNativeOption(args, host, { signal, remainingInputs: 1, state: () => initial }))
      .rejects.toThrow('COMPUTER_ACTION_BUDGET');
    expect(host).not.toHaveBeenCalled();

    const open = { ...initial, snapshotId: 'open', elements: [popup, menu, option, { ...option, ref: 'e4' }] };
    host.mockResolvedValueOnce(open);
    await expect(selectNativeOption(args, host, { signal, remainingInputs: 2, state: () => initial }))
      .resolves.toMatchObject({ status: 'observation_required', snapshotId: 'open' });
    expect(host).toHaveBeenCalledTimes(1);
  });
});
