import { z } from 'zod';
import {
  NoteCaptureInputSchema, NoteCreateInputSchema, NoteListInputSchema, NoteUpdateInputSchema,
  ProjectCreateInputSchema, ProjectEditInputSchema, ProjectListInputSchema, ProductReadContracts,
  TaskCreateRequestSchema, TaskDependencySummarySchema, TaskListInputSchema, TaskPatchRequestSchema,
  TaskRunReceiptSchema, TaskRunSchema,
  type GatewayScope,
} from '@xopcai/gateway-contract';

import type { CapabilityDispatcher } from '../capabilities/runtime/dispatcher.js';
import {
  LocalAppAutomationHistorySchema, LocalAppAutomationListSchema, LocalAppAutomationOutputSchema, LocalAppAutomationRunOutputSchema,
  LocalAppMilestoneOutputSchema, LocalAppMilestonesSchema, LocalAppNoteListSchema, LocalAppNoteOutputSchema,
  LocalAppProgressOutputSchema, LocalAppProjectListSchema, LocalAppProjectOutputSchema,
  LocalAppTaskEditSchema, LocalAppTaskListSchema, LocalAppTaskMutationSchema, LocalAppTaskOutputSchema,
  LocalAppTaskSchema, LocalAppUpdatesSchema,
} from '../local-apps/capabilities/projections.js';

import { mcpBrowserTools, registerBrowserTools } from './browser-tools.js';
import { isAdminCapability } from './capability-registry.js';
import { mcpCalendarTools, registerCalendarTools } from './calendar-tools.js';
import { mcpChatScheduleTools, registerChatScheduleTools } from './chat-schedule-tools.js';
import { mcpDelegationTools, registerMcpDelegation, type McpDelegationDeps } from './delegation.js';
import { mcpMediaDeliveryTools, registerMediaDeliveryTools } from './media-delivery-tools.js';
import { mcpSessionTools, registerSessionTools } from './session-tools.js';
import { mcpTaskWorkerTools, registerTaskWorkerTools, TASK_WORKER_CAPABILITY_IDS } from './task-worker-tools.js';
import { mcpUiSurfaceTools, registerUiSurfaceTools } from './ui-surface-tools.js';
import { mcpUserContextTools, registerUserContextTools } from './user-context-tools.js';
import { mcpFileTools, registerWorkspaceFiles } from './workspace-files.js';
import { ProjectOverviewOutput, registerWorkspaceSearch, WorkspaceSearchOutput } from './workspace-search.js';

type ProductTool = { scope: GatewayScope; input?: z.ZodType; output: z.ZodType; description?: string };

const listLimit = z.number().int().min(1).max(100).default(25);
const { name, description, outcome, successCriteria, nonGoals, health, targetAt } = ProjectCreateInputSchema.shape;
const projectFields = { name, description, outcome, successCriteria, nonGoals, health, targetAt };
const projectEdit = ProjectEditInputSchema.extend({
  patch: z.strictObject({
    ...projectFields,
    status: ProjectEditInputSchema.shape.patch.shape.status,
  }).refine(patch => Object.keys(patch).length > 0, 'Empty project patch'),
});
const notePatch = NoteUpdateInputSchema.shape.patch.pick({
  title: true, markdown: true, tags: true, pinned: true, kind: true, status: true,
}).refine(patch => Object.keys(patch).length > 0, 'Empty note patch');
const taskModel = LocalAppTaskOutputSchema.extend({
  task: LocalAppTaskSchema.extend({
    projectId: z.string().optional(), parentTaskId: z.string().optional(), milestoneId: z.string().optional(),
  }),
});
const projectDetail = LocalAppProjectOutputSchema.extend({
  project: LocalAppProjectOutputSchema.shape.project.extend({
    brief: z.string().optional(), successCriteria: z.array(z.string()), nonGoals: z.array(z.string()),
    pinned: z.boolean().optional(),
  }),
});
const taskEdit = LocalAppTaskEditSchema.extend({ task: taskModel.shape.task });
const taskMutation = z.discriminatedUnion('ok', [
  LocalAppTaskMutationSchema.options[0].extend({ model: taskModel.omit({ ok: true }), runId: z.string().optional() }),
  LocalAppTaskMutationSchema.options[1].extend({ model: taskModel.omit({ ok: true }).optional() }),
]);
const taskSummary = taskModel.omit({ ok: true }).extend({ task: taskModel.shape.task.omit({ body: true }) });
const { objective, expectedOutputs, acceptanceCriteria, constraints, acceptancePolicy } = TaskCreateRequestSchema.shape.contract.shape;
const taskActivation = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('capture'), phase: z.enum(['backlog', 'ready']).default('backlog') }),
  z.strictObject({
    mode: z.literal('start'),
    executor: z.strictObject({ kind: z.literal('agent'), agentId: z.string().trim().min(1).max(100) }).optional(),
    scheduleAt: z.number().int().nonnegative().optional(),
  }),
]).default({ mode: 'capture', phase: 'backlog' });
const taskCreate = TaskCreateRequestSchema.omit({
  idempotencyKey: true, activation: true, context: true, authorityGrants: true,
  originConversationId: true, ownerId: true, contract: true,
}).extend({
  contract: z.strictObject({
    objective: objective.trim().min(1).max(50_000), expectedOutputs: expectedOutputs.default([]),
    acceptanceCriteria: acceptanceCriteria.default([]), constraints: constraints.default([]), acceptancePolicy,
  }),
  activation: taskActivation,
}).transform(input => ({
  ...input,
  contract: { ...input.contract, approvalRequired: [], assumptions: [], risks: [], outputDestinations: [] },
}));

const runFields = TaskRunSchema.shape;
const taskRun = z.object({
  id: runFields.id, taskId: runFields.taskId, status: runFields.status, executorKind: runFields.executorKind,
  attempt: runFields.attempt, queuedAt: runFields.queuedAt, startedAt: runFields.startedAt,
  completedAt: runFields.completedAt, terminalCode: runFields.terminalCode, version: runFields.version,
});
const taskRunReceipt = TaskRunReceiptSchema.pick({
  runId: true, status: true, summary: true, needsUser: true, completionVerdict: true, finalizedAt: true,
});

const genericObjectOutput = z.record(z.string(), z.unknown());

const productTools = {
  ...mcpBrowserTools,
  ...mcpCalendarTools,
  ...mcpChatScheduleTools,
  ...mcpDelegationTools,
  ...mcpFileTools,
  ...mcpMediaDeliveryTools,
  ...mcpSessionTools,
  ...mcpTaskWorkerTools,
  ...mcpUiSurfaceTools,
  ...mcpUserContextTools,
  'xopc.projects.list': { scope: 'workspace.read', input: ProjectListInputSchema.extend({ limit: listLimit }), output: LocalAppProjectListSchema },
  'xopc.projects.get': { scope: 'workspace.read', output: projectDetail, description: 'Read project planning details and its version by ID.' },
  'xopc.projects.overview': { scope: 'workspace.read', output: ProjectOverviewOutput, description: 'Single-call project status snapshot combining project details, milestones, recent updates, active tasks, and linked notes.' },
  'xopc.projects.list_milestones': { scope: 'workspace.read', output: LocalAppMilestonesSchema },
  'xopc.projects.list_updates': {
    scope: 'workspace.read',
    input: ProductReadContracts['xopc.projects.list_updates'].input.extend({ limit: listLimit }),
    output: LocalAppUpdatesSchema,
  },
  'xopc.projects.list_context': {
    scope: 'workspace.read',
    input: ProductReadContracts['xopc.projects.list_context'].input.extend({ limit: listLimit }),
    output: ProductReadContracts['xopc.projects.list_context'].output,
    description: 'List saved project context items (external PR/Slack/doc links, key code files, notes, decisions).',
  },
  'xopc.projects.save_context': {
    scope: 'workspace.write',
    output: genericObjectOutput,
    description: 'Save or update a high-value project context item (external PR/review/Slack/doc link, key code file, note, or concise decision) so users can quickly find and open it from Session Info and Project Overview.',
  },
  'xopc.projects.remove_context': {
    scope: 'workspace.write',
    output: genericObjectOutput,
    description: 'Remove a saved context item from a project.',
  },
  'xopc.projects.create': {
    scope: 'workspace.write', input: z.strictObject({ ...projectFields, name: name.unwrap() }),
    output: LocalAppProjectOutputSchema, description: 'Create a project with its name and optional planning metadata.',
  },
  'xopc.projects.update': {
    scope: 'workspace.write', input: projectEdit, output: LocalAppProjectOutputSchema,
    description: 'Edit project planning metadata at an exact version.',
  },
  'xopc.projects.resolve_workspace': {
    scope: 'workspace.write',
    output: genericObjectOutput,
    description: 'Resolve or create a workspace project and optionally bind an unassigned conversation.',
  },
  'xopc.projects.delete': {
    scope: 'workspace.write',
    output: genericObjectOutput,
    description: 'Delete a project at its exact version without removing workspace files.',
  },
  'xopc.projects.set_pinned': { scope: 'workspace.write', output: LocalAppProjectOutputSchema },
  'xopc.projects.create_milestone': { scope: 'workspace.write', output: LocalAppMilestoneOutputSchema },
  'xopc.projects.update_milestone': { scope: 'workspace.write', output: LocalAppMilestoneOutputSchema },
  'xopc.projects.delete_milestone': {
    scope: 'workspace.write',
    output: genericObjectOutput,
    description: 'Delete a project milestone at its exact updatedAt revision.',
  },
  'xopc.projects.create_update': { scope: 'workspace.write', output: LocalAppProgressOutputSchema },
  'xopc.notes.list': { scope: 'workspace.read', input: NoteListInputSchema.extend({ limit: listLimit }), output: LocalAppNoteListSchema },
  'xopc.notes.get': { scope: 'workspace.read', output: LocalAppNoteOutputSchema },
  'xopc.notes.history': { scope: 'workspace.read', output: ProductReadContracts['xopc.notes.history'].output },
  'xopc.notes.snapshot': { scope: 'workspace.read', output: ProductReadContracts['xopc.notes.snapshot'].output },
  'xopc.notes.project_summaries': { scope: 'workspace.read', output: ProductReadContracts['xopc.notes.project_summaries'].output },
  'xopc.notes.create': { scope: 'workspace.write', input: NoteCreateInputSchema.omit({ capturedVia: true }), output: LocalAppNoteOutputSchema },
  'xopc.notes.capture': { scope: 'workspace.write', input: NoteCaptureInputSchema.omit({ capturedVia: true }), output: LocalAppNoteOutputSchema },
  'xopc.notes.append': { scope: 'workspace.write', output: LocalAppNoteOutputSchema },
  'xopc.notes.update': { scope: 'workspace.write', input: NoteUpdateInputSchema.omit({ trigger: true }).extend({ patch: notePatch }), output: LocalAppNoteOutputSchema },
  'xopc.notes.restore': { scope: 'workspace.write', output: LocalAppNoteOutputSchema },
  'xopc.notes.delete': {
    scope: 'workspace.write',
    output: genericObjectOutput,
    description: 'Delete a note at its exact revision.',
  },
  'xopc.tasks.list': {
    scope: 'tasks.read', input: TaskListInputSchema.extend({ limit: listLimit }),
    output: LocalAppTaskListSchema.extend({ items: z.array(taskSummary) }),
  },
  'xopc.tasks.get': {
    scope: 'tasks.read', output: taskModel.extend({
      dependencies: z.array(TaskDependencySummarySchema), dependents: z.array(TaskDependencySummarySchema),
    }), description: 'Read a task, its project references, version, operational state and dependencies.',
  },
  'xopc.tasks.metrics': {
    scope: 'tasks.read',
    output: genericObjectOutput,
    description: 'Read workspace task execution and outcome metrics.',
  },
  'xopc.tasks.create': {
    scope: 'tasks.write', input: taskCreate, output: taskMutation,
    description: 'Create a task in backlog/ready (default) or start execution immediately with activation: { mode: "start", executor: { kind: "agent", agentId } }.',
  },
  'xopc.tasks.command': {
    scope: 'tasks.write',
    output: genericObjectOutput,
    description: 'Apply a versioned task lifecycle command (start, close, reopen, add_wait, resolve_wait, etc.).',
  },
  'xopc.tasks.update': {
    scope: 'tasks.write',
    input: TaskPatchRequestSchema.omit({ ownerId: true }).extend({ taskId: z.string().min(1) }), output: taskEdit,
  },
  'xopc.tasks.reorder': { scope: 'tasks.write', output: taskEdit },
  'xopc.tasks.update_dependencies': {
    scope: 'tasks.write', output: taskEdit.extend({
      dependencies: z.array(TaskDependencySummarySchema), dependents: z.array(TaskDependencySummarySchema),
    }),
  },
  'xopc.tasks.add_context': { scope: 'tasks.write', output: genericObjectOutput },
  'xopc.tasks.remove_context': { scope: 'tasks.write', output: genericObjectOutput },
  'xopc.tasks.delete': {
    scope: 'tasks.write',
    output: genericObjectOutput,
    description: 'Delete a task when no active run exists.',
  },
  'xopc.task_runs.list': {
    scope: 'tasks.read',
    input: ProductReadContracts['xopc.task_runs.list'].input.extend({ limit: listLimit }),
    output: z.object({ ok: z.literal(true), taskId: z.string(), items: z.array(taskRun) }),
    description: 'List run IDs and execution status for a task.',
  },
  'xopc.task_runs.get': {
    scope: 'tasks.read',
    output: z.object({ ok: z.literal(true), run: taskRun, receipt: taskRunReceipt.optional() }),
    description: 'Read a task run’s status and its finalized result summary.',
  },
  'xopc.task_runs.feedback': {
    scope: 'tasks.write',
    output: genericObjectOutput,
    description: 'Record structured user/reviewer feedback for a completed task run.',
  },
  'xopc.task_runs.cancel': {
    scope: 'tasks.write',
    output: genericObjectOutput,
    description: 'Cancel an active or queued task run.',
  },
  'xopc.workspace.search': { scope: 'workspace.read', output: WorkspaceSearchOutput },
  'xopc.automations.list': { scope: 'automations.read', output: LocalAppAutomationListSchema },
  'xopc.automations.get': { scope: 'automations.read', output: LocalAppAutomationOutputSchema },
  'xopc.automations.get_run': {
    scope: 'automations.read',
    input: ProductReadContracts['xopc.automations.get_run'].input.omit({ waitMs: true }), output: LocalAppAutomationRunOutputSchema,
    description: 'Read the status and summary of one automation run by ID.',
  },
  'xopc.automations.history': { scope: 'automations.read', output: LocalAppAutomationHistorySchema },
  'xopc.automations.run_events': {
    scope: 'automations.read',
    output: genericObjectOutput,
    description: 'Read ordered diagnostic events for an existing automation run.',
  },
  'xopc.automations.metrics': {
    scope: 'automations.read',
    output: genericObjectOutput,
    description: 'Read automation scheduling and local runtime metrics.',
  },
  'xopc.automations.events': {
    scope: 'automations.read',
    output: genericObjectOutput,
    description: 'Inspect durable trigger events and per-automation delivery state.',
  },
  'xopc.automations.deliveries': {
    scope: 'automations.read',
    output: genericObjectOutput,
    description: 'Inspect durable automation result delivery state.',
  },
  'xopc.automations.product_events': {
    scope: 'automations.read',
    output: genericObjectOutput,
    description: 'Find automation runs by their original product trigger event.',
  },
  'xopc.automations.simulate': {
    scope: 'automations.read',
    output: genericObjectOutput,
    description: 'Simulate an automation schedule or trigger rule without installing or executing it.',
  },
  'xopc.automations.create': {
    scope: 'automations.write',
    output: genericObjectOutput,
    description: 'Create and schedule a new automation (cron/interval/once schedule or event-triggered automation).',
  },
  'xopc.automations.update': {
    scope: 'automations.write',
    output: genericObjectOutput,
    description: 'Edit an existing automation configuration at its exact updatedAtMs revision.',
  },
  'xopc.automations.set_enabled': {
    scope: 'automations.write',
    output: genericObjectOutput,
    description: 'Pause (enabled: false) or resume (enabled: true) an automation at its exact revision.',
  },
  'xopc.automations.delete': {
    scope: 'automations.write',
    output: genericObjectOutput,
    description: 'Delete an automation at its exact revision and cancel any active run.',
  },
  'xopc.automations.run': {
    scope: 'automations.write',
    output: genericObjectOutput,
    description: 'Queue an immediate manual run for an existing automation.',
  },
  'xopc.automations.rerun': {
    scope: 'automations.write',
    output: genericObjectOutput,
    description: 'Queue a rerun of a previous automation run using its original trigger event.',
  },
  'xopc.automations.cancel': {
    scope: 'automations.write',
    output: genericObjectOutput,
    description: 'Cancel an active or queued automation run.',
  },
  'xopc.automations.read': {
    scope: 'automations.write',
    output: genericObjectOutput,
    description: 'Mark a completed automation run as read.',
  },
  'xopc.automations.read_all': {
    scope: 'automations.write',
    output: genericObjectOutput,
    description: 'Mark currently completed automation runs as read.',
  },
  'xopc.automations.draft': {
    scope: 'automations.write',
    output: genericObjectOutput,
    description: 'Create an automation draft for user review; does not install or run the automation.',
  },
  'xopc.automations.repair_draft': {
    scope: 'automations.write',
    output: genericObjectOutput,
    description: 'Generate a repair draft for a failed automation run.',
  },
  'xopc.agents.list': {
    scope: 'agents.read',
    output: genericObjectOutput,
    description: 'List all configured xopc Agents and their effective settings.',
  },
  'xopc.agents.get': {
    scope: 'agents.read',
    output: genericObjectOutput,
    description: 'Inspect one xopc Agent definition and its revision by ID.',
  },
  'xopc.agents.create': {
    scope: 'gateway.admin',
    output: genericObjectOutput,
    description: 'Create a new xopc Agent definition.',
  },
  'xopc.agents.update': {
    scope: 'gateway.admin',
    output: genericObjectOutput,
    description: 'Update an xopc Agent definition at an exact revision.',
  },
  'xopc.agents.patch_profile': {
    scope: 'gateway.admin',
    output: genericObjectOutput,
    description: 'Atomically patch selected profile fields (name, description, style, language, instructions) of an Agent.',
  },
  'xopc.agents.set_default': {
    scope: 'gateway.admin',
    output: genericObjectOutput,
    description: 'Set the global default xopc Agent at an exact catalog revision.',
  },
  'xopc.agents.disable': {
    scope: 'gateway.admin',
    output: genericObjectOutput,
    description: 'Disable a non-default xopc Agent at an exact revision.',
  },
  'xopc.agents.delete': {
    scope: 'gateway.admin',
    output: genericObjectOutput,
    description: 'Delete an xopc Agent definition at an exact revision without removing workspace files.',
  },
  'xopc.local_apps.list': {
    scope: 'workspace.read',
    output: genericObjectOutput,
    description: 'List installed/managed local applications (Spaces).',
  },
  'xopc.local_apps.get': {
    scope: 'gateway.admin',
    output: genericObjectOutput,
    description: 'Read a local application, its preview details, and release history.',
  },
  'xopc.local_apps.validate': {
    scope: 'gateway.admin',
    output: genericObjectOutput,
    description: 'Inspect local application files and validation diagnostics.',
  },
  'xopc.local_apps.layout_get': {
    scope: 'workspace.read',
    output: genericObjectOutput,
    description: 'Read desktop sidebar pins, mobile bottom bar pins, and installed Space layout.',
  },
  'xopc.local_apps.layout_patch': {
    scope: 'workspace.write',
    output: genericObjectOutput,
    description: 'Update desktop/mobile pins and Space layout settings.',
  },
  'xopc.local_apps.records_collections': {
    scope: 'workspace.read',
    output: genericObjectOutput,
    description: 'List collections defined or stored in a local app (Space).',
  },
  'xopc.local_apps.records_list': {
    scope: 'workspace.read',
    output: genericObjectOutput,
    description: 'List structured records stored in a local app (Space) collection.',
  },
  'xopc.local_apps.records_upsert': {
    scope: 'workspace.write',
    output: genericObjectOutput,
    description: 'Create or update a structured record in a local app (Space) collection.',
  },
  'xopc.local_apps.records_delete': {
    scope: 'workspace.write',
    output: genericObjectOutput,
    description: 'Delete a structured record from a local app (Space) collection.',
  },
  'xopc.local_apps.records_review': {
    scope: 'workspace.write',
    output: genericObjectOutput,
    description: 'Review/approve or reject pending structured records in a local app (Space) collection.',
  },
  'xopc.local_apps.record_acceptance': {
    scope: 'gateway.admin',
    output: genericObjectOutput,
    description: 'Record acceptance check results against a local app source digest.',
  },
} satisfies Record<string, ProductTool>;

export type McpProductToolId = keyof typeof productTools;

export interface McpToolsetDefinition {
  id: string;
  label: string;
  description: string;
  includesWrite: boolean;
  capabilityIds: readonly McpProductToolId[];
}

export const MCP_TOOLSETS: readonly McpToolsetDefinition[] = [
  {
    id: 'core-read',
    label: 'Core Workspace Read',
    description: 'Search and read projects, tasks, notes, and workspace files.',
    includesWrite: false,
    capabilityIds: [
      'xopc.workspace.search',
      'xopc.projects.list', 'xopc.projects.get', 'xopc.projects.overview', 'xopc.projects.list_milestones', 'xopc.projects.list_updates', 'xopc.projects.list_context',
      'xopc.notes.list', 'xopc.notes.get', 'xopc.notes.history', 'xopc.notes.snapshot', 'xopc.notes.project_summaries',
      'xopc.tasks.list', 'xopc.tasks.get', 'xopc.task_runs.list', 'xopc.task_runs.get',
      'xopc.sessions.list', 'xopc.sessions.search', 'xopc.sessions.read',
      'xopc.files.spaces', 'xopc.files.list', 'xopc.files.search', 'xopc.files.get',
    ],
  },
  {
    id: 'memory-read',
    label: 'User Context & Knowledge Memory',
    description: 'Read user profile, active goals, collaboration rules, past sessions, and non-sensitive knowledge memory.',
    includesWrite: false,
    capabilityIds: [
      'xopc.user_context.profile', 'xopc.knowledge.list', 'xopc.knowledge.search',
      'xopc.sessions.list', 'xopc.sessions.search', 'xopc.sessions.read',
      'xopc.workspace.search',
    ],
  },
  {
    id: 'workspace-write',
    label: 'Workspace Read & Write',
    description: 'Core workspace read plus creating/updating/deleting sessions, projects, notes, tasks, and calendar events.',
    includesWrite: true,
    capabilityIds: [
      'xopc.workspace.search',
      'xopc.projects.list', 'xopc.projects.get', 'xopc.projects.overview', 'xopc.projects.list_milestones', 'xopc.projects.list_updates', 'xopc.projects.list_context',
      'xopc.projects.create', 'xopc.projects.update', 'xopc.projects.resolve_workspace', 'xopc.projects.delete', 'xopc.projects.set_pinned',
      'xopc.projects.create_milestone', 'xopc.projects.update_milestone', 'xopc.projects.delete_milestone', 'xopc.projects.create_update',
      'xopc.projects.save_context', 'xopc.projects.remove_context',
      'xopc.notes.list', 'xopc.notes.get', 'xopc.notes.history', 'xopc.notes.snapshot', 'xopc.notes.project_summaries',
      'xopc.notes.create', 'xopc.notes.capture', 'xopc.notes.append', 'xopc.notes.update', 'xopc.notes.restore', 'xopc.notes.delete',
      'xopc.tasks.list', 'xopc.tasks.get', 'xopc.tasks.metrics', 'xopc.tasks.create', 'xopc.tasks.command', 'xopc.tasks.update', 'xopc.tasks.reorder',
      'xopc.tasks.update_dependencies', 'xopc.tasks.add_context', 'xopc.tasks.remove_context', 'xopc.tasks.delete',
      'xopc.task_runs.list', 'xopc.task_runs.get', 'xopc.task_runs.feedback', 'xopc.task_runs.cancel',
      'xopc.sessions.list', 'xopc.sessions.search', 'xopc.sessions.read', 'xopc.sessions.create', 'xopc.sessions.update', 'xopc.sessions.delete',
      'xopc.files.spaces', 'xopc.files.list', 'xopc.files.search', 'xopc.files.get',
      'xopc.calendar.agenda', 'xopc.calendar.list', 'xopc.calendar.search', 'xopc.calendar.get',
      'xopc.calendar.check_conflicts', 'xopc.calendar.find_free_slots', 'xopc.calendar.create', 'xopc.calendar.update', 'xopc.calendar.delete',
      'xopc.knowledge.list', 'xopc.knowledge.search', 'xopc.knowledge.write',
    ],
  },
  {
    id: 'delegation',
    label: 'Agent Delegation',
    description: 'Discover xopc Agents, delegate tasks, stream events, steer, answer clarifications, and read artifacts.',
    includesWrite: true,
    capabilityIds: [
      'xopc.agent_runs.agents', 'xopc.agent_runs.list', 'xopc.agent_runs.start', 'xopc.agent_runs.get',
      'xopc.agent_runs.result', 'xopc.agent_runs.artifact_read', 'xopc.agent_runs.events',
      'xopc.agent_runs.respond', 'xopc.agent_runs.steer', 'xopc.agent_runs.cancel',
      'xopc.workspace.search', 'xopc.files.spaces', 'xopc.files.search', 'xopc.files.get',
    ],
  },
  {
    id: 'automations',
    label: 'Automations Full Lifecycle',
    description: 'Inspect, create, update, pause/resume, run, cancel, delete, simulate, and draft scheduled or event-driven automations.',
    includesWrite: true,
    capabilityIds: [
      'xopc.automations.list', 'xopc.automations.get', 'xopc.automations.get_run',
      'xopc.automations.history', 'xopc.automations.run_events', 'xopc.automations.metrics',
      'xopc.automations.events', 'xopc.automations.deliveries', 'xopc.automations.product_events',
      'xopc.automations.simulate', 'xopc.automations.create', 'xopc.automations.update',
      'xopc.automations.set_enabled', 'xopc.automations.delete', 'xopc.automations.run',
      'xopc.automations.rerun', 'xopc.automations.cancel', 'xopc.automations.read',
      'xopc.automations.read_all', 'xopc.automations.draft', 'xopc.automations.repair_draft',
    ],
  },
  {
    id: 'browser',
    label: 'Built-in Browser Control',
    description: 'Operate xopc’s built-in browser (read-only browsing and interactive atomic actions) with host SSRF/payment protections.',
    includesWrite: true,
    capabilityIds: [
      'xopc.browser.read', 'xopc.browser.act',
    ],
  },
  {
    id: 'rich-ui',
    label: 'Rich Interactive UI',
    description: 'Render A2UI v1.0 interactive cards, sandboxed HTML chat previews, and host-proxied MCP Apps inside the active conversation.',
    includesWrite: true,
    capabilityIds: [
      'xopc.ui_surface.emit', 'xopc.ui_surface.update',
      'xopc.chat_preview.create', 'xopc.chat_preview.revise', 'xopc.chat_preview.get',
      'xopc.mcp_apps.list_tools', 'xopc.mcp_apps.call',
    ],
  },
  {
    id: 'media-delivery',
    label: 'Media Generation & Deliverables',
    description: 'Generate images/speech/music/video drafts, deliver workspace media inline, publish deliverables, and create share links.',
    includesWrite: true,
    capabilityIds: [
      'xopc.media.generate_image', 'xopc.media.send', 'xopc.artifacts.publish', 'xopc.share.create',
      'xopc.media.tts', 'xopc.media.music_generation', 'xopc.media.video_draft',
    ],
  },
  {
    id: 'admin',
    label: 'Gateway Admin & Diagnostics',
    description: 'Manage Agent catalog definitions, validate Local App releases, and inspect automation/task runtime diagnostics.',
    includesWrite: true,
    capabilityIds: [
      'xopc.agents.list', 'xopc.agents.get', 'xopc.agents.create', 'xopc.agents.update',
      'xopc.agents.patch_profile', 'xopc.agents.set_default', 'xopc.agents.disable', 'xopc.agents.delete',
      'xopc.local_apps.get', 'xopc.local_apps.validate', 'xopc.local_apps.record_acceptance',
      'xopc.automations.metrics', 'xopc.automations.events', 'xopc.automations.deliveries',
      'xopc.automations.product_events', 'xopc.automations.repair_draft',
      'xopc.tasks.metrics',
    ],
  },
];

export function resolveMcpToolsetCapabilities(toolsetId: string, includeWrites?: boolean): string[] | undefined {
  if (toolsetId === 'full-read') return listMcpProductTools(false);
  if (toolsetId === 'full-write') return listMcpProductTools(true);
  const preset = MCP_TOOLSETS.find(item => item.id === toolsetId);
  if (!preset) return undefined;
  const ids = [...preset.capabilityIds];
  if (includeWrites === false) {
    return ids.filter(id => productTools[id]!.scope.endsWith('.read'));
  }
  return ids;
}

export function registerMcpProductTools(dispatcher: CapabilityDispatcher, delegation: McpDelegationDeps): void {
  registerBrowserTools(dispatcher, {
    getConfig: delegation.getConfig,
    getBrowserRuntime: delegation.getBrowserRuntime,
    checkBrowserReadiness: delegation.checkBrowserReadiness,
    getActiveRunId: delegation.getActiveRunId,
  });
  registerCalendarTools(dispatcher, delegation.getCalendar);
  registerChatScheduleTools(dispatcher, delegation.getChatSchedules);
  registerMcpDelegation(dispatcher, delegation);
  registerMediaDeliveryTools(dispatcher, {
    getConfig: delegation.getConfig,
    getMessageBus: delegation.getMessageBus,
    resolveEndpointFile: delegation.resolveEndpointFile,
  });
  registerWorkspaceFiles(dispatcher, delegation.getFiles);
  registerSessionTools(dispatcher, {
    getConfig: delegation.getConfig,
    getProjects: delegation.getProjects,
    deleteSession: delegation.deleteSession,
    onSessionChanged: delegation.onSessionChanged,
  });
  registerTaskWorkerTools(dispatcher, { getConfig: delegation.getConfig });
  registerUiSurfaceTools(dispatcher, {
    getChatPreviews: delegation.getChatPreviews,
    getMcpAppBridge: delegation.getMcpAppBridge,
    onUiSurfaceEvent: delegation.onUiSurfaceEvent,
  });
  registerUserContextTools(dispatcher);
  registerWorkspaceSearch(dispatcher);
  for (const [id, tool] of Object.entries(productTools)) dispatcher.exposeToMcp(id, tool);
}

export function isMcpProductTool(id: string): boolean {
  return Object.hasOwn(productTools, id);
}

const TASK_WORKER_CAPABILITY_SET = new Set<string>(TASK_WORKER_CAPABILITY_IDS);

export function listMcpProductTools(
  includeWrites: boolean,
  options?: { includeAdmin?: boolean; includeTaskWorker?: boolean },
): string[] {
  const includeAdmin = options?.includeAdmin ?? true;
  const includeTaskWorker = options?.includeTaskWorker ?? false;
  return Object.entries(productTools)
    .filter(([id, tool]) =>
      (includeWrites || tool.scope.endsWith('.read'))
      && (includeAdmin || !isAdminCapability(id))
      && (includeTaskWorker || !TASK_WORKER_CAPABILITY_SET.has(id)))
    .map(([id]) => id);
}

export function mcpProductScopes(ids: readonly string[]): GatewayScope[] {
  return [...new Set(ids.filter(isMcpProductTool).map(id => productTools[id as keyof typeof productTools]!.scope))];
}
