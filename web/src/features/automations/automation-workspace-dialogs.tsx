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
  AutomationRepairDraft,
  AutomationRun,
  AutomationRunEvent,
  AutomationTaskOption,
} from './automation-api';
import { AutomationForm, ManagedScheduleForm } from './automation-editor-form';
import type { FormState } from './automation-form';
import { RunDiagnosticsPanel } from './automation-run-diagnostics-panel';
import { AutomationEditDialog } from './automation-task-card';
import type { AutomationsMessages } from './automation-workspace.types';
import { SchedulePreview } from './schedule-preview';

export interface AutomationWorkspaceDialogsProps {
  language: StoredLanguage;
  labels: AutomationsMessages;
  cronLabels: MessageBundle['cron'];
  projectLocked: boolean;
  projects: Project[];
  agentOptions: ChatAgentOption[];
  agentsLoading: boolean;
  defaultAgentId: string;
  taskOptions: AutomationTaskOption[];
  tasksLoading: boolean;
  simpleEditing: Automation | null;
  onCloseSimpleEditing: () => void;
  editDialogOpen: boolean;
  onEditDialogOpenChange: (open: boolean) => void;
  editingAutomation: Automation | null;
  managedTriggerEdit: boolean;
  form: FormState;
  setForm: Dispatch<SetStateAction<FormState>>;
  formCanSubmit: boolean;
  error: string | null;
  busyAction: string | null;
  onSubmitEditForm: () => void;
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
  projectLocked,
  projects,
  agentOptions,
  agentsLoading,
  defaultAgentId,
  taskOptions,
  tasksLoading,
  simpleEditing,
  onCloseSimpleEditing,
  editDialogOpen,
  onEditDialogOpenChange,
  editingAutomation,
  managedTriggerEdit,
  form,
  setForm,
  formCanSubmit,
  error,
  busyAction,
  onSubmitEditForm,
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
      {simpleEditing ? (
        <AutomationEditDialog
          automation={simpleEditing}
          language={language}
          onClose={onCloseSimpleEditing}
        />
      ) : null}
      <Dialog.Root open={editDialogOpen && Boolean(editingAutomation)} onOpenChange={onEditDialogOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-65 bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed inset-0 z-66 m-auto flex h-[min(760px,calc(100vh-2rem))] w-[min(100%-2rem,64rem)] flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-popover outline-none">
            <div className="flex items-center justify-between gap-3 border-b border-edge px-5 py-4">
              <div className="min-w-0">
                <Dialog.Title className="text-base font-semibold text-fg">
                  {labels.editTitle}
                </Dialog.Title>
                <p className="mt-1 text-xs text-fg-muted">
                  {labels.form.createFlowHint}
                </p>
              </div>
              <Dialog.Close asChild>
                <Button variant="ghost" aria-label={labels.close}>
                  <X className="size-4" />
                </Button>
              </Dialog.Close>
            </div>
            {error ? <p role="alert" className="px-5 py-2 text-sm text-red-700 dark:text-red-300">{error}</p> : null}
            {managedTriggerEdit ? (
              <ManagedScheduleForm form={form} setForm={setForm} labels={labels} language={language} />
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
            {managedTriggerEdit ? (
              <div className="max-h-40 shrink-0 overflow-y-auto px-5 pb-4">
                <SchedulePreview form={form} onChange={(patch) => setForm((previous) => ({ ...previous, ...patch }))} language={language} />
              </div>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2 border-t border-edge px-5 py-4">
              <Dialog.Close asChild>
                <Button variant="ghost">{labels.cancel}</Button>
              </Dialog.Close>
              <Button
                variant="primary"
                onClick={onSubmitEditForm}
                disabled={!formCanSubmit || Boolean(busyAction)}
              >
                {editingAutomation && busyAction === `automation:${editingAutomation.id}:edit`
                  ? labels.feedback.working
                  : labels.save}
              </Button>
            </div>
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
