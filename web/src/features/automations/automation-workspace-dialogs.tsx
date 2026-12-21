import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';

import { Button } from '@/components/ui/button';
import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import type { Project } from '@/features/projects/api';
import type { MessageBundle } from '@/i18n/messages';
import type { StoredLanguage } from '@/lib/storage';

import type {
  Automation,
  AutomationConversationMode,
  AutomationDraft,
  AutomationNotificationPolicy,
  AutomationRepairDraft,
  AutomationRun,
  AutomationRunEvent,
  AutomationTaskOption,
} from './automation-api';
import { DraftPanel } from './automation-draft-panel';
import { AutomationForm, ManagedScheduleForm } from './automation-editor-form';
import { initialForm, type FormState } from './automation-form';
import { AutomationQuickCreate } from './automation-quick-create';
import { RunDiagnosticsPanel } from './automation-run-diagnostics-panel';
import type { AutomationTemplate } from './automation-scenarios';
import { AutomationEditDialog } from './automation-task-card';
import type { AutomationsMessages, CreateMode } from './automation-workspace.types';
import { SchedulePreview } from './schedule-preview';

export interface AutomationWorkspaceDialogsProps {
  language: StoredLanguage;
  labels: AutomationsMessages;
  cronLabels: MessageBundle['cron'];
  projectIdParam: string;
  projectLocked: boolean;
  projects: Project[];
  agentOptions: ChatAgentOption[];
  agentsLoading: boolean;
  defaultAgentId: string;
  taskOptions: AutomationTaskOption[];
  tasksLoading: boolean;
  templates: AutomationTemplate[];
  simpleCreateOpen: boolean;
  onCloseSimpleCreate: () => void;
  onSimpleCreated: (automation: Automation) => void;
  simpleEditing: Automation | null;
  onCloseSimpleEditing: () => void;
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
  createMode: CreateMode;
  setCreateMode: Dispatch<SetStateAction<CreateMode>>;
  editingAutomation: Automation | null;
  editingDraft: boolean;
  setEditingDraft: Dispatch<SetStateAction<boolean>>;
  managedTriggerEdit: boolean;
  quickTemplate: AutomationTemplate | null;
  form: FormState;
  setForm: Dispatch<SetStateAction<FormState>>;
  formCanSubmit: boolean;
  error: string | null;
  busyAction: string | null;
  draftPrompt: string;
  setDraftPrompt: Dispatch<SetStateAction<string>>;
  draft: AutomationDraft | null;
  setDraft: Dispatch<SetStateAction<AutomationDraft | null>>;
  draftLoading: boolean;
  draftApproved: boolean;
  setDraftApproved: Dispatch<SetStateAction<boolean>>;
  draftProjectId: string;
  setDraftProjectId: Dispatch<SetStateAction<string>>;
  draftConversationMode: AutomationConversationMode;
  setDraftConversationMode: Dispatch<SetStateAction<AutomationConversationMode>>;
  draftNotificationPolicy: AutomationNotificationPolicy;
  setDraftNotificationPolicy: Dispatch<SetStateAction<AutomationNotificationPolicy>>;
  onGenerateDraft: () => void;
  onOpenDraftEditor: () => void;
  onPublishDraft: () => void;
  onTestDraft: () => void;
  onSelectTemplate: (template: AutomationTemplate) => void;
  onSubmitForm: () => void;
  runDetailOpen: boolean;
  onRunDetailOpenChange: (open: boolean) => void;
  selectedRun: AutomationRun | null;
  runEvents: AutomationRunEvent[];
  runEventsLoading: boolean;
  repairDraft: AutomationRepairDraft | null;
  repairLoading: boolean;
  repairApproved: boolean;
  setRepairApproved: Dispatch<SetStateAction<boolean>>;
  onGenerateRepairDraft: (run: AutomationRun) => void;
  onApplyRepairDraft: (run: AutomationRun) => void;
}

export function AutomationWorkspaceDialogs({
  language,
  labels,
  cronLabels,
  projectIdParam,
  projectLocked,
  projects,
  agentOptions,
  agentsLoading,
  defaultAgentId,
  taskOptions,
  tasksLoading,
  templates,
  simpleCreateOpen,
  onCloseSimpleCreate,
  onSimpleCreated,
  simpleEditing,
  onCloseSimpleEditing,
  createOpen,
  onCreateOpenChange,
  createMode,
  setCreateMode,
  editingAutomation,
  editingDraft,
  setEditingDraft,
  managedTriggerEdit,
  quickTemplate,
  form,
  setForm,
  formCanSubmit,
  error,
  busyAction,
  draftPrompt,
  setDraftPrompt,
  draft,
  setDraft,
  draftLoading,
  draftApproved,
  setDraftApproved,
  draftProjectId,
  setDraftProjectId,
  draftConversationMode,
  setDraftConversationMode,
  draftNotificationPolicy,
  setDraftNotificationPolicy,
  onGenerateDraft,
  onOpenDraftEditor,
  onPublishDraft,
  onTestDraft,
  onSelectTemplate,
  onSubmitForm,
  runDetailOpen,
  onRunDetailOpenChange,
  selectedRun,
  runEvents,
  runEventsLoading,
  repairDraft,
  repairLoading,
  repairApproved,
  setRepairApproved,
  onGenerateRepairDraft,
  onApplyRepairDraft,
}: AutomationWorkspaceDialogsProps) {
  return (
    <>
      {simpleCreateOpen ? (
        <AutomationEditDialog
          language={language}
          projectId={projectIdParam}
          onClose={onCloseSimpleCreate}
          onCreated={onSimpleCreated}
        />
      ) : null}
      {simpleEditing ? <AutomationEditDialog automation={simpleEditing} language={language} onClose={onCloseSimpleEditing} /> : null}
      <Dialog.Root open={createOpen} onOpenChange={onCreateOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-65 bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed inset-0 z-66 m-auto flex h-[min(760px,calc(100vh-2rem))] w-[min(100%-2rem,64rem)] flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-popover outline-none">
            <div className="flex items-center justify-between gap-3 border-b border-edge px-5 py-4">
              <div className="min-w-0">
                <Dialog.Title className="text-base font-semibold text-fg">
                  {createMode === 'draft'
                    ? labels.draft.title
                    : editingAutomation
                      ? labels.editTitle
                      : editingDraft
                        ? labels.draft.editTitle
                        : labels.createTitle}
                </Dialog.Title>
                <p className="mt-1 text-xs text-fg-muted">
                  {createMode === 'draft' ? labels.draft.subtitle : labels.form.createFlowHint}
                </p>
              </div>
              <Dialog.Close asChild>
                <Button variant="ghost" aria-label={labels.close}>
                  <X className="size-4" />
                </Button>
              </Dialog.Close>
            </div>
            {error ? <p role="alert" className="px-5 py-2 text-sm text-red-700 dark:text-red-300">{error}</p> : null}
            {createMode === 'draft' ? (
              <div className="min-h-0 flex-1 overflow-y-auto p-5">
                <DraftPanel
                  labels={labels}
                  prompt={draftPrompt}
                  draft={draft}
                  loading={draftLoading}
                  approved={draftApproved}
                  publishBusy={busyAction === 'draft:publish'}
                  testBusy={busyAction === 'draft:test'}
                  templates={templates}
                  projects={projects}
                  projectId={draftProjectId}
                  conversationMode={draftConversationMode}
                  notificationPolicy={draftNotificationPolicy}
                  onPromptChange={setDraftPrompt}
                  onGenerate={onGenerateDraft}
                  onEdit={onOpenDraftEditor}
                  onPublish={onPublishDraft}
                  onTest={onTestDraft}
                  onProjectChange={setDraftProjectId}
                  onConversationModeChange={setDraftConversationMode}
                  onNotificationPolicyChange={setDraftNotificationPolicy}
                  projectLocked={projectLocked}
                  onApprovedChange={setDraftApproved}
                  onDiscard={() => {
                    setDraft(null);
                    setDraftApproved(false);
                  }}
                  onTemplateSelect={(template) => {
                    onSelectTemplate(template);
                    setForm({ ...template.form, projectId: draftProjectId });
                  }}
                  onOpenAdvanced={() => {
                    setForm({
                      ...initialForm,
                      projectId: draftProjectId,
                      conversationMode: draftConversationMode,
                      notificationPolicy: draftNotificationPolicy,
                    });
                    setCreateMode('blank');
                  }}
                />
              </div>
            ) : (
              <>
                {managedTriggerEdit ? (
                  <ManagedScheduleForm form={form} setForm={setForm} labels={labels} language={language} />
                ) : createMode === 'quick' && quickTemplate ? (
                  <AutomationQuickCreate
                    form={form}
                    setForm={setForm}
                    labels={labels}
                    language={language}
                    projects={projects}
                    projectLocked={projectLocked}
                    source={quickTemplate.source}
                    requiresProject={quickTemplate.requiresProject}
                  />
                ) : (
                  <AutomationForm
                    form={form}
                    labels={labels}
                    setForm={setForm}
                    projects={projects}
                    agentOptions={agentOptions}
                    agentsLoading={agentsLoading}
                    defaultAgentId={defaultAgentId}
                    taskOptions={taskOptions}
                    tasksLoading={tasksLoading}
                    language={language}
                    projectLocked={projectLocked}
                  />
                )}
                {managedTriggerEdit || createMode === 'quick' ? (
                  <div className="max-h-40 shrink-0 overflow-y-auto px-5 pb-4">
                    <SchedulePreview form={form} onChange={(patch) => setForm((previous) => ({ ...previous, ...patch }))} language={language} />
                  </div>
                ) : null}
                <div className="flex flex-wrap justify-end gap-2 border-t border-edge px-5 py-4">
                  {createMode === 'quick' ? <Button variant="ghost" onClick={() => setCreateMode('blank')}>{labels.draft.advancedCreate}</Button> : null}
                  {editingDraft ? (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setEditingDraft(false);
                        setCreateMode('draft');
                      }}
                    >
                      {labels.cancel}
                    </Button>
                  ) : (
                    <Dialog.Close asChild>
                      <Button variant="ghost">{labels.cancel}</Button>
                    </Dialog.Close>
                  )}
                  <Button
                    variant="primary"
                    onClick={onSubmitForm}
                    disabled={!formCanSubmit || Boolean(busyAction) || (createMode === 'quick' && Boolean(quickTemplate?.requiresProject) && !form.projectId)}
                  >
                    {busyAction === 'automation:create' || busyAction === 'draft:edit' || (editingAutomation && busyAction === `automation:${editingAutomation.id}:edit`)
                      ? labels.feedback.working
                      : editingAutomation || editingDraft
                        ? labels.save
                        : labels.experience.createEnabled}
                  </Button>
                </div>
              </>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root open={runDetailOpen && Boolean(selectedRun)} onOpenChange={onRunDetailOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-65 bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-66 flex h-[min(85vh,40rem)] w-[min(100%-2rem,32rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-popover outline-none">
            <div className="flex items-center justify-between gap-3 border-b border-edge px-4 py-3">
              <Dialog.Title className="truncate text-base font-semibold text-fg">
                {selectedRun?.automationName ?? labels.dashboard.result}
              </Dialog.Title>
              <Dialog.Close asChild>
                <Button variant="ghost" aria-label={labels.close}>
                  <X className="size-4" />
                </Button>
              </Dialog.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <RunDiagnosticsPanel
                className="rounded-none border-0"
                run={selectedRun}
                events={runEvents}
                labels={labels}
                cronLabels={cronLabels}
                language={language}
                loading={runEventsLoading}
                repairDraft={repairDraft}
                repairLoading={repairLoading}
                repairApproved={repairApproved}
                busyAction={busyAction}
                onRepairApprovedChange={setRepairApproved}
                onSuggestRepair={onGenerateRepairDraft}
                onApplyRepair={onApplyRepairDraft}
              />
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
