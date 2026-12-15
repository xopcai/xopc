import * as Dialog from '@radix-ui/react-dialog';
import type { HomeEveningCandidate } from '@xopcai/gateway-contract';
import { Loader2, Mic, MicOff, Moon, Sparkles, X } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { appendTranscriptToDraft } from '@/features/chat/composer/append-transcript-to-draft';
import { useRealtimeVoice } from '@/features/voice/realtime/use-realtime-voice';
import { messages } from '@/i18n/messages';
import { formatMediumDateTime } from '@/lib/date-formatters';
import {
  draftOvernightTask,
  startOvernightTask,
  type OvernightDraftResponse,
  type OvernightTemplateInfo,
} from './overnight-api';

type TemplateId = OvernightTemplateInfo['id'];

const TEMPLATE_OPTIONS: Array<{ id: TemplateId; zh: string; en: string }> = [
  { id: 'research_brief', zh: '调研简报 / 资料整理', en: 'Research brief / synthesis' },
  { id: 'weekly_digest', zh: '项目 / 团队周报汇总', en: 'Weekly digest' },
  { id: 'competitor_scan', zh: '竞品动态与发布追踪', en: 'Competitor scan' },
  { id: 'data_synthesis', zh: '多源数据汇总与分析', en: 'Data synthesis' },
  { id: 'code_audit', zh: '只读代码审查与评估', en: 'Read-only code audit' },
];

export function EveningDelegationCard({
  candidates,
  language,
  onStarted,
}: {
  candidates: readonly HomeEveningCandidate[];
  language: 'en' | 'zh';
  onStarted: (taskId: string) => void;
}) {
  const zh = language === 'zh';
  const inputRef = useRef<HTMLInputElement>(null);
  const [objective, setObjective] = useState('');
  const [templateId, setTemplateId] = useState<TemplateId>('research_brief');
  const [drafting, setDrafting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [draft, setDraft] = useState<OvernightDraftResponse | null>(null);
  const [criteriaText, setCriteriaText] = useState('');
  const [maxCostUsd, setMaxCostUsd] = useState('2');
  const [error, setError] = useState<string | null>(null);

  const chatMessages = messages(language).chat;
  const voice = useRealtimeVoice({
    disabled: drafting || starting,
    chat: chatMessages,
    onTranscript: (transcript) => {
      setObjective((current) => appendTranscriptToDraft(current, transcript));
      window.setTimeout(() => inputRef.current?.focus(), 0);
    },
  });
  const voicePhase = voice?.phase ?? 'idle';
  const voiceActive = Boolean(voice?.voiceActive);

  const handleToggleVoice = () => {
    if (voicePhase === 'recording') {
      voice?.confirmVoiceInput?.();
    } else if (voicePhase === 'idle') {
      inputRef.current?.focus();
      void voice?.startVoiceInput?.();
    } else if (voicePhase === 'error') {
      voice?.retryVoiceInput?.();
    } else {
      voice?.cancelVoiceInput?.();
    }
  };

  const runDraft = async (nextObjective: string, nextTemplateId: TemplateId) => {
    const trimmed = nextObjective.trim();
    if (!trimmed || drafting) return;
    if (voiceActive) voice?.cancelVoiceInput?.();
    setDrafting(true);
    setError(null);
    try {
      const res = await draftOvernightTask({
        objective: trimmed,
        templateId: nextTemplateId,
        locale: language,
      });
      setDraft(res);
      setCriteriaText(res.contract.acceptanceCriteria.join('\n'));
      const micro = res.contract.delegationPolicy?.budget?.maxCostMicrousd ?? 2_000_000;
      setMaxCostUsd(String(Number((micro / 1_000_000).toFixed(2))));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDrafting(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void runDraft(objective, templateId);
  };

  const handleConfirmStart = async () => {
    if (!draft) return;
    const parsedUsd = Number(maxCostUsd);
    if (!Number.isFinite(parsedUsd) || parsedUsd <= 0 || parsedUsd > 100) {
      setError(zh ? '预算上限需在 0.1 到 100 USD 之间' : 'Budget cap must be between 0.1 and 100 USD');
      return;
    }
    setStarting(true);
    setError(null);
    try {
      const maxCostMicrousd = Math.round(parsedUsd * 1_000_000);
      const criteria = criteriaText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      const title = draft.contract.objective.slice(0, 80);
      const started = await startOvernightTask({
        idempotencyKey: `overnight-${crypto.randomUUID()}`,
        title,
        dueAt: draft.dueAt,
        locale: language,
        contract: {
          ...draft.contract,
          acceptanceCriteria: criteria.length > 0 ? criteria : draft.contract.acceptanceCriteria,
          delegationPolicy: {
            ...draft.contract.delegationPolicy,
            executionMode: 'overnight',
            budget: {
              ...draft.contract.delegationPolicy?.budget,
              ...(maxCostMicrousd ? { maxCostMicrousd } : {}),
            },
            scope: {
              outboxPolicy: 'stage_all_external',
              ...draft.contract.delegationPolicy?.scope,
            },
          },
        },
      });
      setDraft(null);
      setObjective('');
      onStarted(started.model.task.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  };

  return (
    <>
      <section className="rounded-xl border border-edge bg-surface-panel p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Moon className="size-4 text-accent-fg" aria-hidden />
            <h2 className="text-sm font-semibold tracking-tight text-fg">
              {zh ? '傍晚过夜委托' : 'Delegate overnight'}
            </h2>
          </div>
          <span className="text-xs text-fg-muted">
            {zh ? '硬预算保护 · 外部写入进 Outbox · 明早 08:30 交付包' : 'Budget guard · Outbox staging · Morning 08:30 pack'}
          </span>
        </div>

        {candidates.length > 0 ? (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {candidates.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                disabled={drafting || starting}
                onClick={() => {
                  setObjective(candidate.objective);
                  setTemplateId(candidate.templateId);
                  void runDraft(candidate.objective, candidate.templateId);
                }}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-edge bg-surface px-2.5 py-1 text-xs text-fg transition-colors hover:bg-surface-hover disabled:opacity-50"
              >
                <Sparkles className="size-3 shrink-0 text-accent-fg" aria-hidden />
                <span className="truncate">{candidate.title}</span>
              </button>
            ))}
          </div>
        ) : null}

        <form onSubmit={handleSubmit} className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <input
              ref={inputRef}
              type="text"
              value={objective}
              onChange={(event) => setObjective(event.target.value)}
              placeholder={zh ? '一句话交出今晚要整理的调研或报告，例如：整理 Q1 渠道资料成简报…' : 'Describe an overnight brief or report to prepare by 08:30…'}
              className="h-9 w-full rounded-lg border border-edge bg-surface px-3 text-sm text-fg placeholder:text-fg-muted focus:border-accent focus:outline-none"
            />
          </div>
          <div className="w-full sm:w-44">
            <Select
              value={templateId}
              aria-label={zh ? '选择过夜模板' : 'Overnight template'}
              onChange={(event) => setTemplateId(event.target.value as TemplateId)}
            >
              {TEMPLATE_OPTIONS.map((opt) => (
                <SelectOption key={opt.id} value={opt.id}>
                  {zh ? opt.zh : opt.en}
                </SelectOption>
              ))}
            </Select>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant={voiceActive ? 'primary' : 'ghost'}
              className="size-9 rounded-lg p-0"
              title={voicePhase === 'recording' ? (zh ? '完成语音口述' : 'Finish voice dictation') : (zh ? '语音口述委托' : 'Voice delegation')}
              aria-label={voicePhase === 'recording' ? (zh ? '完成语音口述' : 'Finish voice dictation') : (zh ? '语音口述委托' : 'Voice delegation')}
              aria-pressed={voiceActive}
              disabled={drafting || starting}
              onClick={handleToggleVoice}
            >
              {voicePhase === 'transcribing'
                ? <Loader2 className="size-4 animate-spin" aria-hidden />
                : voiceActive
                  ? <MicOff className="size-4" aria-hidden />
                  : <Mic className="size-4" aria-hidden />}
            </Button>
            <Button
              type="submit"
              variant="primary"
              className="h-9 gap-1.5 whitespace-nowrap px-3 text-xs"
              disabled={drafting || !objective.trim()}
            >
              {drafting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
              {zh ? '起草委托单' : 'Draft delegation'}
            </Button>
          </div>
        </form>

        {voiceActive ? (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/30 bg-accent-soft/50 px-3 py-1.5 text-xs text-fg">
            <span className="min-w-0 flex-1 truncate">
              {voice?.partialTranscript
                ? voice.partialTranscript
                : voicePhase === 'transcribing'
                  ? (zh ? '正在转写语音委托…' : 'Transcribing voice delegation…')
                  : (zh ? `正在听写（${voice?.elapsedLabel ?? '0:00'}）…` : `Listening (${voice?.elapsedLabel ?? '0:00'})…`)}
            </span>
            <Button
              type="button"
              variant="ghost"
              className="h-6 px-2 text-xs"
              onClick={() => voice?.cancelVoiceInput?.()}
            >
              {zh ? '取消' : 'Cancel'}
            </Button>
          </div>
        ) : null}

        {voice?.error ? (
          <p role="alert" className="mt-2 text-xs text-danger">{voice.error}</p>
        ) : null}

        {error && !draft ? (
          <p role="alert" className="mt-2 text-xs text-danger">{error}</p>
        ) : null}
      </section>

      <Dialog.Root open={Boolean(draft)} onOpenChange={(open) => { if (!open) { setDraft(null); setError(null); } }}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(38rem,calc(100dvh-2rem))] w-[min(42rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-float focus:outline-none">
            <div className="flex shrink-0 items-start justify-between gap-4 border-b border-edge px-5 py-4">
              <div className="min-w-0 flex-1">
                <Dialog.Title className="text-base font-semibold text-fg">
                  {zh ? '确认过夜委托单' : 'Confirm overnight delegation'}
                </Dialog.Title>
                <Dialog.Description className="mt-1 text-xs text-fg-muted">
                  {draft
                    ? (zh
                      ? `截止时间：${formatMediumDateTime(draft.dueAt, language)} · 所有外部发送自动暂存 Outbox`
                      : `Deadline: ${formatMediumDateTime(draft.dueAt, language)} · All external writes stage into Outbox`)
                    : ''}
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <Button type="button" variant="ghost" className="-mr-2 -mt-1 size-8 shrink-0 rounded-lg p-0" aria-label={zh ? '关闭' : 'Close'}>
                  <X className="size-4" aria-hidden />
                </Button>
              </Dialog.Close>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {error ? (
                <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
                  {error}
                </div>
              ) : null}
              <div>
                <label className="block text-xs font-semibold text-fg-muted">
                  {zh ? '委托目标' : 'Objective'}
                </label>
                <p className="mt-1 rounded-lg border border-edge bg-surface p-3 text-sm text-fg">
                  {draft?.contract.objective}
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="overnight-budget-usd" className="block text-xs font-semibold text-fg-muted">
                    {zh ? '预算上限（USD，80% 自动交阶段稿）' : 'Budget cap (USD, 80% partial handoff)'}
                  </label>
                  <input
                    id="overnight-budget-usd"
                    type="number"
                    min="0.1"
                    step="0.5"
                    value={maxCostUsd}
                    onChange={(event) => setMaxCostUsd(event.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-edge bg-surface px-3 text-sm text-fg focus:border-accent focus:outline-none"
                  />
                </div>
                <div>
                  <span className="block text-xs font-semibold text-fg-muted">
                    {zh ? '系统强制安全边界' : 'System-enforced guardrails'}
                  </span>
                  <p className="mt-1 rounded-lg border border-edge bg-surface-subtle px-3 py-2 text-xs text-fg-muted">
                    {zh ? '禁止 git push / 删文件 / 付款；邮件与消息仅存 Outbox 草稿' : 'Blocks git push, delete, payment; stages emails & messages in Outbox'}
                  </p>
                </div>
              </div>

              <div>
                <label htmlFor="overnight-criteria" className="block text-xs font-semibold text-fg-muted">
                  {zh ? '可核验验收标准（每行一条，可微调）' : 'Verifiable acceptance criteria (one per line)'}
                </label>
                <textarea
                  id="overnight-criteria"
                  rows={5}
                  value={criteriaText}
                  onChange={(event) => setCriteriaText(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-edge bg-surface p-3 text-sm leading-6 text-fg focus:border-accent focus:outline-none"
                />
              </div>
            </div>

            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-edge px-5 py-3">
              <Dialog.Close asChild>
                <Button type="button" variant="ghost">{zh ? '取消' : 'Cancel'}</Button>
              </Dialog.Close>
              <Button
                type="button"
                variant="primary"
                className="gap-1.5"
                disabled={starting}
                onClick={() => void handleConfirmStart()}
              >
                {starting ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Moon className="size-4" aria-hidden />}
                {zh ? '确认并今晚开跑' : 'Confirm & run overnight'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
