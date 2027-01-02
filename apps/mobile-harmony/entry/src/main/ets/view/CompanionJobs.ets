import { xopcConfirmDialog, xopcSheetOptions } from '../common/dialogActions';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { gatewaySession } from '../service/gatewaySession';

interface Plane { control?: boolean; version: number; minVersion: number; capabilities: string[]; }
interface Workspace { workspaceId: string; label: string; }
interface Device { deviceId: string; endpointId?: string; displayName: string; kind: string; lifecycle: string; capabilities?: string[]; workspaces: Workspace[]; }
interface Approval { approvalId: string; summary: string; expiresAt?: number; }
interface Delivery { state: string; worktreeBranch?: string; }
interface Job {
  jobId: string; updatedAt: number; title: string; deviceName: string; workspaceLabel?: string; kind: string; status: string;
  error?: string; summary?: string; cancelPending?: boolean; pendingApproval?: Approval; delivery: Delivery;
}
interface Fields { endpointId?: string; displayName?: string; workspaceId?: string; workspaceLabel?: string; action?: string; decision?: string; }
interface Payload extends Fields { jobs?: Job[]; devices?: Device[]; executionPlane?: Plane; }
interface Envelope { ok: boolean; payload?: Payload; }

const EXECUTABLE_DESKTOP_CAPABILITIES: string[] = ['read', 'edit', 'exec', 'coding_agent'];

export function isExecutableDesktopDevice(device: Device): boolean {
  if (device.kind !== 'desktop') return false;
  if (device.workspaces && device.workspaces.length > 0) return true;
  return (device.capabilities ?? []).some((cap: string) => EXECUTABLE_DESKTOP_CAPABILITIES.includes(cap));
}

@ObservedV2
export class CompanionJobsState {
  @Trace open: boolean = false;
  @Trace busy: boolean = false;
  @Trace compatible: boolean = false;
  @Trace issue: string = '';
  @Trace devices: Device[] = [];
  @Trace jobs: Job[] = [];
  @Trace selection: Fields = {};
  conversationId: string = '';
  active: boolean = false;
  zh: boolean = false;
  private epoch: number = 0;
  private timer: number = -1;
  private revision: number = -1;

  get visible(): boolean {
    return this.compatible && (
      this.open ||
      this.devices.some((device: Device) => isExecutableDesktopDevice(device)) ||
      !!this.selection.endpointId ||
      this.jobs.length > 0
    );
  }

  get needsAttention(): boolean {
    return this.visible && this.jobs.some((job: Job) => job.status === 'awaiting_approval');
  }

  sync(conversationId: string, active: boolean, zh: boolean): void {
    this.zh = zh;
    const rev = gatewaySession.connectionRevision();
    const changed = conversationId !== this.conversationId || rev !== this.revision;
    this.conversationId = conversationId;
    this.active = active;
    if (changed) {
      this.open = false;
      this.compatible = false;
      this.selection = {};
      this.devices = [];
      this.jobs = [];
      this.issue = '';
      this.revision = rev;
    }
    this.refresh();
  }

  dispose(): void {
    this.epoch++;
    clearTimeout(this.timer);
    this.timer = -1;
  }

  refresh(): void {
    clearTimeout(this.timer);
    this.timer = -1;
    const token = ++this.epoch;
    if (this.active && this.conversationId) {
      void this.load(token, true);
    }
  }

  target(): string { return '/api/endpoint-tools/targets/' + encodeURIComponent(this.conversationId); }
  path(job: Job): string { return '/api/execution/jobs/' + encodeURIComponent(job.jobId); }

  async request(path: string, method: string = 'GET', fields?: Fields): Promise<Payload> {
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
        const protocolOk = !!plane && plane.version >= 1 && plane.minVersion <= 1 && plane.capabilities.includes('execution.plane.v1');
        if (!protocolOk || !plane?.control) {
          this.compatible = false;
          this.devices = [];
          this.jobs = [];
          this.selection = {};
          if (this.open) {
            this.issue = !protocolOk
              ? (this.zh ? '请更新客户端和网关' : 'Update the app and gateway')
              : (this.zh ? '当前账号没有执行控制权限' : 'This account cannot control execution');
          }
          return;
        }
        this.compatible = true;
        this.issue = '';
        const selection = await this.request(this.target() + '?optional=1');
        if (token !== this.epoch) return;
        this.selection = selection;
        const devices = (await this.request('/api/execution/environments')).devices ?? [];
        if (token !== this.epoch) return;
        this.devices = devices.filter((d: Device) => d.kind === 'sandbox' || isExecutableDesktopDevice(d));
      }
      const jobs = (await this.request('/api/execution/jobs?conversationId=' + encodeURIComponent(this.conversationId))).jobs ?? [];
      if (token !== this.epoch) return;
      this.jobs = jobs;
      if (this.open || jobs.some((j: Job) => !['cancelled', 'succeeded', 'failed', 'unknown'].includes(j.status))) {
        this.timer = setTimeout((): void => { void this.load(token, false); }, this.open ? 3000 : 8000);
      }
    } catch {
      if (token === this.epoch && this.open) this.issue = this.zh ? '无法加载执行环境' : 'Execution unavailable';
    }
  }
}

@ComponentV2
export struct CompanionJobsButton {
  @Param state: CompanionJobsState = new CompanionJobsState();
  @Param zh: boolean = false;
  @Param running: boolean = false;
  @Local colors: XopcThemeColors = appThemeColors;

  private async send(path: string, fields?: Fields, method: string = 'POST'): Promise<void> {
    if (this.state.busy || !this.state.compatible) return;
    const id = this.state.conversationId;
    this.state.busy = true;
    this.state.issue = '';
    try {
      if (fields?.action === 'discard') {
        const ok = await xopcConfirmDialog(this.getUIContext(), {
          title: this.zh ? '丢弃工作区更改？' : 'Discard worktree changes?',
          message: this.zh ? '此操作不可撤销' : 'This cannot be undone.',
          confirmLabel: this.zh ? '丢弃' : 'Discard', destructive: true,
        });
        if (!ok || id !== this.state.conversationId || !this.state.open) return;
      }
      await this.state.request(path, method, fields);
    } catch {
      if (id === this.state.conversationId) this.state.issue = this.zh ? '操作未确认，请刷新状态' : 'Action unconfirmed. Refresh status.';
    } finally {
      this.state.busy = false;
      if (id === this.state.conversationId) this.state.refresh();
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
      Text([job.deviceName, job.workspaceLabel ?? '', this.status(job)].filter((part: string) => part.length > 0).join(' · ')).fontColor(this.colors.secondary)
      if (job.summary || job.error) { Text(job.error ?? job.summary ?? '').maxLines(6).fontColor(this.colors.foreground) }
      if (job.cancelPending) { Text(this.zh ? '等待电脑确认停止' : 'Waiting for stop confirmation') }
      if (job.kind === 'coding_agent' && job.status === 'awaiting_approval' && job.pendingApproval) {
        Text(job.pendingApproval.summary).fontColor(this.colors.foreground)
        if ((job.pendingApproval.expiresAt ?? 0) > Date.now()) {
          Row({ space: 8 }) {
            ForEach(['approve', 'deny'], (decision: string) => {
              Button(decision === 'approve' ? (this.zh ? '允许本次' : 'Allow once') : (this.zh ? '拒绝' : 'Deny'))
                .onClick(() => { void this.send(this.state.path(job) + '/approvals/' + encodeURIComponent(job.pendingApproval?.approvalId ?? ''), { decision: decision }); })
            }, (decision: string): string => decision)
          }
        } else { Text(this.zh ? '授权已过期' : 'Approval expired') }
      }
      if (job.kind === 'coding_agent' && !job.cancelPending && ['running', 'awaiting_input', 'awaiting_approval', 'unknown'].includes(job.status)) {
        Button(this.zh ? '停止' : 'Stop').onClick(() => { void this.send(this.state.path(job) + '/cancel', {}); })
      }
      if (['succeeded', 'failed', 'cancelled'].includes(job.status) && ['none', 'ready_for_review'].includes(job.delivery.state) && job.delivery.worktreeBranch) {
        Row({ space: 6 }) {
          if (job.status === 'succeeded') {
            Button(this.zh ? '合并' : 'Merge').onClick(() => { void this.send(this.state.path(job) + '/finalize', { action: 'merge_to_current' }); })
          }
          Button(this.zh ? '保留分支' : 'Keep branch').onClick(() => { void this.send(this.state.path(job) + '/finalize', { action: 'keep_branch' }); })
          Button(this.zh ? '丢弃' : 'Discard').onClick(() => { void this.send(this.state.path(job) + '/finalize', { action: 'discard' }); })
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start).enabled(!this.state.busy)
  }

  @Builder
  sheet() {
    Scroll() {
      Column({ space: 12 }) {
        Text(this.zh ? '执行环境' : 'Execution').fontSize(20).fontColor(this.colors.foreground)
        if (this.state.issue) {
          Text(this.state.issue).fontColor(this.colors.danger)
          Button(this.zh ? '重试' : 'Retry').onClick(() => { this.state.issue = ''; this.state.refresh(); })
        }
        if (this.state.compatible) {
          ForEach(this.state.devices, (d: Device) => {
            if (!d.endpointId || d.lifecycle !== 'online') {
              Text(d.displayName + ' · ' + d.lifecycle).fontColor(this.colors.secondary)
            } else if (d.workspaces.length === 0) {
              Button(d.displayName).enabled(!this.state.busy && !this.running)
                .onClick(() => { void this.send(this.state.target(), { endpointId: d.endpointId }, 'PUT'); })
            } else {
              ForEach(d.workspaces, (ws: Workspace) => {
                Button((ws.workspaceId === this.state.selection.workspaceId && d.endpointId === this.state.selection.endpointId ? '✓ ' : '') +
                  d.displayName + ' · ' + ws.label + ' · ' + ws.workspaceId.slice(0, 8)).enabled(!this.state.busy && !this.running)
                  .onClick(() => { void this.send(this.state.target(), { endpointId: d.endpointId, workspaceId: ws.workspaceId, workspaceLabel: ws.label }, 'PUT'); })
              }, (ws: Workspace): string => ws.workspaceId + ':' + ws.label)
            }
          }, (device: Device): string => (device.endpointId ?? device.deviceId) + ':' + JSON.stringify(device))
          if (this.state.selection.endpointId) {
            Button(this.zh ? '取消固定' : 'Unpin').enabled(!this.state.busy && !this.running)
              .onClick(() => { void this.send(this.state.target(), undefined, 'DELETE'); })
          }
          if (!this.state.jobs.length) { Text(this.zh ? '暂无任务' : 'No jobs').fontColor(this.colors.secondary) }
          ForEach(this.state.jobs, (job: Job) => { this.jobRow(job) },
            (job: Job): string => job.jobId + ':' + job.updatedAt.toString())
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(20)
    }.width('100%').height('100%')
  }

  private caption(): string {
    if (this.state.jobs.some((job: Job) => job.status === 'awaiting_approval')) return this.zh ? '等待授权' : 'Approval needed';
    return this.state.selection.workspaceLabel || this.state.selection.displayName || (this.zh ? '执行环境' : 'Execution');
  }

  build() {
    Button(this.caption()).id('chat-execution-device').height(32).fontSize(13).fontColor(this.colors.foreground).backgroundColor(this.colors.panel)
      .onClick(() => { this.state.open = true; this.state.refresh(); })
      .bindSheet($$this.state.open, this.sheet, xopcSheetOptions('large'))
  }
}
