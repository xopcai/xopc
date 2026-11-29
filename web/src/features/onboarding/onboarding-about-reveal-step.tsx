import { ArrowRight, Check, Pencil, X } from 'lucide-react';
import { useState, type Dispatch, type SetStateAction } from 'react';

import { Loopi } from '@/components/brand/loopi';
import { Button } from '@/components/ui/button';
import type { DeepUnderstandingRun, WorkUnderstandingThread } from '@/features/work-discovery/api';
import { cn } from '@/lib/cn';

import {
  DIMENSION_LABELS,
  DOMAIN_LABELS,
  type ItemDecision,
} from './onboarding-understanding-meta';

export function OnboardingAboutRevealStep({
  zh,
  reveal,
  aboutDecisions,
  writingDecisions,
  customRules,
  calibrationAnswers,
  understandConfirming,
  setAboutDecisions,
  setWritingDecisions,
  setCustomRules,
  setCalibrationAnswers,
  onSelectThread,
}: {
  zh: boolean;
  reveal: NonNullable<DeepUnderstandingRun['result']>;
  aboutDecisions: Record<string, { decision: ItemDecision; statement: string }>;
  writingDecisions: Record<string, { decision: ItemDecision; statement: string }>;
  customRules: string[];
  calibrationAnswers: Record<string, string>;
  understandConfirming: boolean;
  setAboutDecisions: Dispatch<SetStateAction<Record<string, { decision: ItemDecision; statement: string }>>>;
  setWritingDecisions: Dispatch<SetStateAction<Record<string, { decision: ItemDecision; statement: string }>>>;
  setCustomRules: Dispatch<SetStateAction<string[]>>;
  setCalibrationAnswers: Dispatch<SetStateAction<Record<string, string>>>;
  onSelectThread: (thread: WorkUnderstandingThread) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [newRuleText, setNewRuleText] = useState('');

  const addCustomRule = () => {
    const trimmed = newRuleText.trim();
    if (!trimmed) return;
    setCustomRules((prev) => [...prev, trimmed]);
    setNewRuleText('');
  };

  return (
    <section className="space-y-5" aria-label={zh ? '确认对你的认识' : 'Review understanding'}>
      <div className="flex items-center justify-between px-1">
        <div>
          <h1 className="text-[1.5rem] font-semibold tracking-[-0.03em] text-fg">
            {zh ? '初版认识' : 'What I learned'}
          </h1>
          <p className="mt-0.5 text-xs text-fg-muted">
            {zh ? '可随时微调或关闭' : 'Edit or turn off any item.'}
          </p>
        </div>
        <Loopi variant="avatar" className="size-10 shrink-0" />
      </div>

      {reveal.aboutYou.length > 0 ? (
        <div className="xopc-apple-card space-y-1.5" style={{ animationDelay: '35ms' }}>
          <div className="px-1 text-[11px] font-medium tracking-[0.02em] text-fg-subtle">
            {zh ? '关于你' : 'About you'}
          </div>
          <div className="overflow-hidden rounded-2xl border border-edge/80 bg-surface-panel/95 shadow-surface">
            <div className="divide-y divide-edge-subtle">
              {reveal.aboutYou.map((item) => {
                const state: { decision: ItemDecision; statement: string } = aboutDecisions[item.id] ?? { decision: 'accepted', statement: item.statement };
                const domainMeta = item.domain ? DOMAIN_LABELS[item.domain] : undefined;
                const isEditing = editingId === `about:${item.id}`;
                return (
                  <div key={item.id} className={cn('px-4 py-3 transition-opacity', state.decision === 'rejected' && 'opacity-45')}>
                    {isEditing ? (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={editingDraft}
                          onChange={(e) => setEditingDraft(e.target.value)}
                          className="min-w-0 flex-1 rounded-lg border border-edge bg-surface-base px-2.5 py-1 text-sm text-fg focus:border-accent focus:outline-none"
                          autoFocus
                        />
                        <Button
                          type="button"
                          onClick={() => {
                            const nextText = editingDraft.trim();
                            if (nextText) setAboutDecisions((prev) => ({ ...prev, [item.id]: { decision: 'edited', statement: nextText } }));
                            setEditingId(null);
                          }}
                          className="h-7 px-2.5 text-xs"
                        >
                          {zh ? '保存' : 'Save'}
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <p className={cn('text-[13.5px] text-fg', state.decision === 'rejected' && 'line-through')}>
                            {state.statement}
                          </p>
                          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-fg-subtle">
                            {domainMeta ? <span>{zh ? domainMeta.zh : domainMeta.en}</span> : null}
                            {item.sourceIds && item.sourceIds.length >= 2 ? (
                              <span className="text-accent-fg">{zh ? `${item.sourceIds.length} 源印证` : `${item.sourceIds.length} sources`}</span>
                            ) : null}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => setAboutDecisions((prev) => ({ ...prev, [item.id]: { decision: 'accepted', statement: state.statement } }))}
                            aria-label={zh ? '确认' : 'Confirm'}
                            className={cn('rounded-lg p-1.5 transition-colors', state.decision !== 'rejected' ? 'text-accent-fg' : 'text-fg-subtle hover:text-fg')}
                          >
                            <Check className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => { setEditingId(`about:${item.id}`); setEditingDraft(state.statement); }}
                            aria-label={zh ? '改一句' : 'Edit'}
                            className="rounded-lg p-1.5 text-fg-subtle transition-colors hover:text-fg"
                          >
                            <Pencil className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setAboutDecisions((prev) => ({ ...prev, [item.id]: { decision: 'rejected', statement: state.statement } }))}
                            aria-label={zh ? '不准确' : 'Reject'}
                            className={cn('rounded-lg p-1.5 transition-colors', state.decision === 'rejected' ? 'text-danger' : 'text-fg-subtle hover:text-danger')}
                          >
                            <X className="size-3.5" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      <div className="xopc-apple-card space-y-1.5" style={{ animationDelay: '75ms' }}>
        <div className="px-1 text-[11px] font-medium tracking-[0.02em] text-fg-subtle">
          {zh ? '写作与表达' : 'Writing style'}
        </div>
        <div className="overflow-hidden rounded-2xl border border-edge/80 bg-surface-panel/95 shadow-surface">
          <div className="divide-y divide-edge-subtle">
            {reveal.writingPreferences.map((pref) => {
              const state: { decision: ItemDecision; statement: string } = writingDecisions[pref.id] ?? { decision: 'accepted', statement: pref.statement };
              const dimLabel = DIMENSION_LABELS[pref.dimension];
              const isEditing = editingId === `writing:${pref.id}`;
              return (
                <div key={pref.id} className={cn('px-4 py-3 transition-opacity', state.decision === 'rejected' && 'opacity-45')}>
                  {isEditing ? (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={editingDraft}
                        onChange={(e) => setEditingDraft(e.target.value)}
                        className="min-w-0 flex-1 rounded-lg border border-edge bg-surface-base px-2.5 py-1 text-sm text-fg focus:border-accent focus:outline-none"
                        autoFocus
                      />
                      <Button
                        type="button"
                        onClick={() => {
                          const nextText = editingDraft.trim();
                          if (nextText) setWritingDecisions((prev) => ({ ...prev, [pref.id]: { decision: 'edited', statement: nextText } }));
                          setEditingId(null);
                        }}
                        className="h-7 px-2.5 text-xs"
                      >
                        {zh ? '保存' : 'Save'}
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <span className="mr-2 rounded-md bg-surface-inset px-1.5 py-0.5 text-[11px] font-medium text-fg-muted">
                          {zh ? dimLabel.zh : dimLabel.en}
                        </span>
                        <span className={cn('text-[13.5px] text-fg', state.decision === 'rejected' && 'line-through')}>
                          {state.statement}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => setWritingDecisions((prev) => ({ ...prev, [pref.id]: { decision: 'accepted', statement: state.statement } }))}
                          aria-label={zh ? '启用' : 'Enable'}
                          className={cn('rounded-lg p-1.5 transition-colors', state.decision !== 'rejected' ? 'text-accent-fg' : 'text-fg-subtle hover:text-fg')}
                        >
                          <Check className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => { setEditingId(`writing:${pref.id}`); setEditingDraft(state.statement); }}
                          aria-label={zh ? '编辑' : 'Edit'}
                          className="rounded-lg p-1.5 text-fg-subtle transition-colors hover:text-fg"
                        >
                          <Pencil className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setWritingDecisions((prev) => ({ ...prev, [pref.id]: { decision: 'rejected', statement: state.statement } }))}
                          aria-label={zh ? '禁用' : 'Disable'}
                          className={cn('rounded-lg p-1.5 transition-colors', state.decision === 'rejected' ? 'text-danger' : 'text-fg-subtle hover:text-danger')}
                        >
                          <X className="size-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
              {customRules.map((rule, idx) => (
                <span
                  key={`${rule}-${idx}`}
                  className="inline-flex items-center gap-1 rounded-full bg-surface-inset px-2.5 py-0.5 text-xs text-fg"
                >
                  <span>{rule}</span>
                  <button type="button" onClick={() => setCustomRules((prev) => prev.filter((_, i) => i !== idx))} aria-label={zh ? '移除' : 'Remove'}>
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              <input
                type="text"
                value={newRuleText}
                onChange={(e) => setNewRuleText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    addCustomRule();
                  }
                }}
                placeholder={zh ? '+ 补充一条要求…' : '+ Add a rule…'}
                className="min-w-[12rem] flex-1 bg-transparent text-xs text-fg placeholder:text-fg-subtle focus:outline-none"
              />
            </div>
          </div>
        </div>
      </div>

      {reveal.workThreads.length > 0 ? (
        <div className="xopc-apple-card space-y-1.5" style={{ animationDelay: '115ms' }}>
          <div className="px-1 text-[11px] font-medium tracking-[0.02em] text-fg-subtle">
            {zh ? '近期主线' : 'Active threads'}
          </div>
          <div className="overflow-hidden rounded-2xl border border-edge/80 bg-surface-panel/95 shadow-surface">
            <div className="divide-y divide-edge-subtle">
              {reveal.workThreads.slice(0, 3).map((thread) => (
                <button
                  key={thread.id}
                  type="button"
                  disabled={understandConfirming}
                  onClick={() => onSelectThread(thread)}
                  className="group flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-hover/45 active:scale-[0.995]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] font-medium text-fg group-hover:text-accent-fg">{thread.title}</div>
                    <div className="mt-0.5 truncate text-xs text-fg-muted">{thread.summary}</div>
                  </div>
                  <ArrowRight className="size-4 shrink-0 text-fg-subtle transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-accent-fg" aria-hidden />
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {reveal.calibrationQuestions.length > 0 ? (
        <div className="xopc-apple-card rounded-2xl border border-edge/80 bg-surface-panel/95 p-4 shadow-surface" style={{ animationDelay: '145ms' }}>
          {reveal.calibrationQuestions.slice(0, 1).map((q) => (
            <div key={q.id} className="space-y-2.5">
              <p className="text-xs font-medium text-fg">{q.question}</p>
              {q.options?.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {q.options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setCalibrationAnswers((prev) => ({ ...prev, [q.id]: opt }))}
                      className={cn(
                        'rounded-full border px-3 py-1 text-xs transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97]',
                        calibrationAnswers[q.id] === opt
                          ? 'border-accent/60 bg-accent-soft text-accent-fg'
                          : 'border-edge bg-surface-base/60 text-fg-muted hover:text-fg',
                      )}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
