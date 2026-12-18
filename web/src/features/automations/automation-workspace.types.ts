import type { ReactNode } from 'react';
import type { MessageBundle } from '@/i18n/messages';

import type { AutomationAction } from './automation-api';

export type CreateMode = 'blank' | 'draft' | 'quick';
export type AutomationFilter = 'all' | 'active' | 'paused' | 'completed' | 'running' | 'attention';
export type AutomationOwnership = 'user' | 'system';
export type AutomationSourceFilter = 'all' | AutomationAction['kind'];
export type AutomationsMessages = MessageBundle['automations'];
export type CronMessages = MessageBundle['cron'];
export type RunEventLabels = AutomationsMessages['events'];

export type AutomationsWorkspaceProps = {
  projectId?: string;
  embedded?: boolean;
  headerMain?: ReactNode;
  title?: string;
  subtitle?: string;
};
