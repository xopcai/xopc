import type { GlobalHit } from '@/features/search/global-command-palette/types';
import { messages } from '@/i18n/messages';
import type { StoredLanguage } from '@/lib/storage';
import type { NavigateFunction } from 'react-router-dom';

export function buildAutomationActionHits(
  language: StoredLanguage,
  navigate: NavigateFunction,
  closePalette: () => void,
): Array<Omit<GlobalHit, 'rank'>> {
  const m = messages(language);
  const a = m.commandPalette.actions;
  const groupLabel = m.commandPalette.groups.actions;

  return [
    {
      kind: 'action',
      id: 'action:local-app:create',
      title: a.createLocalApp,
      subtitle: a.createLocalAppSubtitle,
      groupLabel,
      keywords: ['app', 'local app', 'create app', 'tool', 'workshop', 'coder', '应用', '创建应用', '工具', '工坊'],
      run: () => {
        closePalette();
        navigate('/apps/new');
      },
    },
    {
      kind: 'action',
      id: 'action:automation:create',
      title: language === 'zh' ? '创建自动化' : 'Create automation',
      subtitle: language === 'zh' ? '打开自动化页面并新建触发器与执行动作' : 'Open automations to create a trigger and action',
      groupLabel,
      keywords: ['automation', 'schedule', 'trigger', 'action', 'timer', 'cron', '自动化', '创建自动化', '定时任务', '触发器'],
      run: () => {
        closePalette();
        navigate('/tasks/automations?action=create');
      },
    },
    {
      kind: 'action',
      id: 'action:automation:manage',
      title: language === 'zh' ? '管理自动化' : 'Manage automations',
      subtitle: language === 'zh' ? '查看所有自动化规则与运行记录' : 'View automations and run history',
      groupLabel,
      keywords: ['automation', 'schedule', 'tasks', 'runs', '自动化', '管理自动化', '运行记录'],
      run: () => {
        closePalette();
        navigate('/tasks/automations');
      },
    },
    {
      kind: 'action',
      id: 'action:skills:manage',
      title: a.manageSkills,
      subtitle: a.manageSkillsSubtitle,
      groupLabel,
      keywords: ['skills', 'skill', 'catalog'],
      run: () => {
        closePalette();
        navigate('/capabilities/skills');
      },
    },
    {
      kind: 'action',
      id: 'action:skills:reload',
      title: a.reloadSkills,
      subtitle: a.reloadSkillsSubtitle,
      groupLabel,
      keywords: ['skills', 'reload', 'refresh'],
      run: () => {
        closePalette();
        void import('@/features/skills/skill-reload-api').then(({ reloadSkills }) => reloadSkills());
      },
    },
  ];
}
