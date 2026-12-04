import { XopcMobileTab } from './mobileTabNavigation';

export type XopcExperiencePreset = 'focused' | 'standard' | 'full';

export type XopcDisclosureModuleId =
  | 'tasks'
  | 'projects'
  | 'calendar'
  | 'automations'
  | 'space'
  | 'apps'
  | 'capabilities';

export interface XopcDisclosureModuleState {
  unlocked: boolean;
  pinnedInNav: boolean;
  unlockedAt?: string;
  source?: string;
}

export interface XopcWorkspaceDisclosureModules {
  tasks: XopcDisclosureModuleState;
  projects: XopcDisclosureModuleState;
  calendar: XopcDisclosureModuleState;
  automations: XopcDisclosureModuleState;
  space: XopcDisclosureModuleState;
  apps: XopcDisclosureModuleState;
  capabilities: XopcDisclosureModuleState;
}

export interface XopcWorkspaceDisclosureState {
  version: number;
  preset: XopcExperiencePreset;
  firstSeenAt: string;
  completedTurns: number;
  activeDays: number;
  deepUnderstandingInvite: string;
  modules: XopcWorkspaceDisclosureModules;
}

export interface RawDisclosureModuleState {
  unlocked?: boolean;
  pinnedInNav?: boolean;
  unlockedAt?: string;
  source?: string;
}

export interface RawDisclosureModules {
  tasks?: RawDisclosureModuleState;
  projects?: RawDisclosureModuleState;
  calendar?: RawDisclosureModuleState;
  automations?: RawDisclosureModuleState;
  space?: RawDisclosureModuleState;
  apps?: RawDisclosureModuleState;
  capabilities?: RawDisclosureModuleState;
}

export interface RawWorkspaceDisclosureBody {
  version?: number;
  preset?: string;
  firstSeenAt?: string;
  completedTurns?: number;
  activeDays?: number;
  deepUnderstandingInvite?: string;
  modules?: RawDisclosureModules;
}

export interface RawWorkspaceDisclosureResponse {
  ok?: boolean;
  state?: RawWorkspaceDisclosureBody;
  version?: number;
  preset?: string;
  firstSeenAt?: string;
  completedTurns?: number;
  activeDays?: number;
  deepUnderstandingInvite?: string;
  modules?: RawDisclosureModules;
}

export const ALL_DISCLOSURE_MODULES: XopcDisclosureModuleId[] = [
  'tasks',
  'projects',
  'calendar',
  'automations',
  'space',
  'apps',
  'capabilities',
];

function emptyModule(): XopcDisclosureModuleState {
  return { unlocked: false, pinnedInNav: false };
}

function pinnedPresetModule(): XopcDisclosureModuleState {
  return { unlocked: true, pinnedInNav: true, source: 'preset' };
}

export function createDefaultWorkspaceDisclosureState(): XopcWorkspaceDisclosureState {
  return {
    version: 1,
    preset: 'focused',
    firstSeenAt: '',
    completedTurns: 0,
    activeDays: 1,
    deepUnderstandingInvite: 'pending',
    modules: {
      tasks: emptyModule(),
      projects: emptyModule(),
      calendar: emptyModule(),
      automations: emptyModule(),
      space: emptyModule(),
      apps: emptyModule(),
      capabilities: emptyModule(),
    },
  };
}

export function createWorkspaceDisclosureForPreset(preset: XopcExperiencePreset): XopcWorkspaceDisclosureState {
  if (preset === 'focused') {
    return createDefaultWorkspaceDisclosureState();
  }
  if (preset === 'standard') {
    return {
      version: 1,
      preset: 'standard',
      firstSeenAt: '',
      completedTurns: 0,
      activeDays: 1,
      deepUnderstandingInvite: 'pending',
      modules: {
        tasks: pinnedPresetModule(),
        projects: pinnedPresetModule(),
        calendar: pinnedPresetModule(),
        automations: emptyModule(),
        space: emptyModule(),
        apps: pinnedPresetModule(),
        capabilities: emptyModule(),
      },
    };
  }
  return {
    version: 1,
    preset: 'full',
    firstSeenAt: '',
    completedTurns: 0,
    activeDays: 1,
    deepUnderstandingInvite: 'pending',
    modules: {
      tasks: pinnedPresetModule(),
      projects: pinnedPresetModule(),
      calendar: pinnedPresetModule(),
      automations: pinnedPresetModule(),
      space: pinnedPresetModule(),
      apps: pinnedPresetModule(),
      capabilities: pinnedPresetModule(),
    },
  };
}

export function getDisclosureModuleState(
  state: XopcWorkspaceDisclosureState,
  moduleId: XopcDisclosureModuleId,
): XopcDisclosureModuleState {
  if (moduleId === 'tasks') return state.modules.tasks;
  if (moduleId === 'projects') return state.modules.projects;
  if (moduleId === 'calendar') return state.modules.calendar;
  if (moduleId === 'automations') return state.modules.automations;
  if (moduleId === 'space') return state.modules.space;
  if (moduleId === 'apps') return state.modules.apps;
  return state.modules.capabilities;
}

export function setDisclosureModuleState(
  state: XopcWorkspaceDisclosureState,
  moduleId: XopcDisclosureModuleId,
  next: XopcDisclosureModuleState,
): XopcWorkspaceDisclosureState {
  const modules: XopcWorkspaceDisclosureModules = {
    tasks: moduleId === 'tasks' ? next : state.modules.tasks,
    projects: moduleId === 'projects' ? next : state.modules.projects,
    calendar: moduleId === 'calendar' ? next : state.modules.calendar,
    automations: moduleId === 'automations' ? next : state.modules.automations,
    space: moduleId === 'space' ? next : state.modules.space,
    apps: moduleId === 'apps' ? next : state.modules.apps,
    capabilities: moduleId === 'capabilities' ? next : state.modules.capabilities,
  };
  return {
    version: state.version,
    preset: state.preset,
    firstSeenAt: state.firstSeenAt,
    completedTurns: state.completedTurns,
    activeDays: state.activeDays,
    deepUnderstandingInvite: state.deepUnderstandingInvite,
    modules,
  };
}

export function isCoreMobileTabUnlocked(
  disclosure: XopcWorkspaceDisclosureState,
  tab: XopcMobileTab,
): boolean {
  if (disclosure.preset === 'full') return true;
  if (tab === 'ada' || tab === 'conversations') return true;
  if (tab === 'workbench') {
    return disclosure.modules.tasks.pinnedInNav
      || disclosure.modules.projects.pinnedInNav
      || disclosure.modules.calendar.pinnedInNav;
  }
  if (tab === 'notes') {
    return disclosure.modules.space.unlocked && disclosure.modules.space.pinnedInNav;
  }
  if (tab === 'library') {
    return disclosure.modules.space.pinnedInNav || disclosure.modules.apps.pinnedInNav;
  }
  return true;
}

function parseModule(raw?: RawDisclosureModuleState): XopcDisclosureModuleState {
  if (!raw) return emptyModule();
  return {
    unlocked: Boolean(raw.unlocked),
    pinnedInNav: Boolean(raw.pinnedInNav),
    unlockedAt: typeof raw.unlockedAt === 'string' && raw.unlockedAt.length > 0 ? raw.unlockedAt : undefined,
    source: typeof raw.source === 'string' && raw.source.length > 0 ? raw.source : undefined,
  };
}

function normalizePreset(raw?: string): XopcExperiencePreset {
  if (raw === 'standard') return 'standard';
  if (raw === 'full') return 'full';
  return 'focused';
}

export function parseWorkspaceDisclosurePayload(raw: RawWorkspaceDisclosureResponse): XopcWorkspaceDisclosureState {
  const body: RawWorkspaceDisclosureBody = raw.state ?? raw;
  const mods = body.modules;
  return {
    version: typeof body.version === 'number' ? body.version : 1,
    preset: normalizePreset(body.preset),
    firstSeenAt: typeof body.firstSeenAt === 'string' ? body.firstSeenAt : '',
    completedTurns: typeof body.completedTurns === 'number' ? body.completedTurns : 0,
    activeDays: typeof body.activeDays === 'number' ? body.activeDays : 1,
    deepUnderstandingInvite: typeof body.deepUnderstandingInvite === 'string' ? body.deepUnderstandingInvite : 'pending',
    modules: {
      tasks: parseModule(mods?.tasks),
      projects: parseModule(mods?.projects),
      calendar: parseModule(mods?.calendar),
      automations: parseModule(mods?.automations),
      space: parseModule(mods?.space),
      apps: parseModule(mods?.apps),
      capabilities: parseModule(mods?.capabilities),
    },
  };
}

export function experiencePresetLabel(preset: XopcExperiencePreset): string {
  if (preset === 'standard') return '标准';
  if (preset === 'full') return '完整';
  return '专注';
}

export function experiencePresetSummary(preset: XopcExperiencePreset): string {
  if (preset === 'standard') return '对话、工作台与常用空间常驻';
  if (preset === 'full') return '显示全部底部标签与高级能力';
  return '仅保留核心对话，模块按需生长';
}

export function disclosureModuleTitle(moduleId: XopcDisclosureModuleId): string {
  if (moduleId === 'tasks') return '任务';
  if (moduleId === 'projects') return '项目';
  if (moduleId === 'calendar') return '日程';
  if (moduleId === 'automations') return '自动化';
  if (moduleId === 'space') return '笔记与空间';
  if (moduleId === 'apps') return '本地应用';
  return '能力与连接';
}

export function disclosureModuleSubtitle(moduleId: XopcDisclosureModuleId): string {
  if (moduleId === 'tasks') return '工作台任务清单与待办提醒';
  if (moduleId === 'projects') return '跨对话组织项目与上下文';
  if (moduleId === 'calendar') return '今日日程与时间安排';
  if (moduleId === 'automations') return '定时任务与后台自动执行';
  if (moduleId === 'space') return '笔记、语音记录与资料库';
  if (moduleId === 'apps') return '探索与固定个性化本地应用';
  return '插件、技能、MCP 连接与设备';
}
