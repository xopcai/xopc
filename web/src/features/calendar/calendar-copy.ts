import type { CalendarEventCategory, CalendarEventStatus, CalendarRecurrenceFreq } from '@xopcai/gateway-contract';

export interface CalendarCopy {
  title: string;
  today: string;
  newEvent: string;
  searchPlaceholder: string;
  allDay: string;
  noEvents: string;
  noEventsHint: string;
  views: {
    day: string;
    week: string;
    month: string;
    agenda: string;
  };
  weekdaysShort: readonly [string, string, string, string, string, string, string]; // Mon..Sun
  categoriesTitle: string;
  sourcesTitle: string;
  allSources: string;
  manualSource: string;
  clearFilters: string;
  toggleSidebar: string;
  shortcutsHint: string;
  categories: Record<CalendarEventCategory, string>;
  statuses: Record<CalendarEventStatus, string>;
  recurrence: {
    none: string;
    daily: string;
    weekdays: string;
    weekly: string;
    monthly: string;
  };
  inspector: {
    newEventTitle: string;
    editEventTitle: string;
    titlePlaceholder: string;
    startLabel: string;
    endLabel: string;
    allDayLabel: string;
    repeatLabel: string;
    categoryLabel: string;
    statusLabel: string;
    locationLabel: string;
    locationPlaceholder: string;
    meetingUrlLabel: string;
    meetingUrlPlaceholder: string;
    sourceLabel: string;
    sourcePlaceholder: string;
    sourceUrlLabel: string;
    sourceUrlPlaceholder: string;
    notesLabel: string;
    notesPlaceholder: string;
    openLink: string;
    openSource: string;
    joinMeeting: string;
    createAction: string;
    creating: string;
    saving: string;
    saved: string;
    deleteAction: string;
    confirmDelete: string;
    cancel: string;
    createdByAgent: string;
    openChat: string;
    conflictWarning: string;
    recurringScopeLabel: string;
    scopeOccurrence: string;
    scopeSeries: string;
    close: string;
    moreOptions: string;
    lessOptions: string;
    submitHint: string;
  };
  homeCard: {
    title: string;
    openCalendar: string;
    empty: string;
    allDay: string;
    moreCount: (count: number) => string;
    conflictBadge: string;
    nextUp: string;
  };
}

const ZH_COPY: CalendarCopy = {
  title: '日历',
  today: '今天',
  newEvent: '新建日程',
  searchPlaceholder: '搜索日程、地点或来源…',
  allDay: '全天',
  noEvents: '这段时间暂无日程',
  noEventsHint: '在时间轴拖拽划出时段，或让 Agent 从其他页面抓取日程写入。',
  views: {
    day: '日',
    week: '周',
    month: '月',
    agenda: '议程',
  },
  weekdaysShort: ['一', '二', '三', '四', '五', '六', '日'],
  categoriesTitle: '分类',
  sourcesTitle: '来源',
  allSources: '全部来源',
  manualSource: '手动创建',
  clearFilters: '重置筛选',
  toggleSidebar: '展开/收起侧栏',
  shortcutsHint: '快捷键：T 今天 · D/W/M/A 切视图 · ←/→ 翻页 · N 新建',
  categories: {
    meeting: '会议',
    work: '工作',
    focus: '专注',
    deadline: '截止',
    personal: '个人',
    other: '其他',
  },
  statuses: {
    confirmed: '已确认',
    tentative: '待定',
    cancelled: '已取消',
  },
  recurrence: {
    none: '不重复',
    daily: '每天',
    weekdays: '每个工作日',
    weekly: '每周',
    monthly: '每月',
  },
  inspector: {
    newEventTitle: '新建日程',
    editEventTitle: '日程详情',
    titlePlaceholder: '添加标题…',
    startLabel: '开始',
    endLabel: '结束',
    allDayLabel: '全天日程',
    repeatLabel: '重复',
    categoryLabel: '分类',
    statusLabel: '状态',
    locationLabel: '地点',
    locationPlaceholder: '会议室或地址',
    meetingUrlLabel: '会议链接',
    meetingUrlPlaceholder: 'https://...',
    sourceLabel: '来源',
    sourcePlaceholder: 'manual / feishu / dingtalk / web',
    sourceUrlLabel: '来源页面',
    sourceUrlPlaceholder: '原页面链接（便于一键回源）',
    notesLabel: '备注',
    notesPlaceholder: '补充议程、要点或上下文…',
    openLink: '打开',
    openSource: '查看原页面',
    joinMeeting: '进入会议',
    createAction: '创建日程',
    creating: '创建中…',
    saving: '保存中…',
    saved: '已自动保存',
    deleteAction: '删除日程',
    confirmDelete: '确认删除',
    cancel: '取消',
    createdByAgent: '由 Agent 录入',
    openChat: '查看对话',
    conflictWarning: '与其他日程存在时间冲突',
    recurringScopeLabel: '重复日程修改范围',
    scopeOccurrence: '仅本次',
    scopeSeries: '整个系列',
    close: '关闭详情',
    moreOptions: '添加地点、会议链接或更多',
    lessOptions: '收起更多选项',
    submitHint: '⌘↵ 快速创建',
  },
  homeCard: {
    title: '今日日程',
    openCalendar: '打开日历',
    empty: '今天暂无日程安排',
    allDay: '全天',
    moreCount: (count) => `还有 ${count} 项`,
    conflictBadge: '冲突',
    nextUp: '下一项',
  },
};

const EN_COPY: CalendarCopy = {
  title: 'Calendar',
  today: 'Today',
  newEvent: 'New event',
  searchPlaceholder: 'Search events, location, or source…',
  allDay: 'All day',
  noEvents: 'No events scheduled',
  noEventsHint: 'Drag across the time grid to create one, or ask an agent to import events from any page.',
  views: {
    day: 'Day',
    week: 'Week',
    month: 'Month',
    agenda: 'Agenda',
  },
  weekdaysShort: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
  categoriesTitle: 'Categories',
  sourcesTitle: 'Sources',
  allSources: 'All sources',
  manualSource: 'Manual',
  clearFilters: 'Reset filters',
  toggleSidebar: 'Toggle sidebar',
  shortcutsHint: 'Shortcuts: T Today · D/W/M/A Views · ←/→ Navigate · N New',
  categories: {
    meeting: 'Meeting',
    work: 'Work',
    focus: 'Focus',
    deadline: 'Deadline',
    personal: 'Personal',
    other: 'Other',
  },
  statuses: {
    confirmed: 'Confirmed',
    tentative: 'Tentative',
    cancelled: 'Cancelled',
  },
  recurrence: {
    none: 'Does not repeat',
    daily: 'Daily',
    weekdays: 'Weekdays (Mon–Fri)',
    weekly: 'Weekly',
    monthly: 'Monthly',
  },
  inspector: {
    newEventTitle: 'New event',
    editEventTitle: 'Event details',
    titlePlaceholder: 'Add title…',
    startLabel: 'Start',
    endLabel: 'End',
    allDayLabel: 'All day',
    repeatLabel: 'Repeat',
    categoryLabel: 'Category',
    statusLabel: 'Status',
    locationLabel: 'Location',
    locationPlaceholder: 'Room or address',
    meetingUrlLabel: 'Meeting link',
    meetingUrlPlaceholder: 'https://...',
    sourceLabel: 'Source',
    sourcePlaceholder: 'manual / feishu / dingtalk / web',
    sourceUrlLabel: 'Source page',
    sourceUrlPlaceholder: 'Original URL for quick jump-back',
    notesLabel: 'Notes',
    notesPlaceholder: 'Agenda, context, or key points…',
    openLink: 'Open',
    openSource: 'Open source',
    joinMeeting: 'Join meeting',
    createAction: 'Create event',
    creating: 'Creating…',
    saving: 'Saving…',
    saved: 'Saved',
    deleteAction: 'Delete event',
    confirmDelete: 'Confirm delete',
    cancel: 'Cancel',
    createdByAgent: 'Added by Agent',
    openChat: 'Open chat',
    conflictWarning: 'Overlaps with another event',
    recurringScopeLabel: 'Apply change to',
    scopeOccurrence: 'This occurrence',
    scopeSeries: 'Entire series',
    close: 'Close inspector',
    moreOptions: 'Add location, link, or more',
    lessOptions: 'Hide extra options',
    submitHint: '⌘↵ to create',
  },
  homeCard: {
    title: "Today's schedule",
    openCalendar: 'Open calendar',
    empty: 'Clear schedule today',
    allDay: 'All day',
    moreCount: (count) => `+${count} more`,
    conflictBadge: 'Overlap',
    nextUp: 'Next',
  },
};

export function calendarCopy(language: 'en' | 'zh'): CalendarCopy {
  return language === 'zh' ? ZH_COPY : EN_COPY;
}

export function recurrenceLabel(
  freq: CalendarRecurrenceFreq | null | undefined,
  copy: CalendarCopy,
): string {
  if (!freq) return copy.recurrence.none;
  return copy.recurrence[freq];
}
