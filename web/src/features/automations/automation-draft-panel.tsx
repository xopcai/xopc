import { Pencil, Play, Sparkles } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { FormField as Field } from '@/components/ui/form-field';
import { Select, SelectOption } from '@/components/ui/popover-select';
import type { Project } from '@/features/projects/api';
import { cn } from '@/lib/cn';

import type {
  AutomationConversationMode,
  AutomationDraft,
  AutomationNotificationPolicy,
} from './automation-api';
import type { AutomationTemplate } from './automation-scenarios';
import { Info, inputClass, ReviewList } from './automation-workspace-helpers';
import type { AutomationsMessages } from './automation-workspace.types';

export function DraftPanel({
  labels,
  prompt,
  draft,
  loading,
  approved,
  publishBusy = false,
  testBusy = false,
  templates,
  projects,
  projectId,
  conversationMode,
  notificationPolicy,
  onPromptChange,
  onGenerate,
  onEdit,
  onPublish,
  onTest,
  onProjectChange,
  onConversationModeChange,
  onNotificationPolicyChange,
  onApprovedChange,
  onDiscard,
  onTemplateSelect,
  onOpenAdvanced,
  projectLocked = false,
}: {
  labels: AutomationsMessages;
  prompt: string;
  draft: AutomationDraft | null;
  loading: boolean;
  approved: boolean;
  publishBusy?: boolean;
  testBusy?: boolean;
  templates: AutomationTemplate[];
  projects: Project[];
  projectId: string;
  conversationMode: AutomationConversationMode;
  notificationPolicy: AutomationNotificationPolicy;
  onPromptChange: (value: string) => void;
  onGenerate: () => void;
  onEdit: () => void;
  onPublish: () => void;
  onTest: () => void;
  onProjectChange: (value: string) => void;
  onConversationModeChange: (value: AutomationConversationMode) => void;
  onNotificationPolicyChange: (value: AutomationNotificationPolicy) => void;
  onApprovedChange: (value: boolean) => void;
  onDiscard: () => void;
  onTemplateSelect: (template: AutomationTemplate) => void;
  onOpenAdvanced: () => void;
  projectLocked?: boolean;
}) {
  const requiresApproval = Boolean(draft && draft.simulation.requiredConfirmations.length > 0);
  return (
    <section className="rounded-lg bg-surface-base p-4">
      {!draft ? (
        <div className="mb-5 border-b border-edge-subtle pb-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-fg">{labels.draft.suggestions}</div>
              <div className="mt-1 text-xs text-fg-muted">{labels.draft.suggestionsDescription}</div>
            </div>
            <Button variant="ghost" onClick={onOpenAdvanced}>{labels.draft.advancedCreate}</Button>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {templates.map((template) => (
              <button
                type="button"
                key={template.name}
                className="rounded-lg bg-surface-panel p-3 text-left hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
                onClick={() => onTemplateSelect(template)}
              >
                <div className="text-sm font-medium text-fg">{template.name}</div>
                <div className="mt-1 line-clamp-2 text-xs text-fg-muted">{template.description}</div>
                <div className="mt-2 text-xs text-fg-muted">{labels.experience.source}: {template.source}</div>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-semibold text-fg">
            <Sparkles className="size-4 text-accent" />
            {labels.draft.title}
          </div>
          <div className="mt-1 text-sm text-fg-muted">{labels.draft.subtitle}</div>
        </div>
        <Button variant="primary" onClick={onGenerate} disabled={loading || !prompt.trim()}>
          <Sparkles className="size-4" />
          {loading ? labels.draft.generating : labels.draft.generate}
        </Button>
      </div>
      <textarea
        aria-label={labels.draft.title}
        className="mt-4 min-h-20 w-full resize-y rounded-lg border border-edge bg-surface-base px-3 py-2 text-sm text-fg outline-none focus:border-accent"
        value={prompt}
        onChange={(event) => onPromptChange(event.target.value)}
        placeholder={labels.draft.placeholder}
      />
      <div className={cn('mt-3 grid gap-3', projectLocked ? 'sm:grid-cols-2' : 'sm:grid-cols-3')}>
        {!projectLocked ? (
          <Field label={labels.draft.project}>
            <Select className={inputClass} value={projectId} onChange={(event) => onProjectChange(event.target.value)}>
              <SelectOption value="">{labels.draft.noProject}</SelectOption>
              {projects.map((project) => <SelectOption key={project.id} value={project.id}>{project.name}</SelectOption>)}
            </Select>
          </Field>
        ) : null}
        <Field label={labels.draft.conversation}>
          <Select className={inputClass} value={conversationMode} onChange={(event) => onConversationModeChange(event.target.value as AutomationConversationMode)}>
            <SelectOption value="new_session">{labels.draft.newConversation}</SelectOption>
            <SelectOption value="continuous">{labels.draft.continuousConversation}</SelectOption>
          </Select>
        </Field>
        <Field label={labels.draft.notifications}>
          <Select className={inputClass} value={notificationPolicy} onChange={(event) => onNotificationPolicyChange(event.target.value as AutomationNotificationPolicy)}>
            <SelectOption value="attention">{labels.draft.notifyAttention}</SelectOption>
            <SelectOption value="all">{labels.draft.notifyAll}</SelectOption>
            <SelectOption value="none">{labels.draft.notifyNone}</SelectOption>
          </Select>
        </Field>
      </div>
      {draft ? (
        <div className="mt-4 grid gap-3 rounded-lg bg-surface-base p-4 lg:grid-cols-[1fr_1fr]">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-fg">{draft.automation.name}</div>
            {draft.automation.description ? (
              <div className="mt-1 text-sm text-fg-muted">{draft.automation.description}</div>
            ) : null}
            <div className="mt-3 grid gap-2 text-sm">
              <Info label={labels.info.when} value={draft.simulation.triggerSummary} />
              <Info label={labels.info.run} value={draft.simulation.actionSummary} />
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold uppercase text-fg-muted">{labels.draft.review}</div>
            <ReviewList
              title={labels.draft.safety}
              items={[...draft.simulation.safetyNotes, ...draft.simulation.requiredConfirmations]}
              empty={labels.none}
            />
            <ReviewList title={labels.draft.assumptions} items={draft.assumptions} empty={labels.none} />
            <ReviewList title={labels.draft.risks} items={draft.risks} empty={labels.none} />
            {requiresApproval ? (
              <label className="mt-4 flex items-start gap-2 text-sm text-fg">
                <input
                  className="mt-1"
                  type="checkbox"
                  checked={approved}
                  onChange={(event) => onApprovedChange(event.target.checked)}
                />
                <span>{labels.draft.approval}</span>
              </label>
            ) : null}
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={onDiscard}>{labels.draft.discard}</Button>
              <Button variant="secondary" onClick={onEdit}>
                <Pencil className="size-4" />
                {labels.draft.edit}
              </Button>
              <Button variant="secondary" onClick={onTest} disabled={testBusy || publishBusy || (requiresApproval && !approved)}>
                <Play className="size-4" />
                {testBusy ? labels.draft.testing : labels.draft.testOnce}
              </Button>
              <Button variant="primary" onClick={onPublish} disabled={publishBusy || (requiresApproval && !approved)}>
                {publishBusy ? labels.feedback.working : labels.draft.publish}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
