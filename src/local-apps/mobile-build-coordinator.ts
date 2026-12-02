import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { TurnOrigin } from '@xopcai/endpoint-tools-protocol';
import {
  MobileAppBuildJobSchema,
  type MobileAppBlueprint,
  type MobileAppBuildJob,
  type MobileAppBuildMode,
  type MobileAppBuildStage,
  type MobileAppCreateRequest,
  type MobileAppCreateResponse,
  type MobileAppImageInput,
  type SpaceMobileRefineRequest,
  type StoreAppCatalogItem,
} from '@xopcai/gateway-contract';

import { CapabilityError } from '../capabilities/runtime/errors.js';
import { createLogger } from '../utils/logger.js';
import { isAutoGrantablePermissions } from './app-pack.js';
import { readCollectionsFromWorkspace } from './records-store.js';
import type { LocalAppService } from './service.js';

const log = createLogger('LocalApps:MobileBuildCoordinator');

const MAX_AUTO_REPAIR_ATTEMPTS = 2;
const STORE_MATCH_TIMEOUT_MS = 550;
const COMPLETED_JOB_TTL_MS = 10 * 60 * 1000;

export interface MobileBuildSubmitAttachment {
  type: 'image';
  name: string;
  mimeType: string;
  size: number;
  data: string;
}

export interface MobileBuildSubmitInput {
  conversationId: string;
  clientMessageId: string;
  delivery: 'next';
  content: string;
  attachments?: MobileBuildSubmitAttachment[];
  origin: TurnOrigin;
}

export interface MobileAppBuildCoordinatorOptions {
  localApps: LocalAppService;
  submitSessionInput: (input: MobileBuildSubmitInput) => Promise<unknown>;
  emit: (event: string, payload: unknown) => void;
}

interface InternalBuildState {
  job: MobileAppBuildJob;
  autoPublish: boolean;
  locale: 'zh' | 'en';
  pendingIdea?: string;
  pendingImage?: MobileAppImageInput;
}

const STORE_SYNONYM_MAP: Record<string, string[]> = {
  'morning-brief': ['晨间', '简报', '早报', '今日三件事', '今日重点', 'morning', 'brief', 'daily focus', 'priorities'],
  'hydration-fitness': ['喝水', '饮水', '水分', '运动打卡', '健身打卡', 'hydration', 'water tracker', 'workout'],
  'reading-list': ['阅读', '书单', '书摘', '文章收藏', '读完', 'reading list', 'bookmarks', 'articles'],
  'subscription-tracker': ['订阅', '账单', '续费', '会员费', '扣费', 'netflix', 'icloud', 'subscription', 'bills'],
  'habit-streak': ['习惯', '连胜', '打卡', '热力图', '早起', 'habit', 'streak', 'checkin'],
  'travel-budget': ['旅行', '旅游', '行程', '预算', '出游', '攻略', 'travel', 'itinerary', 'trip budget'],
};

const EXTERNAL_CAPABILITY_PATTERN = /(?:提醒|通知|推送|每天\d+点|定时|联网|抓取|同步日历|邮件|发消息|天气\s*api|webhook|notification|remind|schedule|cron|calendar|email|fetch|api)/i;

const ICON_KEYWORD_RULES: Array<[RegExp, string]> = [
  [/咖啡|coffee|espresso|拿铁/i, '☕️'],
  [/喝水|饮水|water|hydration/i, '💧'],
  [/运动|跑步|健身|workout|fitness/i, '🏃'],
  [/订阅|账单|记账|预算|花销|expense|budget|bill|money/i, '💳'],
  [/阅读|书|文章|reading|book/i, '📚'],
  [/旅行|旅游|行程|travel|trip/i, '✈️'],
  [/习惯|打卡|habit|streak/i, '🔥'],
  [/晨间|简报|计划|清单|todo|morning|brief/i, '☀️'],
  [/饮食|卡路里|减脂|meal|food|diet/i, '🥗'],
  [/睡眠|冥想|sleep|mood|情绪|日记/i, '🌙'],
  [/宠物|猫|狗|pet/i, '🐾'],
  [/学习|单词|背诵|study|flashcard/i, '🧠'],
];

function inferIcon(idea: string, fallback = '✨'): string {
  for (const [pattern, emoji] of ICON_KEYWORD_RULES) {
    if (pattern.test(idea)) return emoji;
  }
  return fallback;
}

function inferShortName(idea: string, explicitName?: string): string {
  if (explicitName?.trim()) return explicitName.trim().slice(0, 40);
  const quoted = idea.match(/[「《"“]([^」》"”]{2,24})[」》"”]/);
  if (quoted?.[1]?.trim()) return quoted[1].trim();
  const cleaned = idea
    .replace(/^(?:请|帮我|帮忙|我想|我要|想要|做一个|做个|创建一个|新建一个|设计一个|来一个|build me a|create a|make a|build a|i want a|i need a)\s*/gi, '')
    .replace(/(?:的)?(?:小工具|小应用|微应用|应用|app|tool|tracker)$/gi, '')
    .split(/[，。！？,.;:\n]/)[0]
    ?.trim() ?? '';
  if (cleaned.length >= 2 && cleaned.length <= 24) return cleaned;
  return cleaned.slice(0, 18) || '自定义应用';
}

function isZhLocale(locale?: string, idea = ''): boolean {
  if (locale) return locale.toLowerCase().startsWith('zh');
  return /[\u4e00-\u9fff]/.test(idea);
}

function stageLabel(stage: MobileAppBuildStage, zh: boolean, mode: MobileAppBuildMode): string {
  if (zh) {
    switch (stage) {
      case 'analyzing': return '正在理解你的想法…';
      case 'blueprint_required': return '请确认应用方案后开始制作';
      case 'structure': return '正在设计数据结构与页面布局…';
      case 'ui': return mode === 'refine' ? '正在按你的要求调整界面…' : '正在绘制手机界面与交互按钮…';
      case 'self_check': return '正在进行手机屏幕适配自检…';
      case 'auto_repair': return '正在微调手机排版与按钮交互…';
      case 'permission_required': return '制作完成，确认权限后即可使用';
      case 'publishing': return mode === 'refine' ? '正在准备新版本…' : '正在准备示例数据并开启…';
      case 'ready': return mode === 'refine' ? '新版本已就绪' : '应用已做好，点击立即体验';
      case 'failed': return '本次制作未完成，可重试或换个简化方案';
    }
  }
  switch (stage) {
    case 'analyzing': return 'Understanding your idea…';
    case 'blueprint_required': return 'Confirm the app plan to start building';
    case 'structure': return 'Designing data model and mobile layout…';
    case 'ui': return mode === 'refine' ? 'Applying your adjustments…' : 'Building the mobile interface…';
    case 'self_check': return 'Checking 390×844 mobile layout and actions…';
    case 'auto_repair': return 'Fine-tuning mobile spacing and controls…';
    case 'permission_required': return 'Ready — confirm permissions to open';
    case 'publishing': return mode === 'refine' ? 'Preparing updated release…' : 'Loading starter data and opening…';
    case 'ready': return mode === 'refine' ? 'Update ready' : 'Your app is ready';
    case 'failed': return 'Could not finish building — try again';
  }
}

function stageProgress(stage: MobileAppBuildStage): number {
  switch (stage) {
    case 'analyzing': return 0.12;
    case 'blueprint_required': return 0.2;
    case 'structure': return 0.32;
    case 'ui': return 0.58;
    case 'self_check': return 0.78;
    case 'auto_repair': return 0.84;
    case 'permission_required': return 0.9;
    case 'publishing': return 0.94;
    case 'ready': return 1;
    case 'failed': return 1;
  }
}

function assertSubmissionAccepted(submitted: unknown): void {
  if (submitted && typeof submitted === 'object' && 'ok' in submitted && submitted.ok === false) {
    const code = 'code' in submitted && typeof submitted.code === 'string' ? submitted.code : 'BAD_REQUEST';
    if (code === 'QUEUE_FULL' || code === 'SESSION_CHANGED') {
      throw new CapabilityError('REVISION_CONFLICT', `Unable to queue mobile build input (${code})`);
    }
    throw new CapabilityError('INVALID_INPUT', `Mobile build input rejected (${code})`);
  }
}

function extractRunId(submitted: unknown): string | undefined {
  if (!submitted || typeof submitted !== 'object') return undefined;
  if ('runId' in submitted && typeof submitted.runId === 'string') {
    return submitted.runId;
  }
  if (
    'state' in submitted
    && submitted.state
    && typeof submitted.state === 'object'
    && 'activeRunId' in submitted.state
    && typeof submitted.state.activeRunId === 'string'
  ) {
    return submitted.state.activeRunId;
  }
  return undefined;
}

function readManifestCapabilities(workspaceRoot: string): unknown[] {
  const manifestPath = join(workspaceRoot, 'xopc.extension.json');
  if (!existsSync(manifestPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as { ui?: { capabilities?: unknown } };
    return Array.isArray(parsed.ui?.capabilities) ? parsed.ui.capabilities : [];
  } catch {
    return [];
  }
}

function toSubmitAttachment(image: MobileAppImageInput | undefined, defaultName: string): MobileBuildSubmitAttachment[] | undefined {
  if (!image) return undefined;
  const approxSize = Math.floor((image.base64.length * 3) / 4);
  return [{
    type: 'image',
    name: image.fileName ?? defaultName,
    mimeType: image.mimeType,
    size: approxSize,
    data: image.base64,
  }];
}

function scoreStoreItem(idea: string, item: StoreAppCatalogItem): number {
  const normalized = idea.toLowerCase();
  let score = 0;
  const synonyms = STORE_SYNONYM_MAP[item.name] ?? [];
  for (const kw of synonyms) {
    if (normalized.includes(kw.toLowerCase())) score += 3;
  }
  const displayLower = item.displayName.toLowerCase();
  if (displayLower.length >= 2 && normalized.includes(displayLower)) score += 5;
  if (normalized.includes(item.name.toLowerCase())) score += 5;
  const descTokens = item.description
    .toLowerCase()
    .split(/[\s,，。、/·-]+/)
    .filter((token) => token.length >= 2);
  let descHits = 0;
  for (const token of descTokens) {
    if (normalized.includes(token)) descHits += 1;
  }
  score += Math.min(descHits, 3);
  return score;
}

function buildBlueprintDraft(input: MobileAppCreateRequest, zh: boolean): MobileAppBlueprint {
  const name = inferShortName(input.idea, input.name);
  const icon = input.icon ?? inferIcon(input.idea);
  const mentionsReminder = /提醒|通知|推送|定时|每天\d+点|remind|notify|schedule/i.test(input.idea);
  const mentionsChart = /统计|趋势|图表|汇总|总计|chart|trend|summary/i.test(input.idea);
  const mentionsExternal = /联网|日历|邮件|api|同步|calendar|email|fetch/i.test(input.idea);

  if (zh) {
    return {
      name,
      icon,
      summary: input.idea.slice(0, 80),
      features: [
        { id: 'quick_entry', label: '首页一键记录与核心状态卡片', enabled: true },
        { id: 'history_filter', label: '按日期 / 分类快速筛选历史记录', enabled: true },
        { id: 'weekly_summary', label: '最近 7 天趋势统计与目标进度', enabled: mentionsChart || true },
        {
          id: 'scheduled_reminder',
          label: mentionsExternal ? '连接外部提醒 / 定时汇总能力' : '定时提醒与超标推送',
          enabled: mentionsReminder,
          permissionTag: '需提醒权限',
        },
      ],
      privacyNote: mentionsExternal
        ? '基础数据保存在你的设备与个人网关，开启外部能力前会再次确认权限'
        : '数据仅保存在你的设备与个人网关，离线也能随时打开记录',
      requiresExternalPermission: mentionsReminder || mentionsExternal,
      collections: ['items'],
    };
  }

  return {
    name,
    icon,
    summary: input.idea.slice(0, 80),
    features: [
      { id: 'quick_entry', label: 'One-tap entry & primary status summary', enabled: true },
      { id: 'history_filter', label: 'Filterable history by date or category', enabled: true },
      { id: 'weekly_summary', label: '7-day trend & progress indicator', enabled: mentionsChart || true },
      {
        id: 'scheduled_reminder',
        label: mentionsExternal ? 'Connected reminder / scheduled summary' : 'Daily reminder notification',
        enabled: mentionsReminder,
        permissionTag: 'Reminder permission',
      },
    ],
    privacyNote: mentionsExternal
      ? 'Core data stays local on your device and personal gateway; external permissions are confirmed before enabling.'
      : 'Data stays local on your device and personal gateway, and works offline.',
    requiresExternalPermission: mentionsReminder || mentionsExternal,
    collections: ['items'],
  };
}

export class MobileAppBuildCoordinator {
  private readonly jobs = new Map<string, InternalBuildState>();
  private readonly jobByRunId = new Map<string, string>();
  private readonly jobByConversationId = new Map<string, string>();

  constructor(private readonly options: MobileAppBuildCoordinatorOptions) {}

  private jobFilePath(workspaceRoot: string): string {
    return join(workspaceRoot, '.xopc', 'mobile-build-job.json');
  }

  private persistJob(workspaceRoot: string, job: MobileAppBuildJob): void {
    try {
      const dir = join(workspaceRoot, '.xopc');
      mkdirSync(dir, { recursive: true });
      writeFileSync(this.jobFilePath(workspaceRoot), `${JSON.stringify(job, null, 2)}\n`, 'utf8');
    } catch {
      // Non-fatal persistence failure.
    }
  }

  private clearPersistedJob(workspaceRoot: string): void {
    try {
      const file = this.jobFilePath(workspaceRoot);
      if (existsSync(file)) rmSync(file, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
  }

  private updateAndEmit(state: InternalBuildState, patch: Partial<MobileAppBuildJob>): MobileAppBuildJob {
    const nextStage = patch.stage ?? state.job.stage;
    const next: MobileAppBuildJob = {
      ...state.job,
      ...patch,
      stage: nextStage,
      progress: patch.progress ?? stageProgress(nextStage),
      label: patch.label ?? stageLabel(nextStage, state.locale === 'zh', state.job.mode),
      updatedAtMs: Date.now(),
    };
    state.job = next;
    const app = this.options.localApps.get(next.appId);
    if (app) {
      this.persistJob(app.workspaceRoot, next);
    }
    this.options.emit('local_app.build.stage', next);
    return next;
  }

  private async matchStoreForIdea(idea: string): Promise<StoreAppCatalogItem | undefined> {
    try {
      const catalogPromise = this.options.localApps.listStoreApps({ pageSize: 50 });
      const timeoutPromise = new Promise<null>((resolve) => {
        setTimeout(() => resolve(null), STORE_MATCH_TIMEOUT_MS);
      });
      const result = await Promise.race([catalogPromise, timeoutPromise]);
      if (!result || !result.items.length) return undefined;

      let best: { item: StoreAppCatalogItem; score: number } | undefined;
      for (const item of result.items) {
        if (!item.verified) continue;
        const score = scoreStoreItem(idea, item);
        if (score >= 3 && (!best || score > best.score)) {
          best = { item, score };
        }
      }
      return best?.item;
    } catch {
      return undefined;
    }
  }

  listActiveJobs(): MobileAppBuildJob[] {
    const now = Date.now();
    const result = new Map<string, MobileAppBuildJob>();

    for (const [jobId, state] of this.jobs) {
      const terminal = state.job.stage === 'ready' || state.job.stage === 'failed';
      if (terminal && now - state.job.updatedAtMs > COMPLETED_JOB_TTL_MS) {
        this.jobs.delete(jobId);
        continue;
      }
      result.set(state.job.appId, state.job);
    }

    // Recover persisted jobs from disk after gateway restart.
    for (const app of this.options.localApps.list()) {
      if (result.has(app.id)) continue;
      const file = this.jobFilePath(app.workspaceRoot);
      if (!existsSync(file)) continue;
      try {
        const parsed = MobileAppBuildJobSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
        if (!parsed.success) continue;
        const job = parsed.data;
        const terminal = job.stage === 'ready' || job.stage === 'failed';
        if (terminal && now - job.updatedAtMs > COMPLETED_JOB_TTL_MS) {
          this.clearPersistedJob(app.workspaceRoot);
          continue;
        }
        result.set(app.id, job);
      } catch {
        // Ignore corrupt job state file.
      }
    }

    return [...result.values()].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  async startMobileCreate(input: MobileAppCreateRequest): Promise<MobileAppCreateResponse> {
    const zh = isZhLocale(input.locale, input.idea);

    // 1. Direct Remix from an official store package
    if (input.remixFromPackage) {
      const installed = await this.options.localApps.installFromStore({
        packageName: input.remixFromPackage,
        verifiedOnly: true,
        remix: true,
      });
      const baseApp = installed.app;
      const hasCustomInstruction = input.idea.trim().length > 0
        && input.idea.trim().toLowerCase() !== input.remixFromPackage.toLowerCase()
        && input.idea.trim() !== baseApp.name;

      if (!hasCustomInstruction && !input.recipe && !input.referenceImage) {
        const now = Date.now();
        const readyJob: MobileAppBuildJob = {
          jobId: `job-${randomUUID()}`,
          appId: baseApp.id,
          extensionId: baseApp.extensionId,
          mode: 'remix',
          stage: 'ready',
          progress: 1,
          label: stageLabel('ready', zh, 'remix'),
          previewMeta: {
            name: baseApp.name,
            icon: baseApp.icon ?? inferIcon(baseApp.name),
            summary: baseApp.description,
            collections: readCollectionsFromWorkspace(baseApp.workspaceRoot).map((c) => c.name),
          },
          pendingPermissions: [],
          releaseId: baseApp.activeReleaseId,
          seedRecordCount: baseApp.seedRecordCount ?? 0,
          suggestedRefinements: baseApp.suggestedRefinements ?? [],
          repairAttempts: 0,
          createdAtMs: now,
          updatedAtMs: now,
        };
        this.options.emit('local_app.build.stage', readyJob);
        return { status: 'ready', job: readyJob };
      }

      const refineRes = await this.startMobileRefine(baseApp.id, {
        instruction: this.composePromptFromCreateRequest(input, zh),
        viewport: 'mobile',
        annotatedImage: input.referenceImage
          ? { mimeType: input.referenceImage.mimeType, base64: input.referenceImage.base64 }
          : undefined,
        autoPublishIfSamePermissions: input.autoPublish,
      }, 'remix');
      return { status: 'started', job: refineRes.job };
    }

    // 2. Fast store match suggestion (skipped if user opted out, picked a recipe, or attached an image)
    if (!input.skipStoreMatch && !input.recipe && !input.referenceImage && !input.sourceContext) {
      const matched = await this.matchStoreForIdea(input.idea);
      if (matched) {
        return { status: 'store_match', storeMatch: matched };
      }
    }

    // 3. Create LocalApp draft and optionally pause at BlueprintConfirm for external/ambiguous scopes
    const inferredName = inferShortName(input.idea, input.name);
    const inferredIcon = input.icon ?? inferIcon(input.idea);
    const created = this.options.localApps.create({
      name: inferredName,
      idea: input.idea,
      description: input.recipe ? input.recipe.title : input.idea.slice(0, 120),
    });
    this.options.localApps.updateQuickSettings(created.id, { icon: inferredIcon });

    const needsBlueprint = Boolean(input.requireBlueprint)
      || (!input.recipe && EXTERNAL_CAPABILITY_PATTERN.test(input.idea));
    const now = Date.now();
    const jobId = `job-${randomUUID()}`;

    if (needsBlueprint) {
      const blueprint = buildBlueprintDraft({ ...input, name: inferredName, icon: inferredIcon }, zh);
      const job: MobileAppBuildJob = {
        jobId,
        appId: created.id,
        extensionId: created.extensionId,
        mode: 'create',
        stage: 'blueprint_required',
        progress: stageProgress('blueprint_required'),
        label: stageLabel('blueprint_required', zh, 'create'),
        previewMeta: {
          name: blueprint.name,
          icon: blueprint.icon,
          summary: blueprint.summary,
          collections: blueprint.collections,
        },
        blueprint,
        pendingPermissions: [],
        suggestedRefinements: [],
        repairAttempts: 0,
        createdAtMs: now,
        updatedAtMs: now,
      };
      const state: InternalBuildState = {
        job,
        autoPublish: input.autoPublish,
        locale: zh ? 'zh' : 'en',
        pendingIdea: this.composePromptFromCreateRequest(input, zh),
        pendingImage: input.referenceImage,
      };
      this.jobs.set(jobId, state);
      this.persistJob(created.workspaceRoot, job);
      this.options.emit('local_app.build.stage', job);
      return { status: 'blueprint_required', job };
    }

    const job = await this.dispatchCreateBuild(created.id, {
      jobId,
      name: inferredName,
      icon: inferredIcon,
      summary: input.idea.slice(0, 120),
      prompt: this.composePromptFromCreateRequest(input, zh),
      referenceImage: input.referenceImage,
      autoPublish: input.autoPublish,
      zh,
    });
    return { status: 'started', job };
  }

  async confirmBlueprint(
    appId: string,
    confirm: { name?: string; icon?: string; enabledFeatureIds: string[]; extraNote?: string },
  ): Promise<MobileAppBuildJob> {
    const existingEntry = [...this.jobs.values()].find((s) => s.job.appId === appId);
    const app = this.options.localApps.get(appId);
    if (!app) throw new CapabilityError('NOT_FOUND', 'Space not found');

    const zh = existingEntry ? existingEntry.locale === 'zh' : isZhLocale(undefined, app.idea);
    const nextName = confirm.name?.trim() || existingEntry?.job.previewMeta.name || app.name;
    const nextIcon = confirm.icon?.trim() || existingEntry?.job.previewMeta.icon || inferIcon(app.idea);

    this.options.localApps.updateQuickSettings(app.id, { name: nextName, icon: nextIcon });

    const blueprint = existingEntry?.job.blueprint;
    const selectedFeatures = blueprint
      ? blueprint.features.filter((f) => confirm.enabledFeatureIds.includes(f.id)).map((f) => f.label)
      : confirm.enabledFeatureIds;

    const lines = [
      existingEntry?.pendingIdea ?? app.idea,
      '',
      `Confirmed App Name: ${nextName}`,
      selectedFeatures.length ? `Enabled Features:\n${selectedFeatures.map((f) => `- ${f}`).join('\n')}` : undefined,
      confirm.extraNote?.trim() ? `Additional user note: ${confirm.extraNote.trim()}` : undefined,
    ].filter((line): line is string => line !== undefined);

    return this.dispatchCreateBuild(app.id, {
      jobId: existingEntry?.job.jobId ?? `job-${randomUUID()}`,
      name: nextName,
      icon: nextIcon,
      summary: existingEntry?.job.previewMeta.summary ?? app.description,
      prompt: lines.join('\n'),
      referenceImage: existingEntry?.pendingImage,
      autoPublish: existingEntry?.autoPublish ?? true,
      zh,
    });
  }

  async startMobileRefine(
    appId: string,
    input: SpaceMobileRefineRequest,
    mode: MobileAppBuildMode = 'refine',
  ): Promise<{ appId: string; conversationId: string; runId?: string; job: MobileAppBuildJob }> {
    const app = this.options.localApps.get(appId);
    if (!app) throw new CapabilityError('NOT_FOUND', 'Space not found');

    this.options.localApps.markCustomizedIfStore(app.id);
    const conversationId = this.options.localApps.resolveDevelopmentConversation(app.id);
    const collections = readCollectionsFromWorkspace(app.workspaceRoot).map((c) => c.name);
    const zh = isZhLocale(undefined, input.instruction);

    const contextLines = [
      `[Space Mobile Refine — viewport: ${input.viewport}, mode: ${mode}]`,
      collections.length ? `Declared collections: ${collections.join(', ')}` : undefined,
      input.activePath ? `Active UI path: ${input.activePath}` : undefined,
      input.selectionHint ? `Visual annotation focus: ${input.selectionHint}` : undefined,
      input.annotatedImage ? 'An annotated mobile screenshot is attached; prioritize changes inside the highlighted region.' : undefined,
      input.recentError ? `Recent runtime error: ${input.recentError}` : undefined,
      'Ensure mobile 390x844 layout has zero horizontal overflow, touch targets >= 44px, and update .xopc/suggestions.json with 3 fresh short refinement suggestions.',
      '',
      input.instruction,
    ].filter((line): line is string => line !== undefined);

    const submitted = await this.options.submitSessionInput({
      conversationId,
      clientMessageId: `space-refine-${randomUUID()}`,
      delivery: 'next',
      content: contextLines.join('\n'),
      attachments: toSubmitAttachment(
        input.annotatedImage ? { ...input.annotatedImage, fileName: 'annotated-screen.jpg' } : undefined,
        'annotated-screen.jpg',
      ),
      origin: { type: 'system', source: 'internal' },
    });
    assertSubmissionAccepted(submitted);

    const runId = extractRunId(submitted);
    const now = Date.now();
    const jobId = `job-${randomUUID()}`;
    const job: MobileAppBuildJob = {
      jobId,
      appId: app.id,
      extensionId: app.extensionId,
      conversationId,
      runId,
      mode,
      stage: 'ui',
      progress: stageProgress('ui'),
      label: stageLabel('ui', zh, mode),
      previewMeta: {
        name: app.name,
        icon: app.icon ?? inferIcon(app.name),
        summary: app.description,
        collections,
      },
      pendingPermissions: [],
      previousReleaseId: app.activeReleaseId,
      suggestedRefinements: app.suggestedRefinements ?? [],
      repairAttempts: 0,
      createdAtMs: now,
      updatedAtMs: now,
    };

    const state: InternalBuildState = {
      job,
      autoPublish: input.autoPublishIfSamePermissions ?? true,
      locale: zh ? 'zh' : 'en',
    };
    this.registerState(state);
    this.persistJob(app.workspaceRoot, job);
    this.options.emit('local_app.refine.started', {
      appId: app.id,
      extensionId: app.extensionId,
      conversationId,
      runId,
      jobId,
    });
    this.options.emit('local_app.build.stage', job);

    return { appId: app.id, conversationId, runId, job };
  }

  async handleAgentRunEnded(event: { conversationId?: string; runId?: string; status?: string }): Promise<void> {
    const jobId = (event.runId && this.jobByRunId.get(event.runId))
      ?? (event.conversationId && this.jobByConversationId.get(event.conversationId));
    if (!jobId) return;

    const state = this.jobs.get(jobId);
    if (!state) return;
    if (state.job.stage === 'ready' || state.job.stage === 'failed' || state.job.stage === 'permission_required') {
      return;
    }

    if (event.status && event.status !== 'success') {
      this.updateAndEmit(state, {
        stage: 'failed',
        errorSummary: state.locale === 'zh'
          ? '本次生成中断了，点击可重新尝试。'
          : 'Build was interrupted. Tap to retry.',
      });
      return;
    }

    const app = this.options.localApps.get(state.job.appId);
    if (!app) {
      this.jobs.delete(jobId);
      return;
    }

    // Stage: self_check
    const collections = readCollectionsFromWorkspace(app.workspaceRoot).map((c) => c.name);
    this.updateAndEmit(state, {
      stage: 'self_check',
      previewMeta: {
        ...state.job.previewMeta,
        name: app.name,
        icon: app.icon ?? state.job.previewMeta.icon,
        collections,
      },
    });

    const validation = this.options.localApps.validate(app.id);
    if (validation.status !== 'healthy') {
      if (state.job.repairAttempts < MAX_AUTO_REPAIR_ATTEMPTS && state.job.conversationId) {
        const nextAttempt = state.job.repairAttempts + 1;
        this.updateAndEmit(state, {
          stage: 'auto_repair',
          repairAttempts: nextAttempt,
        });
        try {
          const diagnostics = validation.issues
            .filter((issue) => issue.severity === 'error')
            .slice(0, 10)
            .map((issue) => ({
              phase: 'build' as const,
              code: issue.code,
              message: issue.message,
            }));
          const guidance = this.options.localApps.getFixGuidance(app.id, {
            locale: state.locale,
            diagnostics: diagnostics.length > 0
              ? diagnostics
              : [{ phase: 'build', message: 'Validation failed; inspect manifest and UI files.' }],
          });
          const submitted = await this.options.submitSessionInput({
            conversationId: state.job.conversationId,
            clientMessageId: `space-autorepair-${randomUUID()}`,
            delivery: 'next',
            content: `[Automatic Mobile Self-Check Repair #${nextAttempt}]\n${guidance.prompt}`,
            origin: { type: 'system', source: 'internal' },
          });
          assertSubmissionAccepted(submitted);
          const nextRunId = extractRunId(submitted);
          if (nextRunId) {
            state.job.runId = nextRunId;
            this.jobByRunId.set(nextRunId, state.job.jobId);
          }
          return;
        } catch (error) {
          log.warn({ appId: app.id, err: error }, 'Automatic mobile build repair dispatch failed');
        }
      }

      const firstError = validation.issues.find((i) => i.severity === 'error')?.message;
      this.updateAndEmit(state, {
        stage: 'failed',
        errorSummary: firstError ?? (state.locale === 'zh' ? '应用自检未通过，请重试。' : 'Validation failed; please retry.'),
      });
      return;
    }

    // Check permission safety before auto-publishing
    const capabilities = readManifestCapabilities(app.workspaceRoot);
    const allAutoGrantable = isAutoGrantablePermissions(validation.permissions, capabilities);
    const addedElevated = validation.permissionDelta.added.filter(
      (perm) => !isAutoGrantablePermissions([perm], []),
    );
    const safeToAutoPublish = state.autoPublish
      && (state.job.mode === 'refine' ? addedElevated.length === 0 && capabilities.length === 0 : allAutoGrantable);

    if (!safeToAutoPublish) {
      this.updateAndEmit(state, {
        stage: 'permission_required',
        pendingPermissions: addedElevated.length > 0 ? addedElevated : validation.permissions,
      });
      return;
    }

    await this.publishAndFinalize(state);
  }

  async confirmPermissionAndPublish(appId: string): Promise<MobileAppBuildJob> {
    const existing = [...this.jobs.values()].find((s) => s.job.appId === appId);
    const app = this.options.localApps.get(appId);
    if (!app) throw new CapabilityError('NOT_FOUND', 'Space not found');

    if (existing) {
      return this.publishAndFinalize(existing);
    }

    const installed = await this.options.localApps.install(app.id);
    const seedCount = this.options.localApps.seedFromWorkspaceIfPresent(app.id);
    const now = Date.now();
    const job: MobileAppBuildJob = {
      jobId: `job-${randomUUID()}`,
      appId: installed.id,
      extensionId: installed.extensionId,
      mode: 'create',
      stage: 'ready',
      progress: 1,
      label: stageLabel('ready', isZhLocale(undefined, installed.name), 'create'),
      previewMeta: {
        name: installed.name,
        icon: installed.icon ?? inferIcon(installed.name),
        summary: installed.description,
        collections: readCollectionsFromWorkspace(installed.workspaceRoot).map((c) => c.name),
      },
      pendingPermissions: [],
      releaseId: installed.activeReleaseId,
      seedRecordCount: seedCount,
      suggestedRefinements: installed.suggestedRefinements ?? [],
      repairAttempts: 0,
      createdAtMs: now,
      updatedAtMs: now,
    };
    this.options.emit('local_app.build.stage', job);
    return job;
  }

  cancelJob(appId: string): { cancelled: true; deletedDraft: boolean } {
    for (const [jobId, state] of this.jobs) {
      if (state.job.appId === appId) {
        if (state.job.runId) this.jobByRunId.delete(state.job.runId);
        if (state.job.conversationId) this.jobByConversationId.delete(state.job.conversationId);
        this.jobs.delete(jobId);
      }
    }
    const app = this.options.localApps.get(appId);
    if (!app) return { cancelled: true, deletedDraft: false };
    this.clearPersistedJob(app.workspaceRoot);

    if (app.installationState !== 'installed') {
      this.options.localApps.deleteDraft(app.id);
      return { cancelled: true, deletedDraft: true };
    }
    return { cancelled: true, deletedDraft: false };
  }

  private async publishAndFinalize(state: InternalBuildState): Promise<MobileAppBuildJob> {
    this.updateAndEmit(state, { stage: 'publishing' });
    try {
      const installed = await this.options.localApps.install(state.job.appId);
      const installedCapabilities = readManifestCapabilities(installed.workspaceRoot);
      if (isAutoGrantablePermissions(installed.permissions, installedCapabilities)) {
        try {
          const grant = this.options.localApps.getUiGrant(installed.extensionId);
          if (!grant.granted && grant.manifestDigest) {
            this.options.localApps.grantUiPermissions(installed.extensionId, grant.manifestDigest);
          }
        } catch {
          // Best-effort auto-grant for Tier 0 permissions.
        }
      }

      const seedCount = state.job.mode === 'create'
        ? this.options.localApps.seedFromWorkspaceIfPresent(installed.id)
        : (installed.seedRecordCount ?? 0);
      const refreshed = this.options.localApps.get(installed.id) ?? installed;

      return this.updateAndEmit(state, {
        stage: 'ready',
        pendingPermissions: [],
        releaseId: refreshed.activeReleaseId,
        seedRecordCount: seedCount,
        suggestedRefinements: refreshed.suggestedRefinements ?? [],
        previewMeta: {
          ...state.job.previewMeta,
          name: refreshed.name,
          icon: refreshed.icon ?? state.job.previewMeta.icon,
          summary: refreshed.description,
          collections: readCollectionsFromWorkspace(refreshed.workspaceRoot).map((c) => c.name),
        },
        errorSummary: null,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      log.error({ appId: state.job.appId, err: error }, `Mobile auto-publish failed: ${msg}`);
      return this.updateAndEmit(state, {
        stage: 'failed',
        errorSummary: msg,
      });
    }
  }

  private async dispatchCreateBuild(
    appId: string,
    opts: {
      jobId: string;
      name: string;
      icon: string;
      summary?: string;
      prompt: string;
      referenceImage?: MobileAppImageInput;
      autoPublish: boolean;
      zh: boolean;
    },
  ): Promise<MobileAppBuildJob> {
    const app = this.options.localApps.get(appId);
    if (!app) throw new CapabilityError('NOT_FOUND', 'Space not found');

    const conversationId = this.options.localApps.resolveDevelopmentConversation(app.id);
    const submitted = await this.options.submitSessionInput({
      conversationId,
      clientMessageId: `space-create-${randomUUID()}`,
      delivery: 'next',
      content: opts.prompt,
      attachments: toSubmitAttachment(opts.referenceImage, 'reference.jpg'),
      origin: { type: 'system', source: 'internal' },
    });
    assertSubmissionAccepted(submitted);

    const runId = extractRunId(submitted);
    const now = Date.now();
    const job: MobileAppBuildJob = {
      jobId: opts.jobId,
      appId: app.id,
      extensionId: app.extensionId,
      conversationId,
      runId,
      mode: 'create',
      stage: 'structure',
      progress: stageProgress('structure'),
      label: stageLabel('structure', opts.zh, 'create'),
      previewMeta: {
        name: opts.name,
        icon: opts.icon,
        summary: opts.summary,
        collections: readCollectionsFromWorkspace(app.workspaceRoot).map((c) => c.name),
      },
      pendingPermissions: [],
      suggestedRefinements: [],
      repairAttempts: 0,
      createdAtMs: now,
      updatedAtMs: now,
    };

    const state: InternalBuildState = {
      job,
      autoPublish: opts.autoPublish,
      locale: opts.zh ? 'zh' : 'en',
    };
    this.registerState(state);
    this.persistJob(app.workspaceRoot, job);
    this.options.emit('local_app.build.stage', job);
    return job;
  }

  private registerState(state: InternalBuildState): void {
    this.jobs.set(state.job.jobId, state);
    if (state.job.runId) this.jobByRunId.set(state.job.runId, state.job.jobId);
    if (state.job.conversationId) this.jobByConversationId.set(state.job.conversationId, state.job.jobId);
  }

  private composePromptFromCreateRequest(input: MobileAppCreateRequest, zh: boolean): string {
    const lines = [
      `[Space Mobile Create — viewport: 390x844, locale: ${zh ? 'zh-CN' : 'en'}]`,
      'Build a complete, immediately usable mobile-first local app directly without asking follow-up questions.',
      'Use client.records with ui.collections in xopc.extension.json, ensure zero horizontal overflow at 390x844, touch targets >= 44px, and light/dark theme tokens.',
      'Write 2-3 realistic starter records in .xopc/seed-records.json (keyed by collection name) and 3 short refinement chips (<= 8 chars each) in .xopc/suggestions.json ({ "suggestedRefinements": [...] }).',
      '',
      `User idea: ${input.idea}`,
    ];
    if (input.recipe) {
      lines.push('', `Selected recipe: ${input.recipe.title} (${input.recipe.id})`);
      lines.push(`Recipe options: ${JSON.stringify(input.recipe.selections)}`);
    }
    if (input.sourceContext) {
      lines.push('', `Source context (${input.sourceContext.kind}: ${input.sourceContext.title}):`);
      lines.push(input.sourceContext.summary);
    }
    if (input.referenceImage) {
      lines.push('', 'A reference image is attached — match its visual hierarchy and core workflow cleanly for a 390x844 phone screen.');
    }
    return lines.join('\n');
  }
}
