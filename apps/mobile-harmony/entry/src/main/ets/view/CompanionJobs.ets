import { xopcConfirmDialog, xopcSheetOptions } from '../common/dialogActions';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { gatewaySession } from '../service/gatewaySession';

interface Plane { control?: boolean; version: number; minVersion: number; capabilities: string[]; }
interface Workspace { workspaceId: string; label: string; }
interface Device { deviceId: string; endpointId?: string; displayName: string; kind: string; lifecycle: string; workspaces: Workspace[]; }
interface Approval { approvalId: string; summary: string; expiresAt?: number; }
interface Delivery { state: string; worktreeBranch?: string; }
interface Job {
  jobId: string; updatedAt: number; title: string; deviceName: string; workspaceLabel?: string; kind: string; status: string;
  error?: string; summary?: string; cancelPending?: boolean; pendingApproval?: Approval; delivery: Delivery;
}
interface Fields { endpointId?: string; workspaceId?: string; workspaceLabel?: string; action?: string; decision?: string; }
interface Payload extends Fields { jobs?: Job[]; devices?: Device[]; executionPlane?: Plane; }
interface Envelope { ok: boolean; payload?: Payload; }

@ComponentV2
export struct CompanionJobsButton {
  @Param conversationId: string = '';
  @Param zh: boolean = false;
  @Param active: boolean = false;
  @Param running: boolean = false;
  @Local colors: XopcThemeColors = appThemeColors;
  @Local open: boolean = false;
  @Local busy: boolean = false;
  @Local compatible: boolean = false;
  @Local issue: string = '';
  @Local devices: Device[] = [];
  @Local jobs: Job[] = [];
  @Local selection: Fields = {};
  private epoch: number = 0;
  private timer: number = -1;
  private revision: number = -1;

  aboutToAppear(): void { this.reset(); }
  aboutToDisappear(): void { this.epoch++; clearTimeout(this.timer); }

  @Monitor('conversationId', 'active')
  reset(): void {
    this.open = false;
    this.compatible = false;
    this.selection = {};
    this.devices = [];
    this.jobs = [];
    this.issue = '';
    this.revision = gatewaySession.connectionRevision();
    this.refresh();
  }

  @Monitor('open', 'running')
  refresh(): void {
    clearTimeout(this.timer);
    const token = ++this.epoch;
    if (this.active && this.conversationId) void this.load(token, true);
  }

  private target(): string { return '/api/endpoint-tools/targets/' + encodeURIComponent(this.conversationId); }
  private path(job: Job): string { return '/api/execution/jobs/' + encodeURIComponent(job.jobId); }

  private async request(path: string, method: string = 'GET', fields?: Fields): Promise<Payload> {
    const revision = this.revision;
    gatewaySession.assertConnection(revision);
    const data = JSON.parse(await gatewaySession.request(path, method, fields ? JSON.stringify(fields) : '')) as Envelope;
    gatewaySession.assertConnection(revision);
    if (!data.ok) throw new Error('EXECUTION_FAILED');
    return data.payload ?? {};
  }

  private async load(token: number, initial: boolean): Promise<void> {
    try {
      if (initial) {
        const plane = (await this.request('/api/endpoint-tools/compatibility')).executionPlane;
        if (token !== this.epoch) return;
        this.compatible = !!plane && plane.version >= 1 && plane.minVersion === 1 && plane.capabilities.includes('execution.plane.v1');
        if (!this.compatible) {
          this.issue = this.zh ? '请更新客户端和网关' : 'Update the app and gateway';
          return;
        }
        if (!plane?.control) {
          this.compatible = false;
          this.issue = this.zh ? '当前账号没有执行控制权限' : 'This account cannot control execution';
          return;
        }
        const selection = await this.request(this.target() + '?optional=1');
        if (token !== this.epoch) return;
        this.selection = selection;
        if (this.open) {
          const devices = (await this.request('/api/execution/environments')).devices ?? [];
          if (token !== this.epoch) return;
          this.devices = devices.filter((d: Device) => d.kind === 'desktop' || d.kind === 'sandbox');
        }
      }
      const jobs = (await this.request('/api/execution/jobs?conversationId=' + encodeURIComponent(this.conversationId))).jobs ?? [];
      if (token !== this.epoch) return;
      this.jobs = jobs;
      if (this.open || jobs.some((j: Job) => !['cancelled', 'succeeded', 'failed', 'unknown'].includes(j.status))) {
        this.timer = setTimeout((): void => { void this.load(token, false); }, this.open ? 3000 : 8000);
      }
    } catch {
      if (token === this.epoch) this.issue = this.zh ? '无法加载执行环境' : 'Execution unavailable';
    }
  }

  private async send(path: string, fields?: Fields, method: string = 'POST'): Promise<void> {
    if (this.busy || !this.compatible) return;
    const id = this.conversationId;
    this.busy = true;
    this.issue = '';
    try {
      if (fields?.action === 'discard') {
        const ok = await xopcConfirmDialog(this.getUIContext(), {
          title: this.zh ? '丢弃工作区更改？' : 'Discard worktree changes?',
          message: this.zh ? '此操作不可撤销' : 'This cannot be undone.',
          confirmLabel: this.zh ? '丢弃' : 'Discard', destructive: true,
        });
        if (!ok || id !== this.conversationId || !this.open) return;
      }
      await this.request(path, method, fields);
    } catch {
      if (id === this.conversationId) this.issue = this.zh ? '操作未确认，请刷新状态' : 'Action unconfirmed. Refresh status.';
    } finally {
      this.busy = false;
      if (id === this.conversationId) this.refresh();
    }
  }

  private status(job: Job): string {
    if (!this.zh) return job.status.replace(/_/g, ' ');
    const names: Record<string, string> = {
      'created': '准备中', 'running': '执行中', 'awaiting_approval': '等待授权', 'awaiting_input': '等待输入',
      'waiting_device': '等待设备', 'succeeded': '已完成', 'failed': '失败', 'cancelled': '已停止', 'cancelling': '正在停止'
    };
    return names[job.status] ?? '待确认';
  }

  @Builder
  jobRow(job: Job) {
    Column({ space: 8 }) {
      Text(job.title).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
      Text(job.deviceName + ' · ' + (job.workspaceLabel ?? '') + ' · ' + this.status(job)).fontColor(this.colors.secondary)
      if (job.summary || job.error) { Text(job.error ?? job.summary ?? '').maxLines(6).fontColor(this.colors.foreground) }
      if (job.cancelPending) { Text(this.zh ? '等待电脑确认停止' : 'Waiting for stop confirmation') }
      if (job.kind === 'coding_agent' && job.status === 'awaiting_approval' && job.pendingApproval) {
        Text(job.pendingApproval.summary).fontColor(this.colors.foreground)
        if ((job.pendingApproval.expiresAt ?? 0) > Date.now()) {
          Row({ space: 8 }) {
            ForEach(['approve', 'deny'], (decision: string) => {
              Button(decision === 'approve' ? (this.zh ? '允许本次' : 'Allow once') : (this.zh ? '拒绝' : 'Deny'))
                .onClick(() => { void this.send(this.path(job) + '/approvals/' + encodeURIComponent(job.pendingApproval?.approvalId ?? ''), { decision: decision }); })
            }, (decision: string): string => decision)
          }
        } else { Text(this.zh ? '授权已过期' : 'Approval expired') }
      }
      if (job.kind === 'coding_agent' && !job.cancelPending && ['running', 'awaiting_input', 'awaiting_approval', 'unknown'].includes(job.status)) {
        Button(this.zh ? '停止' : 'Stop').onClick(() => { void this.send(this.path(job) + '/cancel', {}); })
      }
      if (['succeeded', 'failed', 'cancelled'].includes(job.status) && ['none', 'ready_for_review'].includes(job.delivery.state) && job.delivery.worktreeBranch) {
        Row({ space: 6 }) {
          if (job.status === 'succeeded') {
            Button(this.zh ? '合并' : 'Merge').onClick(() => { void this.send(this.path(job) + '/finalize', { action: 'merge_to_current' }); })
          }
          Button(this.zh ? '保留分支' : 'Keep branch').onClick(() => { void this.send(this.path(job) + '/finalize', { action: 'keep_branch' }); })
          Button(this.zh ? '丢弃' : 'Discard').onClick(() => { void this.send(this.path(job) + '/finalize', { action: 'discard' }); })
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start).enabled(!this.busy)
  }

  @Builder
  sheet() {
    Scroll() {
      Column({ space: 12 }) {
        Text(this.zh ? '执行环境' : 'Execution').fontSize(20).fontColor(this.colors.foreground)
        if (this.issue) {
          Text(this.issue).fontColor(this.colors.danger)
          Button(this.zh ? '重试' : 'Retry').onClick(() => { this.issue = ''; this.refresh(); })
        }
        if (this.compatible) {
          ForEach(this.devices, (d: Device) => {
            if (!d.endpointId || d.lifecycle !== 'online') {
              Text(d.displayName + ' · ' + d.lifecycle).fontColor(this.colors.secondary)
            } else if (d.workspaces.length === 0) {
              Button(d.displayName).enabled(!this.busy && !this.running)
                .onClick(() => { void this.send(this.target(), { endpointId: d.endpointId }, 'PUT'); })
            } else {
              ForEach(d.workspaces, (ws: Workspace) => {
                Button((ws.workspaceId === this.selection.workspaceId && d.endpointId === this.selection.endpointId ? '✓ ' : '') +
                  d.displayName + ' · ' + ws.label + ' · ' + ws.workspaceId.slice(0, 8)).enabled(!this.busy && !this.running)
                  .onClick(() => { void this.send(this.target(), { endpointId: d.endpointId, workspaceId: ws.workspaceId, workspaceLabel: ws.label }, 'PUT'); })
              }, (ws: Workspace): string => ws.workspaceId + ':' + ws.label)
            }
          }, (device: Device): string => (device.endpointId ?? device.deviceId) + ':' + JSON.stringify(device))
          if (this.selection.endpointId) {
            Button(this.zh ? '取消固定' : 'Unpin').enabled(!this.busy && !this.running)
              .onClick(() => { void this.send(this.target(), undefined, 'DELETE'); })
          }
          Blank().height(4)
          if (!this.jobs.length) { Text(this.zh ? '暂无任务' : 'No jobs').fontColor(this.colors.secondary) }
          ForEach(this.jobs, (job: Job) => { this.jobRow(job) },
            (job: Job): string => job.jobId + ':' + job.updatedAt.toString())
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(20)
    }.width('100%').height('100%')
  }

  private caption(): string {
    if (this.jobs.some((job: Job) => job.status === 'awaiting_approval')) return this.zh ? '等待授权' : 'Approval needed';
    return this.selection.workspaceLabel ?? (this.zh ? '执行环境' : 'Execution');
  }

  build() {
    Button(this.caption()).height(32).fontSize(13).fontColor(this.colors.foreground).backgroundColor(this.colors.panel)
      .onClick(() => { this.open = true; })
      .bindSheet($$this.open, this.sheet, xopcSheetOptions('large'))
  }
}
