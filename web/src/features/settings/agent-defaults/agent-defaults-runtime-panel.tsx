import { useState } from 'react';
import { creditDecimal, parseCreditDecimal } from '@xopcai/gateway-contract';

import { NumberInput } from '@/components/ui/number-input';
import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import type { AgentDefaults } from '@/features/settings/types/agent-gateway';
import { cn } from '@/lib/cn';

import { CompactSwitch, InfoHintButton, InlineInfoTip, UnitInputFrame } from './settings-compact-ui';

const compactInputClass = 'w-full bg-transparent px-2.5 py-1.5 text-right text-sm text-fg placeholder:text-fg-subtle outline-none tabular-nums';

function positiveInt(value: string): number | undefined {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

type PromptCacheChoice = 'off' | 'short' | 'long';

function CreditRunLimitRow({
  draft,
  setDraft,
  zh,
}: {
  draft: AgentDefaults;
  setDraft: (draft: AgentDefaults) => void;
  zh: boolean;
}) {
  const [value, setValue] = useState(() => draft.runtime.cloudCreditLimitPerRunMicro
    ? creditDecimal(draft.runtime.cloudCreditLimitPerRunMicro) : '');
  const [invalid, setInvalid] = useState(false);
  const [showInfo, setShowInfo] = useState(false);

  return (
    <div className="py-3.5 first:pt-0">
      <div className="flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between md:gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <label htmlFor="runtime-cloud-credit-limit" className="text-sm font-medium text-fg">
              {zh ? '单次 Cloud 消费上限' : 'Cloud spend limit / run'}
            </label>
            <InfoHintButton
              open={showInfo}
              onToggle={() => setShowInfo((open) => !open)}
              ariaLabel={zh ? '查看计费范围说明' : 'Show spend limit details'}
              controlsId="runtime-credit-limit-help"
            />
          </div>
          <p className="mt-0.5 text-xs text-fg-subtle">
            {zh ? '达到上限后暂停运行，调整后需手动继续。' : 'Stops at the limit; continue manually after adjusting.'}
          </p>
        </div>

        <UnitInputFrame unit="Credits" invalid={invalid} className="w-full md:w-44">
          <input
            id="runtime-cloud-credit-limit"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={value}
            aria-invalid={invalid}
            placeholder={zh ? '不限制' : 'No limit'}
            className={compactInputClass}
            onChange={(event) => {
              const next = event.target.value;
              setValue(next);
              try {
                const micro = next === '' ? undefined : parseCreditDecimal(next);
                if (micro === '0' || (micro && micro.length > 15)) throw new Error('Invalid limit');
                setInvalid(false);
                setDraft({ ...draft, runtime: { ...draft.runtime, cloudCreditLimitPerRunMicro: micro } });
              } catch {
                setInvalid(true);
              }
            }}
            onBlur={() => {
              setValue(draft.runtime.cloudCreditLimitPerRunMicro
                ? creditDecimal(draft.runtime.cloudCreditLimitPerRunMicro) : '');
              setInvalid(false);
            }}
          />
        </UnitInputFrame>
      </div>

      {invalid ? (
        <p className="mt-2 text-xs text-danger-fg" role="alert">
          {zh ? '请输入大于零、最多四位小数的 Credits。无效输入不会保存。' : 'Enter positive Credits with up to four decimals. Invalid input is not saved.'}
        </p>
      ) : null}

      <InlineInfoTip id="runtime-credit-limit-help" open={showInfo} className="mt-2.5">
        {zh
          ? '模型、图片和文件语音调用共享此上限；不支持实时语音，不包含运行前后的后台调用。'
          : 'Shared by model, image, and file audio calls during a run. Excludes realtime voice and background calls outside the run.'}
      </InlineInfoTip>
    </div>
  );
}

export function AgentDefaultsRuntimePanel({
  draft,
  setDraft,
  zh,
}: {
  draft: AgentDefaults;
  setDraft: (draft: AgentDefaults) => void;
  zh: boolean;
}) {
  const activeCache: PromptCacheChoice = draft.runtime.promptCache?.mode === 'auto'
    ? (draft.runtime.promptCache?.lifetime === 'long' ? 'long' : 'short')
    : 'off';

  const setCacheChoice = (choice: PromptCacheChoice) => {
    if (choice === 'off') {
      setDraft({
        ...draft,
        runtime: {
          ...draft.runtime,
          promptCache: { mode: 'off', lifetime: draft.runtime.promptCache?.lifetime ?? 'short' },
        },
      });
      return;
    }
    setDraft({
      ...draft,
      runtime: {
        ...draft.runtime,
        promptCache: { mode: 'auto', lifetime: choice },
      },
    });
  };

  const cacheOptions: Array<{ id: PromptCacheChoice; label: string }> = [
    { id: 'off', label: zh ? '关闭' : 'Off' },
    { id: 'short', label: zh ? '短期' : 'Short' },
    { id: 'long', label: zh ? '长期' : 'Long' },
  ];

  return (
    <div className="space-y-4">
      <section className="rounded-xl bg-surface-hover/20 px-4 py-4 sm:px-5">
        <h2 className="text-sm font-semibold text-fg">
          {zh ? '安全与费用边界' : 'Guardrails & spending'}
        </h2>

        <div className="mt-3 divide-y divide-edge-subtle">
          <CreditRunLimitRow draft={draft} setDraft={setDraft} zh={zh} />

          <div className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between md:gap-4">
            <label htmlFor="runtime-max-turns" className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-fg">
                {zh ? '每次运行最多轮数' : 'Max turns per run'}
              </span>
              <span className="mt-0.5 block text-xs text-fg-subtle">
                {zh ? '留空使用系统默认值。' : 'Leave empty to use system default.'}
              </span>
            </label>
            <UnitInputFrame unit={zh ? '轮' : 'turns'} className="w-full md:w-44">
              <NumberInput
                id="runtime-max-turns"
                allowEmpty
                type="number"
                min={1}
                value={draft.runtime.maxTurns ?? ''}
                placeholder={zh ? '默认' : 'Default'}
                onChange={(event) => setDraft({
                  ...draft,
                  runtime: { ...draft.runtime, maxTurns: positiveInt(event.target.value) },
                })}
                className={compactInputClass}
              />
            </UnitInputFrame>
          </div>

          <div className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between md:gap-4">
            <label htmlFor="runtime-turn-timeout" className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-fg">
                {zh ? '单轮超时' : 'Turn timeout'}
              </span>
              <span className="mt-0.5 block text-xs text-fg-subtle">
                {zh ? '单次推理与工具调用的执行时限。' : 'Time limit for a single model turn.'}
              </span>
            </label>
            <UnitInputFrame unit="ms" className="w-full md:w-44">
              <NumberInput
                id="runtime-turn-timeout"
                allowEmpty
                type="number"
                min={1}
                value={draft.runtime.timeoutMs ?? ''}
                placeholder={zh ? '默认' : 'Default'}
                onChange={(event) => setDraft({
                  ...draft,
                  runtime: { ...draft.runtime, timeoutMs: positiveInt(event.target.value) },
                })}
                className={compactInputClass}
              />
            </UnitInputFrame>
          </div>

          <div className="flex flex-col gap-2 py-3 last:pb-0 md:flex-row md:items-center md:justify-between md:gap-4">
            <label htmlFor="runtime-max-tool-failures" className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-fg">
                {zh ? '单轮工具失败上限' : 'Max tool failures / turn'}
              </span>
              <span className="mt-0.5 block text-xs text-fg-subtle">
                {zh ? '达到失败次数后终止当前轮。' : 'Stop the current turn after repeated tool errors.'}
              </span>
            </label>
            <UnitInputFrame unit={zh ? '次' : 'fails'} className="w-full md:w-44">
              <NumberInput
                id="runtime-max-tool-failures"
                allowEmpty
                type="number"
                min={1}
                value={draft.runtime.maxToolFailuresPerTurn ?? ''}
                placeholder={zh ? '默认' : 'Default'}
                onChange={(event) => setDraft({
                  ...draft,
                  runtime: { ...draft.runtime, maxToolFailuresPerTurn: positiveInt(event.target.value) },
                })}
                className={compactInputClass}
              />
            </UnitInputFrame>
          </div>
        </div>
      </section>

      <section className="rounded-xl bg-surface-hover/20 px-4 py-4 sm:px-5">
        <h2 className="text-sm font-semibold text-fg">
          {zh ? '运行优化' : 'Performance & pilot'}
        </h2>

        <div className="mt-3 divide-y divide-edge-subtle">
          <div className="flex flex-col gap-2.5 py-3 first:pt-0 md:flex-row md:items-center md:justify-between md:gap-4">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-fg">{zh ? '提示词缓存' : 'Prompt cache'}</p>
              <p className="mt-0.5 text-xs text-fg-subtle">
                {zh ? '复用稳定上下文，降低延迟与模型费用。' : 'Reuse stable context to reduce latency and cost.'}
              </p>
            </div>
            <SlidingTabList
              className="inline-flex w-fit max-w-full shrink-0 gap-0.5 rounded-lg bg-surface-base p-1"
              role="group"
              aria-label={zh ? '提示词缓存' : 'Prompt cache'}
              indicatorClassName="rounded-md bg-surface-panel shadow-surface"
            >
              {cacheOptions.map((option) => {
                const selected = activeCache === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setCacheChoice(option.id)}
                    className={cn(
                      'whitespace-nowrap rounded-md px-3 py-1 text-xs font-medium transition-colors',
                      selected ? 'bg-surface-panel text-fg shadow-surface' : 'text-fg-muted hover:text-fg',
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </SlidingTabList>
          </div>

          <div className="flex items-center justify-between gap-4 py-3 last:pb-0">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-fg">
                  {zh ? 'Codemode 读取试点' : 'Codemode read pilot'}
                </span>
                <span className="rounded-full bg-surface-base px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                  {zh ? '试点' : 'Pilot'}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-fg-subtle">
                {zh ? '允许用脚本组合已授权的读取工具。' : 'Let agents combine authorized read tools in scripts.'}
              </p>
            </div>
            <CompactSwitch
              checked={draft.runtime.codemode?.enabled ?? false}
              onChange={(enabled) => setDraft({
                ...draft,
                runtime: { ...draft.runtime, codemode: { ...draft.runtime.codemode, enabled } },
              })}
              ariaLabel={zh ? 'Codemode 读取试点' : 'Codemode read pilot'}
            />
          </div>
        </div>
      </section>
    </div>
  );
}
