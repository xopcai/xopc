import { gatewaySession } from '../service/gatewaySession';
import { appSettings } from '../service/settings';
import { XopcHomeAction, XopcHomeDelivery, XopcHomeItem } from '../model/home';
import { XopcWorkspaceRepository } from '../repository/workspaceRepository';
import { XopcAutomationMetrics } from '../model/workspace';
import { mobileRoute, parseHome, homeCommand } from '../common/homeProtocol';

@ObservedV2
export class XopcProgressViewModel {
  @Trace needsUser: XopcHomeItem[] = [];
  @Trace background: XopcHomeItem[] = [];
  @Trace deliveries: XopcHomeDelivery[] = [];
  @Trace automationMetrics?: XopcAutomationMetrics;
  @Trace loading: boolean = true;
  @Trace homeError: string = '';
  @Trace actionError: string = '';
  @Computed get pendingCount(): number { return this.loading || this.homeError ? 0 : this.needsUser.length; }
  @Trace pending: boolean = false;
  private generation: number = 0;
  private workspace: XopcWorkspaceRepository = new XopcWorkspaceRepository();
  private homeRequest?: Promise<void>;

  dispose(): void {
    this.generation++;
    this.homeRequest = undefined;
  }

  async refresh(): Promise<void> {
    if (this.homeRequest) return this.homeRequest;
    const generation = ++this.generation;
    const request = this.loadHome(generation);
    this.homeRequest = request;
    void this.loadAutomationMetrics(generation);
    await request;
    if (generation === this.generation) {
      this.homeRequest = undefined;
      this.loading = false;
    }
  }
  private async loadHome(generation: number): Promise<void> {
    try {
      const home = parseHome(await gatewaySession.request('/api/home?locale=' + encodeURIComponent(appSettings.effectiveLanguage()) + '&attention=all'));
      if (generation !== this.generation) return;
      this.needsUser = home.needsUser; this.background = home.background;
      this.deliveries = Array.isArray(home.recentDeliveries) ? home.recentDeliveries.filter((item: XopcHomeDelivery): boolean =>
        !!item && typeof item.id === 'string' && typeof item.title === 'string' && typeof item.summary === 'string'
          && typeof item.href === 'string' && !!mobileRoute(item.href)) : [];
      this.homeError = '';
    } catch (error) { if (generation === this.generation) this.homeError = (error as Error).message; }
  }
  private async loadAutomationMetrics(generation: number): Promise<void> {
    try {
      const result = JSON.parse(await gatewaySession.request('/api/automations/metrics')) as XopcAutomationMetrics;
      if (typeof result.totalAutomations !== 'number' || typeof result.enabledAutomations !== 'number') {
        throw new Error('INVALID_AUTOMATION_METRICS');
      }
      if (generation === this.generation) this.automationMetrics = result;
    } catch (_error) {
      if (generation === this.generation) this.automationMetrics = undefined;
    }
  }
  async act(action: XopcHomeAction): Promise<void> {
    if (this.pending) return;
    this.pending = true; this.actionError = '';
    try {
      if (action.type === 'retry_task') {
        await this.workspace.retryTask(action.taskId ?? '');
      } else {
        const body = homeCommand(action);
        const path = action.type === 'connector_decision' ? '/api/home/decisions/respond'
          : action.type === 'retry_run' ? '/api/home/attention/retry' : '/api/home/attention/acknowledge';
        await gatewaySession.request(path, 'POST', JSON.stringify(body));
      }
      await this.homeRequest;
      await this.refresh();
    } catch (error) { this.actionError = (error as Error).message; }
    finally { this.pending = false; }
  }
}
