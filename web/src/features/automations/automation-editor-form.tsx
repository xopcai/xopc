import { ChevronDown } from 'lucide-react';
import { useEffect, useMemo, type Dispatch, type SetStateAction } from 'react';

import { DateTimePicker } from '@/components/ui/date-time-picker';
import { FormField as Field } from '@/components/ui/form-field';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { TimePicker } from '@/components/ui/time-picker';
import { AiTextAssistButton } from '@/features/ai-assist/ai-text-assist-button';
import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import { ModelSelector } from '@/features/chat/model/model-selector';
import type { Project } from '@/features/projects/api';
import { cn } from '@/lib/cn';
import type { StoredLanguage } from '@/lib/storage';

import type { AutomationSafetyMode, AutomationTaskOption } from './automation-api';
import { AutomationAssigneeSelect } from './automation-assignee-select';
import {
  automationIntervalMs,
  convertAutomationIntervalValue,
  formatAutomationDuration,
  formatAutomationInterval,
  formatAutomationRelativeDateTime,
  type AutomationIntervalUnit,
} from './automation-display';
import {
  INTERVAL_PRESETS,
  payloadMatchIsValid,
  type ActionMode,
  type FormState,
  type TriggerMode,
} from './automation-form';
import { actionModeLabel, inputClass, Section } from './automation-workspace-helpers';
import type { AutomationsMessages } from './automation-workspace.types';
import { SchedulePreview } from './schedule-preview';

export function ManagedScheduleForm({
  form,
  setForm,
  labels,
}: {
  form: FormState;
  setForm: Dispatch<SetStateAction<FormState>>;
  labels: AutomationsMessages;
}) {
  const update = (patch: Partial<FormState>) => setForm((previous) => ({ ...previous, ...patch }));
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-5">
      <Section title={labels.form.trigger} />
      <Select aria-label={labels.form.trigger} className={inputClass} value={form.triggerMode} onChange={(event) => update({ triggerMode: event.target.value as TriggerMode })}>
        <SelectOption value="daily">{labels.trigger.daily}</SelectOption>
        <SelectOption value="weekly">{labels.trigger.weekly}</SelectOption>
        <SelectOption value="interval">{labels.trigger.interval}</SelectOption>
        <SelectOption value="cron">{labels.trigger.customCron}</SelectOption>
      </Select>
      {form.triggerMode === 'daily' || form.triggerMode === 'weekly' ? (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label={labels.form.time}><TimePicker value={form.time} onChange={(time) => update({ time })} ariaLabel={labels.form.time} /></Field>
          {form.triggerMode === 'weekly' ? (
            <Field label={labels.form.day}>
              <Select className={inputClass} value={form.weekday} onChange={(event) => update({ weekday: event.target.value })}>
                <SelectOption value="1">{labels.weekdays.monday}</SelectOption>
                <SelectOption value="2">{labels.weekdays.tuesday}</SelectOption>
                <SelectOption value="3">{labels.weekdays.wednesday}</SelectOption>
                <SelectOption value="4">{labels.weekdays.thursday}</SelectOption>
                <SelectOption value="5">{labels.weekdays.friday}</SelectOption>
                <SelectOption value="6">{labels.weekdays.saturday}</SelectOption>
                <SelectOption value="0">{labels.weekdays.sunday}</SelectOption>
              </Select>
            </Field>
          ) : null}
        </div>
      ) : null}
      {form.triggerMode === 'interval' ? (
        <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
          <Field label={labels.form.intervalEvery}>
            <input className={inputClass} type="number" min="1" value={form.intervalValue} onChange={(event) => update({ intervalValue: event.target.value })} />
          </Field>
          <Field label={labels.form.intervalUnits.minute}>
            <Select className={inputClass} value={form.intervalUnit} onChange={(event) => update({ intervalUnit: event.target.value as AutomationIntervalUnit })}>
              <SelectOption value="minute">{labels.form.intervalUnits.minute}</SelectOption>
              <SelectOption value="hour">{labels.form.intervalUnits.hour}</SelectOption>
              <SelectOption value="day">{labels.form.intervalUnits.day}</SelectOption>
              <SelectOption value="week">{labels.form.intervalUnits.week}</SelectOption>
            </Select>
          </Field>
        </div>
      ) : null}
      {form.triggerMode === 'cron' ? (
        <div className="mt-4"><Field label={labels.form.expression}><input className={inputClass} value={form.cronExpr} onChange={(event) => update({ cronExpr: event.target.value })} /></Field></div>
      ) : null}
    </div>
  );
}

export function AutomationForm({
  form,
  labels,
  setForm,
  projects,
  agentOptions,
  agentsLoading,
  defaultAgentId,
  taskOptions,
  tasksLoading,
  language,
  projectLocked = false,
}: {
  form: FormState;
  labels: AutomationsMessages;
  setForm: Dispatch<SetStateAction<FormState>>;
  projects: Project[];
  agentOptions: ChatAgentOption[];
  agentsLoading: boolean;
  defaultAgentId: string;
  taskOptions: AutomationTaskOption[];
  tasksLoading: boolean;
  language: StoredLanguage;
  projectLocked?: boolean;
}) {
  const update = (patch: Partial<FormState>) => setForm((prev) => ({ ...prev, ...patch }));
  const intervalMs = automationIntervalMs(form.intervalValue, form.intervalUnit);
  const intervalPreviewNow = Date.now();
  const intervalPreviewTimes = [1, 2, 3].map((step) => (
    formatAutomationRelativeDateTime(intervalPreviewNow + intervalMs * step, language, intervalPreviewNow)
  ));
  const availableTaskOptions = useMemo(
    () => taskOptions.filter((task) => task.id === form.taskId || (
      task.phase !== 'closed' && (!form.projectId || task.projectId === form.projectId)
    )),
    [form.projectId, form.taskId, taskOptions],
  );

  useEffect(() => {
    if (form.actionMode !== 'task_command' || form.agentId.trim() || !defaultAgentId) return;
    setForm((prev) => ({ ...prev, agentId: defaultAgentId }));
  }, [defaultAgentId, form.actionMode, form.agentId, setForm]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
      <div className="grid gap-4">
        <Field label={labels.form.name}>
          <input className={inputClass} value={form.name} onChange={(e) => update({ name: e.target.value })} />
        </Field>
        {form.actionMode === 'agent' ? (
          <section aria-label={labels.form.instruction} className="space-y-2">
            <div>
              <h2 className="text-sm font-semibold text-fg">{labels.form.instruction}</h2>
              <p className="mt-1 text-xs leading-5 text-fg-muted">{language === 'zh' ? '写下希望它完成的事情，以及你期待收到的结果。' : 'Describe what to do and the result you expect.'}</p>
            </div>
            <div className="flex justify-end">
              <AiTextAssistButton
                value={form.instruction}
                onApply={(instruction) => update({ instruction })}
                fieldId="automation.instruction"
                fieldLabel={labels.form.instruction}
                scenario="automation.instruction"
                locale={language}
                context={{
                  automationName: form.name,
                  automationDescription: form.description,
                  triggerMode: form.triggerMode,
                  agentId: form.agentId,
                  model: form.model,
                }}
                showLabel={false}
              />
            </div>
            <textarea aria-label={labels.form.instruction} className={cn(inputClass, 'min-h-36 resize-y leading-6')} value={form.instruction} onChange={(event) => update({ instruction: event.target.value })} />
          </section>
        ) : null}
        <section className="grid gap-3 rounded-xl border border-edge p-4">
          <Section title={labels.form.trigger} />
          <Select aria-label={labels.form.trigger} className={inputClass} value={form.triggerMode} onChange={(e) => update({ triggerMode: e.target.value as TriggerMode })}>
            <SelectOption value="manual">{labels.trigger.manual}</SelectOption>
            <SelectOption value="once">{labels.trigger.once}</SelectOption>
            <SelectOption value="daily">{labels.trigger.daily}</SelectOption>
            <SelectOption value="weekly">{labels.trigger.weekly}</SelectOption>
            <SelectOption value="interval">{labels.trigger.interval}</SelectOption>
            <SelectOption value="cron">{labels.trigger.customCron}</SelectOption>
            <SelectOption value="webhook">{labels.trigger.webhook}</SelectOption>
            <SelectOption value="taskBlocked">{labels.trigger.taskBlocked}</SelectOption>
            <SelectOption value="noteCreated">{labels.trigger.noteCreated}</SelectOption>
            <SelectOption value="sessionUpdated">{labels.trigger.sessionUpdated}</SelectOption>
            <SelectOption value="event">{labels.trigger.customEvent}</SelectOption>
          </Select>
          {form.triggerMode === 'once' ? (
            <DateTimePicker label={labels.form.onceAt} value={form.onceAt} defaultTime={form.time} onChange={(onceAt) => update({ onceAt })} />
          ) : null}
          {form.triggerMode === 'daily' || form.triggerMode === 'weekly' ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={labels.form.time}><TimePicker value={form.time} onChange={(time) => update({ time })} ariaLabel={labels.form.time} /></Field>
              {form.triggerMode === 'weekly' ? (
                <Field label={labels.form.day}>
                  <Select className={inputClass} value={form.weekday} onChange={(e) => update({ weekday: e.target.value })}>
                    <SelectOption value="1">{labels.weekdays.monday}</SelectOption>
                    <SelectOption value="2">{labels.weekdays.tuesday}</SelectOption>
                    <SelectOption value="3">{labels.weekdays.wednesday}</SelectOption>
                    <SelectOption value="4">{labels.weekdays.thursday}</SelectOption>
                    <SelectOption value="5">{labels.weekdays.friday}</SelectOption>
                    <SelectOption value="6">{labels.weekdays.saturday}</SelectOption>
                    <SelectOption value="0">{labels.weekdays.sunday}</SelectOption>
                  </Select>
                </Field>
              ) : null}
            </div>
          ) : null}
          {form.triggerMode === 'interval' ? (
            <div className="grid gap-3 rounded-lg border border-edge-subtle bg-surface-base p-3">
              <Field label={labels.form.intervalEvery}>
                <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_10rem]">
                  <input
                    className={inputClass}
                    type="number"
                    min={60_000 / automationIntervalMs(1, form.intervalUnit)}
                    step="any"
                    inputMode="decimal"
                    aria-label={labels.form.intervalEvery}
                    value={form.intervalValue}
                    onChange={(event) => update({ intervalValue: event.target.value })}
                  />
                  <Select
                    className={inputClass}
                    aria-label={language === 'zh' ? '间隔单位' : 'Interval unit'}
                    value={form.intervalUnit}
                    onChange={(event) => {
                      const intervalUnit = event.target.value as AutomationIntervalUnit;
                      update({
                        intervalValue: convertAutomationIntervalValue(form.intervalValue, form.intervalUnit, intervalUnit),
                        intervalUnit,
                      });
                    }}
                  >
                    <SelectOption value="minute">{labels.form.intervalUnits.minute}</SelectOption>
                    <SelectOption value="hour">{labels.form.intervalUnits.hour}</SelectOption>
                    <SelectOption value="day">{labels.form.intervalUnits.day}</SelectOption>
                    <SelectOption value="week">{labels.form.intervalUnits.week}</SelectOption>
                  </Select>
                </div>
              </Field>
              <div>
                <div className="text-xs font-medium text-fg-muted">{labels.form.commonIntervals}</div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {INTERVAL_PRESETS.map((preset) => {
                    const presetMs = automationIntervalMs(preset.value, preset.unit);
                    const selected = presetMs === intervalMs;
                    return (
                      <button
                        key={`${preset.value}:${preset.unit}`}
                        type="button"
                        aria-pressed={selected}
                        className={cn(
                          'rounded-full border px-2.5 py-1 text-xs transition-colors',
                          selected
                            ? 'border-accent bg-accent/10 text-accent'
                            : 'border-edge-subtle text-fg-muted hover:border-edge hover:bg-surface-hover hover:text-fg',
                        )}
                        onClick={() => update({ intervalValue: preset.value, intervalUnit: preset.unit })}
                      >
                        {formatAutomationDuration(presetMs, language)}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="rounded-lg bg-surface-panel px-3 py-2.5">
                <div className="text-sm font-medium text-fg">{formatAutomationInterval(intervalMs, language)}</div>
                <div className="mt-1 text-xs leading-5 text-fg-muted">
                  {labels.form.nextThreeRuns}：{intervalPreviewTimes.join(language === 'zh' ? '、' : ', ')}
                </div>
                <div className="mt-1 text-xs leading-5 text-fg-subtle">{labels.form.fixedIntervalHint}</div>
              </div>
            </div>
          ) : null}
          {form.triggerMode === 'cron' ? (
            <Field label={labels.form.expression}>
              <input className={inputClass} value={form.cronExpr} onChange={(e) => update({ cronExpr: e.target.value })} />
            </Field>
          ) : null}
          {form.triggerMode === 'webhook' ? (
            <Field label={labels.form.secretId}>
              <input className={inputClass} value={form.webhookSecretId} onChange={(e) => update({ webhookSecretId: e.target.value })} />
            </Field>
          ) : null}
          {form.triggerMode === 'event' ? (
            <div className="grid gap-3 rounded-lg border border-edge-subtle bg-surface-base p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={labels.form.eventType}>
                  <input className={inputClass} value={form.eventType} onChange={(event) => update({ eventType: event.target.value })} />
                </Field>
                <Field label={labels.form.eventSource}>
                  <input className={inputClass} value={form.eventSource} onChange={(event) => update({ eventSource: event.target.value })} />
                </Field>
              </div>
              <Field label={labels.form.eventPayloadMatch}>
                <textarea
                  className={cn(inputClass, 'min-h-24 resize-y font-mono text-xs')}
                  value={form.eventPayloadMatch}
                  onChange={(event) => update({ eventPayloadMatch: event.target.value })}
                  placeholder={'{\n  "status": "blocked"\n}'}
                />
                {!payloadMatchIsValid(form.eventPayloadMatch) ? (
                  <span className="text-xs text-red-700 dark:text-red-300">{labels.form.invalidJsonObject}</span>
                ) : null}
              </Field>
            </div>
          ) : null}

          <SchedulePreview form={form} onChange={update} language={language} />
        </section>
        <details className="group rounded-xl border border-edge">
          <summary className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3 text-sm font-medium text-fg focus-visible:outline-accent">
            <span>{language === 'zh' ? '执行设置' : 'Execution settings'}<span className="ml-2 text-xs font-normal text-fg-muted">{actionModeLabel(form.actionMode, labels)}</span></span>
          </summary>
          <div className="grid gap-4 border-t border-edge p-4">
            <Field label={labels.form.description}>
              <input className={inputClass} value={form.description} onChange={(e) => update({ description: e.target.value })} />
            </Field>
            {!projectLocked ? (
              <Field label={labels.form.project}>
                <Select className={inputClass} value={form.projectId} onChange={(event) => update({ projectId: event.target.value })}>
                  <SelectOption value="">{labels.form.noProject}</SelectOption>
                  {projects.map((project) => <SelectOption key={project.id} value={project.id}>{project.name}</SelectOption>)}
                </Select>
              </Field>
            ) : null}

            <Select
              className={inputClass}
              aria-label={labels.form.action}
              value={form.actionMode}
              onChange={(e) => {
                const actionMode = e.target.value as ActionMode;
                update({
                  actionMode,
                  ...(actionMode === 'task_command' ? { safetyMode: 'auto_apply' as const } : {}),
                });
              }}
            >
              <SelectOption value="agent">{labels.action.runAgent}</SelectOption>
              <SelectOption value="task_command">{labels.action.runTask}</SelectOption>
            </Select>
            <AutomationAssigneeSelect
              language={language}
              agents={agentOptions}
              defaultId={defaultAgentId}
              loading={agentsLoading}
              value={form.agentId}
              onChange={(agentId) => update({ agentId })}
            />
            {form.actionMode === 'agent' ? (
              <Field label={labels.form.model}>
                <ModelSelector
                  value={form.model}
                  onChange={(model) => update({ model })}
                  placeholder={labels.form.defaultModel}
                  emptyLabel={labels.form.defaultModel}
                  searchPlaceholder={labels.form.searchModels}
                  noMatches={labels.form.noModels}
                  allowEmpty
                  showProviderSettingsFooter
                  contentAlign="start"
                  className="w-full"
                  ariaLabel={labels.form.model}
                />
                <span className="text-xs text-fg-subtle">{labels.form.modelHint}</span>
              </Field>
            ) : form.actionMode === 'task_command' ? (
              <Field label={labels.form.task}>
                <Select
                  className={inputClass}
                  value={form.taskId}
                  onChange={(event) => update({ taskId: event.target.value })}
                  disabled={tasksLoading || availableTaskOptions.length === 0}
                >
                  {tasksLoading ? <SelectOption value="">{labels.form.loadingTasks}</SelectOption> : null}
                  {!tasksLoading && availableTaskOptions.length === 0
                    ? <SelectOption value="">{labels.form.noTasks}</SelectOption>
                    : null}
                  {availableTaskOptions.map((task) => (
                    <SelectOption key={task.id} value={task.id} disabled={task.phase === 'closed'}>
                      {task.title}{task.phase === 'closed' ? ` · ${labels.form.taskClosed}` : ''}
                    </SelectOption>
                  ))}
                </Select>
                <p className="mt-1 text-xs leading-5 text-fg-muted">{labels.form.taskContextHint}</p>
              </Field>
            ) : null}
          </div>
        </details>

        <details className="group rounded-xl border border-edge-subtle bg-surface-base">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent">
            <span className="flex min-w-0 items-center gap-2">
              <span>
                {labels.form.advanced}
                <span className="ml-2 text-xs font-normal text-fg-muted">{labels.form.advancedDescription}</span>
              </span>
            </span>
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
          </summary>
          <div className="grid gap-4 border-t border-edge-subtle p-4">
            {form.actionMode === 'agent' ? (
              <>
                <Section title={labels.form.safety} />
                <Field label={labels.form.safety}>
                  <Select
                    className={inputClass}
                    value={form.safetyMode}
                    onChange={(e) => {
                      const safetyMode = e.target.value as AutomationSafetyMode;
                      update({ safetyMode });
                    }}
                  >
                    <SelectOption value="suggest_only">{labels.safety.suggest_only}</SelectOption>
                    <SelectOption value="ask_before_apply">{labels.safety.ask_before_apply}</SelectOption>
                    <SelectOption value="auto_apply">{labels.safety.auto_apply}</SelectOption>
                  </Select>
                  <p className="mt-1 text-xs leading-5 text-fg-muted">
                    {form.safetyMode === 'suggest_only'
                      ? labels.safety.suggestOnlyDescription
                      : form.safetyMode === 'ask_before_apply'
                        ? labels.safety.askBeforeApplyDescription
                        : labels.safety.autoApplyDescription}
                  </p>
                </Field>
              </>
            ) : null}

            <Section title={labels.form.results} />
            <Field label={labels.form.conversation}>
              <Select className={inputClass} value={form.conversationMode} onChange={(e) => update({ conversationMode: e.target.value as FormState['conversationMode'] })}>
                <SelectOption value="new_session">{labels.form.newConversation}</SelectOption>
                <SelectOption value="continuous">{labels.form.continuousConversation}</SelectOption>
              </Select>
            </Field>
            <Field label={labels.form.notifications}>
              <Select className={inputClass} value={form.notificationPolicy} onChange={(e) => update({ notificationPolicy: e.target.value as FormState['notificationPolicy'] })}>
                <SelectOption value="attention">{labels.form.notifyAttention}</SelectOption>
                <SelectOption value="all">{labels.form.notifyAll}</SelectOption>
                <SelectOption value="none">{labels.form.notifyNone}</SelectOption>
              </Select>
            </Field>
            <Field label={labels.form.resultWebhookEndpoint}>
              <div className="grid gap-2">
                <input aria-label={labels.form.resultWebhookEndpoint} className={inputClass} value={form.resultWebhookEndpoint} onChange={(e) => update({ resultWebhookEndpoint: e.target.value })} />
                <input aria-label={labels.form.resultWebhookSecretId} className={inputClass} value={form.resultWebhookSecretId} onChange={(e) => update({ resultWebhookSecretId: e.target.value })} placeholder={labels.form.resultWebhookSecretId} />
              </div>
            </Field>

            <Section title={labels.form.reliability} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={labels.form.timeoutSeconds}>
                <input className={inputClass} inputMode="numeric" value={form.timeoutSeconds} onChange={(e) => update({ timeoutSeconds: e.target.value })} />
              </Field>
              <Field label={labels.form.disableAfterFailures}>
                <input className={inputClass} inputMode="numeric" value={form.disableAfterFailures} onChange={(e) => update({ disableAfterFailures: e.target.value })} />
              </Field>
            </div>
            <div className="rounded-lg border border-edge bg-surface-inset/40 px-3 py-2.5">
              <p className="text-xs font-medium text-fg">{labels.form.effectivePolicy}</p>
              <p className="mt-1 text-xs text-fg-muted">
                {labels.form.executionDeadline}: {form.timeoutSeconds || '—'}s
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-fg-subtle">
                {labels.form.downstreamTimeoutHint}
              </p>
            </div>
          </div>
        </details>
      </div>
    </div>
  );
}
