import { describe, expect, it } from 'vitest';

import {
  DEFAULT_CLOUD_AUTOMATION_CREDIT_LIMIT_MICRO,
  resolveCloudAutomationCreditLimitMicro,
} from '../action-executor.js';
import { resolveEffectiveDisableAfterFailures } from '../automation-service.js';

describe('Cloud Cell automation guardrails', () => {
  it('applies default 30-Credit (300000 microcredit) budget only in Cloud Cell mode', () => {
    expect(resolveCloudAutomationCreditLimitMicro({})).toBeUndefined();
    expect(resolveCloudAutomationCreditLimitMicro({ XOPC_CLOUD_CELL: 'true' })).toBe(
      DEFAULT_CLOUD_AUTOMATION_CREDIT_LIMIT_MICRO,
    );
    expect(
      resolveCloudAutomationCreditLimitMicro({
        XOPC_CLOUD_CELL: 'true',
        XOPC_CLOUD_AUTOMATION_CREDIT_LIMIT_MICRO: '500000',
      }),
    ).toBe('500000');
    expect(
      resolveCloudAutomationCreditLimitMicro({
        XOPC_CLOUD_CELL: 'true',
        XOPC_CLOUD_AUTOMATION_CREDIT_LIMIT_MICRO: '0',
      }),
    ).toBeUndefined();
  });

  it('auto-pauses Cloud automations after 3 failures or 2 budget-exhausted failures while preserving explicit config', () => {
    expect(resolveEffectiveDisableAfterFailures({}, 'boom', {})).toBeUndefined();
    expect(resolveEffectiveDisableAfterFailures({}, 'boom', { XOPC_CLOUD_CELL: 'true' })).toBe(3);
    expect(
      resolveEffectiveDisableAfterFailures(
        {},
        'credit_budget_exhausted: Task Credit budget exhausted',
        { XOPC_CLOUD_CELL: 'true' },
      ),
    ).toBe(2);
    expect(
      resolveEffectiveDisableAfterFailures(
        { reliability: { disableAfterConsecutiveFailures: 5 } },
        'credit_budget_exhausted',
        { XOPC_CLOUD_CELL: 'true' },
      ),
    ).toBe(5);
  });
});
