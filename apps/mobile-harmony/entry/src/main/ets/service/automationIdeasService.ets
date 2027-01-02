import {
  buildAutomationIdeasPath,
  parseAutomationIdeasResponse,
} from '../common/automationIdeasProtocol';
import {
  XopcAutomationIdeaFeedbackAction,
  XopcAutomationIdeasResponse,
} from '../model/automationIdeas';
import { gatewaySession } from './gatewaySession';

interface FeedbackPayload {
  ideaId: string;
  intentKey?: string;
  action: XopcAutomationIdeaFeedbackAction;
}

interface ActivateDraftPayload {
  name: string;
  description?: string;
  cron: string;
  tz?: string;
  instruction: string;
  projectId?: string;
}

interface ActivatePayload {
  ideaId: string;
  intentKey?: string;
  draft: ActivateDraftPayload;
}

export class XopcAutomationIdeasService {
  async load(language: string, projectId: string = '', limit: number = 3): Promise<XopcAutomationIdeasResponse> {
    const path = buildAutomationIdeasPath(language, projectId, limit, false);
    const raw = await gatewaySession.request(path, 'GET');
    return parseAutomationIdeasResponse(raw);
  }

  async refresh(language: string, projectId: string = '', limit: number = 3): Promise<XopcAutomationIdeasResponse> {
    const path = buildAutomationIdeasPath(language, projectId, limit, true);
    const raw = await gatewaySession.request(path, 'POST', '{}');
    return parseAutomationIdeasResponse(raw);
  }

  async submitFeedback(
    ideaId: string,
    intentKey: string | undefined,
    action: XopcAutomationIdeaFeedbackAction,
  ): Promise<void> {
    const body: FeedbackPayload = { ideaId, action };
    if (intentKey) body.intentKey = intentKey;
    await gatewaySession.request('/api/automations/ideas/feedback', 'POST', JSON.stringify(body));
  }

  async activate(
    ideaId: string,
    intentKey: string | undefined,
    name: string,
    description: string | undefined,
    cron: string,
    tz: string | undefined,
    instruction: string,
    projectId: string | undefined,
  ): Promise<void> {
    const draft: ActivateDraftPayload = { name, cron, instruction };
    if (description) draft.description = description;
    if (tz) draft.tz = tz;
    if (projectId) draft.projectId = projectId;
    const body: ActivatePayload = { ideaId, draft };
    if (intentKey) body.intentKey = intentKey;
    await gatewaySession.request('/api/automations/ideas/activate', 'POST', JSON.stringify(body));
  }
}

export const automationIdeasService: XopcAutomationIdeasService = new XopcAutomationIdeasService();
