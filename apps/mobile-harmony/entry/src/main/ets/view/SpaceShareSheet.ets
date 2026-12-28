import { common } from '@kit.AbilityKit';
import {
  XOPC_BUTTON_HEIGHT_MD,
  XOPC_BUTTON_HEIGHT_SM,
  XOPC_RADIUS_MD,
  XOPC_RADIUS_SM,
  XOPC_SHEET_PADDING_X,
} from '../common/designTokens';
import { xopcConfirmDialog, xopcToast } from '../common/dialogActions';
import { xopcClickEffect } from '../common/motionTokens';
import { XopcSpaceSummary } from '../common/spacesModels';
import {
  isValidSpaceCollaboratorEmail,
  XopcSpaceShareAccessPolicy,
  XopcSpaceShareBinding,
  XopcSpaceShareCollaborator,
  XopcSpaceShareCollaboratorRole,
  XopcSpaceShareCollectionInfo,
  XopcSpaceShareMode,
  XopcSpaceSharePublishRequest,
  XopcSpaceShareStatus,
} from '../common/spaceShareModels';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { spacesRepository } from '../repository/spacesRepository';
import { shareChatLink } from '../service/chatMediaShare';
import { copyChatMessage } from '../service/chatMessageActions';
import { XopcListSkeleton, XopcSheetHeader } from './MobileComponents';

interface ModeOption {
  id: XopcSpaceShareMode;
  label: string;
}

interface PolicyOption {
  id: XopcSpaceShareAccessPolicy;
  label: string;
}

interface RoleOption {
  id: XopcSpaceShareCollaboratorRole;
  label: string;
}

const MODE_OPTIONS: ModeOption[] = [
  { id: 'snapshot', label: '只读快照' },
  { id: 'collaborative', label: '多人协作' },
];

const COLLAB_POLICY_OPTIONS: PolicyOption[] = [
  { id: 'link_edit', label: '凭链接可读写' },
  { id: 'invite_only', label: '仅受邀邮箱' },
];

const ROLE_OPTIONS: RoleOption[] = [
  { id: 'editor', label: '可编辑' },
  { id: 'viewer', label: '只读' },
];

@ComponentV2
export struct XopcSpaceShareSheet {
  @Param space: XopcSpaceSummary = {
    id: '',
    extensionId: '',
    name: '',
    description: '',
    status: 'draft',
    updatedAt: '',
  };
  @Event onClose: () => void = (): void => {};

  @Local colors: XopcThemeColors = appThemeColors;
  @Local loading: boolean = true;
  @Local status: XopcSpaceShareStatus | null = null;
  @Local spaceMode: XopcSpaceShareMode = 'snapshot';
  @Local accessPolicy: XopcSpaceShareAccessPolicy = 'public_ro';
  @Local allowGuestSandboxPlay: boolean = true;
  @Local allowRemix: boolean = true;
  @Local includeRealRecords: boolean = true;
  @Local selectedCollections: string[] = [];
  @Local customSlug: string = '';

  @Local inviteEmail: string = '';
  @Local inviteRole: XopcSpaceShareCollaboratorRole = 'editor';
  @Local lastInviteUrl: string = '';

  @Local busyAction: string = '';
  @Local feedbackBanner: string = '';
  @Local errorBanner: string = '';

  aboutToAppear(): void {
    void this.loadStatus();
  }

  private currentBinding(): XopcSpaceShareBinding | undefined {
    return this.status?.binding;
  }

  private hostedConnected(): boolean {
    return this.status?.hostedShareConnected !== false;
  }

  private effectivePolicy(): XopcSpaceShareAccessPolicy {
    if (this.spaceMode === 'snapshot') return 'public_ro';
    return this.accessPolicy === 'public_ro' ? 'link_edit' : this.accessPolicy;
  }

  private async loadStatus(): Promise<void> {
    if (!this.space.id) {
      this.loading = false;
      return;
    }
    this.loading = true;
    try {
      const next = await spacesRepository.fetchSpaceShareStatus(this.space.id);
      this.status = next;
      const meta = next.binding?.spaceMeta;
      if (meta) {
        this.spaceMode = meta.spaceMode;
        this.accessPolicy = meta.accessPolicy;
        this.allowGuestSandboxPlay = meta.allowGuestSandboxPlay;
        this.allowRemix = meta.allowRemix;
        this.selectedCollections = meta.allowedCollections.slice();
      } else {
        this.selectedCollections = next.collections.map((c: XopcSpaceShareCollectionInfo): string => c.name);
      }
    } catch (err) {
      this.errorBanner = err instanceof Error ? err.message : '读取分享状态失败';
    }
    this.loading = false;
  }

  private toggleCollection(name: string): void {
    if (this.selectedCollections.includes(name)) {
      this.selectedCollections = this.selectedCollections.filter((item: string): boolean => item !== name);
    } else {
      this.selectedCollections = [...this.selectedCollections, name];
    }
  }

  private async copyLink(url: string, notice: string): Promise<void> {
    try {
      await copyChatMessage(url);
      xopcToast(this.getUIContext(), notice);
      this.errorBanner = '';
      this.feedbackBanner = notice;
    } catch (_err) {
      this.errorBanner = '复制失败，请手动选中链接';
    }
  }

  private async openInBrowser(url: string): Promise<void> {
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      await context.openLink(url, { appLinkingOnly: false });
    } catch (_err) {
      await this.copyLink(url, '已复制链接，请在浏览器中打开');
    }
  }

  private async systemShareLink(url: string): Promise<void> {
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      await shareChatLink(context, {
        id: this.space.id,
        kind: 'living_space',
        title: this.space.name || 'XOPC Space',
        shareUrl: url,
        reachability: 'public',
        expiresAt: '',
      });
    } catch (_err) {
      await this.copyLink(url, '系统分享不可用，已复制链接');
    }
  }

  private async publishOrUpdate(): Promise<void> {
    if (!this.space.id || this.busyAction.length > 0) return;
    this.busyAction = 'publish';
    this.errorBanner = '';
    this.feedbackBanner = '';
    const trimmedSlug = this.customSlug.trim();
    const payload: XopcSpaceSharePublishRequest = {
      spaceMode: this.spaceMode,
      accessPolicy: this.effectivePolicy(),
      allowGuestSandboxPlay: this.allowGuestSandboxPlay,
      allowRemix: this.allowRemix,
      includeRealRecords: this.includeRealRecords,
      publicCollections: this.selectedCollections.slice().sort(),
      appSlug: !this.currentBinding() && trimmedSlug.length > 0 ? trimmedSlug : undefined,
    };
    try {
      const binding = await spacesRepository.publishSpaceShare(this.space.id, payload);
      await this.loadStatus();
      this.feedbackBanner = '已发布到 ' + binding.shareUrl + '（v' + binding.snapshotRevision.toString() + '）';
    } catch (err) {
      this.errorBanner = err instanceof Error ? err.message : '发布失败';
    }
    this.busyAction = '';
  }

  private async savePolicy(): Promise<void> {
    if (!this.space.id || this.busyAction.length > 0) return;
    this.busyAction = 'policy';
    this.errorBanner = '';
    this.feedbackBanner = '';
    try {
      await spacesRepository.updateSpaceSharePolicy(this.space.id, {
        spaceMode: this.spaceMode,
        accessPolicy: this.effectivePolicy(),
        allowedCollections: this.selectedCollections.slice().sort(),
      });
      await this.loadStatus();
      this.feedbackBanner = '分享模式与权限设置已实时生效';
    } catch (err) {
      this.errorBanner = err instanceof Error ? err.message : '更新权限失败';
    }
    this.busyAction = '';
  }

  private async confirmAndRevoke(): Promise<void> {
    if (!this.space.id || this.busyAction.length > 0) return;
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: '撤销云端分享？',
      message: '撤销后 *.xopc.space 公网链接将立即失效，不影响本地 Space 数据。',
      confirmLabel: '撤销下线',
      cancelLabel: '取消',
      destructive: true,
    });
    if (!confirmed) return;
    this.busyAction = 'revoke';
    this.errorBanner = '';
    this.feedbackBanner = '';
    try {
      await spacesRepository.revokeSpaceShare(this.space.id);
      this.lastInviteUrl = '';
      await this.loadStatus();
      this.feedbackBanner = '已撤销分享链接，公网访问已立即下线';
    } catch (err) {
      this.errorBanner = err instanceof Error ? err.message : '撤销失败';
    }
    this.busyAction = '';
  }

  private async syncCollab(pushOwnerRecords: boolean): Promise<void> {
    if (!this.space.id || this.busyAction.length > 0) return;
    this.busyAction = pushOwnerRecords ? 'push' : 'sync';
    this.errorBanner = '';
    this.feedbackBanner = '';
    try {
      const res = await spacesRepository.syncSpaceShareCollabRecords(this.space.id, 'inbox', pushOwnerRecords);
      this.feedbackBanner = '同步完成：拉取 ' + res.pulled.toString() + ' 条，新增 '
        + res.imported.toString() + ' 条待审核（收件箱 ' + res.pendingInboxCount.toString() + ' 条）';
    } catch (err) {
      this.errorBanner = err instanceof Error ? err.message : '同步失败';
    }
    this.busyAction = '';
  }

  private async inviteCollaborator(): Promise<void> {
    const email = this.inviteEmail.trim().toLowerCase();
    if (!this.space.id || this.busyAction.length > 0) return;
    if (!isValidSpaceCollaboratorEmail(email)) {
      this.errorBanner = '请输入有效的邮箱地址';
      return;
    }
    this.busyAction = 'invite';
    this.errorBanner = '';
    this.feedbackBanner = '';
    try {
      const res = await spacesRepository.inviteSpaceShareCollaborator(this.space.id, email, this.inviteRole);
      this.inviteEmail = '';
      this.lastInviteUrl = res.inviteUrl ?? '';
      await this.loadStatus();
      this.feedbackBanner = '已邀请 ' + email + '，可复制专属邀请链接发送';
    } catch (err) {
      this.errorBanner = err instanceof Error ? err.message : '邀请失败';
    }
    this.busyAction = '';
  }

  private async removeCollaborator(email: string): Promise<void> {
    if (!this.space.id || this.busyAction.length > 0) return;
    this.busyAction = 'rm:' + email;
    this.errorBanner = '';
    try {
      await spacesRepository.revokeSpaceShareCollaborator(this.space.id, email);
      await this.loadStatus();
    } catch (err) {
      this.errorBanner = err instanceof Error ? err.message : '移除失败';
    }
    this.busyAction = '';
  }

  @Builder
  private roleMenu() {
    Menu() {
      ForEach(ROLE_OPTIONS, (opt: RoleOption): void => {
        MenuItem({ content: opt.label })
          .onClick((): void => { this.inviteRole = opt.id; })
      }, (opt: RoleOption): string => opt.id)
    }
    .borderRadius(this.colors.corner(14))
  }

  @Builder
  private toggleRow(label: string, checked: boolean, onChange: (next: boolean) => void) {
    Row({ space: 10 }) {
      Text(label)
        .fontSize(14)
        .fontColor(this.colors.foreground)
        .layoutWeight(1)
      Toggle({ type: ToggleType.Switch, isOn: checked })
        .selectedColor(this.colors.accent)
        .onChange((val: boolean): void => { onChange(val); })
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 8, bottom: 8 })
    .alignItems(VerticalAlign.Center)
  }

  build() {
    Column() {
      XopcSheetHeader({
        heading: '云端分享 (*.xopc.space)',
        subtitle: this.space.name,
        closeId: 'space-share-sheet-close',
        onClose: (): void => { this.onClose(); },
      })

      Scroll() {
        Column({ space: 16 }) {
          if (this.errorBanner.length > 0) {
            Text(this.errorBanner)
              .fontSize(13)
              .fontColor(this.colors.danger)
              .width('100%')
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .backgroundColor(this.colors.dangerSoft)
              .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
          } else if (this.feedbackBanner.length > 0) {
            Text(this.feedbackBanner)
              .fontSize(13)
              .fontColor(this.colors.success)
              .width('100%')
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .backgroundColor(this.colors.successSoft)
              .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
          }

          if (this.loading) {
            XopcListSkeleton()
          } else {
            if (!this.hostedConnected()) {
              Column({ space: 6 }) {
                Text('尚未连接 XOPC 托管分享账号')
                  .fontSize(14)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.warningForeground)
                  .width('100%')
                Text('请先切换至 XOPC Cloud 模式，或在桌面/Web 端「设置 → 分享」连接 XOPC 账号后再发布到 *.xopc.space。')
                  .fontSize(12)
                  .fontColor(this.colors.secondary)
                  .width('100%')
              }
              .width('100%')
              .padding(14)
              .backgroundColor(this.colors.warningFill)
              .borderRadius(this.colors.corner(XOPC_RADIUS_MD))
            }

            if (this.currentBinding()) {
              Column({ space: 10 }) {
                Text(this.currentBinding()!.shareUrl)
                  .fontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.accent)
                  .maxLines(2)
                  .width('100%')

                Row({ space: 12 }) {
                  Text('v' + this.currentBinding()!.snapshotRevision.toString())
                    .fontSize(12)
                    .fontColor(this.colors.secondary)
                  Text(this.currentBinding()!.spaceMeta?.spaceMode === 'collaborative' ? '多人实时协作' : '只读快照')
                    .fontSize(12)
                    .fontColor(this.colors.secondary)
                  Text('访问 ' + this.currentBinding()!.viewCount.toString())
                    .fontSize(12)
                    .fontColor(this.colors.secondary)
                }
                .width('100%')

                Row({ space: 8 }) {
                  Button('复制链接', { type: ButtonType.Capsule })
                    .layoutWeight(1)
                    .height(XOPC_BUTTON_HEIGHT_SM)
                    .fontSize(12)
                    .fontColor(this.colors.foreground)
                    .backgroundColor(this.colors.input)
                    .clickEffect(xopcClickEffect())
                    .onClick((): void => {
                      const b = this.currentBinding();
                      if (b) void this.copyLink(b.shareUrl, '已复制分享链接');
                    })

                  Button('打开', { type: ButtonType.Capsule })
                    .layoutWeight(1)
                    .height(XOPC_BUTTON_HEIGHT_SM)
                    .fontSize(12)
                    .fontColor(this.colors.accent)
                    .backgroundColor(this.colors.accentSoft)
                    .clickEffect(xopcClickEffect())
                    .onClick((): void => {
                      const b = this.currentBinding();
                      if (b) void this.openInBrowser(b.shareUrl);
                    })

                  Button('系统分享', { type: ButtonType.Capsule })
                    .layoutWeight(1)
                    .height(XOPC_BUTTON_HEIGHT_SM)
                    .fontSize(12)
                    .fontColor(this.colors.foreground)
                    .backgroundColor(this.colors.input)
                    .clickEffect(xopcClickEffect())
                    .onClick((): void => {
                      const b = this.currentBinding();
                      if (b) void this.systemShareLink(b.shareUrl);
                    })
                }
                .width('100%')
              }
              .width('100%')
              .padding(14)
              .backgroundColor(this.colors.grouped)
              .borderRadius(this.colors.corner(XOPC_RADIUS_MD))
            }

            // Share mode
            Column({ space: 8 }) {
              Text('分享模式')
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
                .width('100%')
              Row({ space: 8 }) {
                ForEach(MODE_OPTIONS, (opt: ModeOption): void => {
                  Button(opt.label, { type: ButtonType.Capsule })
                    .layoutWeight(1)
                    .height(XOPC_BUTTON_HEIGHT_SM)
                    .fontSize(12)
                    .fontWeight(this.spaceMode === opt.id ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.spaceMode === opt.id ? this.colors.accent : this.colors.foreground)
                    .backgroundColor(this.spaceMode === opt.id ? this.colors.accentSoft : this.colors.input)
                    .enabled(this.busyAction.length === 0)
                    .clickEffect(xopcClickEffect())
                    .onClick((): void => {
                      this.spaceMode = opt.id;
                      this.accessPolicy = opt.id === 'collaborative' ? 'link_edit' : 'public_ro';
                    })
                }, (opt: ModeOption): string => opt.id)
              }
              .width('100%')
            }
            .width('100%')

            if (this.spaceMode === 'collaborative') {
              Column({ space: 8 }) {
                Text('协作访问权限')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .width('100%')
                Row({ space: 8 }) {
                  ForEach(COLLAB_POLICY_OPTIONS, (opt: PolicyOption): void => {
                    Button(opt.label, { type: ButtonType.Capsule })
                      .layoutWeight(1)
                      .height(XOPC_BUTTON_HEIGHT_SM)
                      .fontSize(12)
                      .fontWeight(this.effectivePolicy() === opt.id ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor(this.effectivePolicy() === opt.id ? this.colors.accent : this.colors.foreground)
                      .backgroundColor(this.effectivePolicy() === opt.id ? this.colors.accentSoft : this.colors.input)
                      .enabled(this.busyAction.length === 0)
                      .clickEffect(xopcClickEffect())
                      .onClick((): void => { this.accessPolicy = opt.id; })
                  }, (opt: PolicyOption): string => opt.id)
                }
                .width('100%')
              }
              .width('100%')
            }
            if (!this.currentBinding()) {
              Column({ space: 6 }) {
                Text('子域前缀（可选）')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .width('100%')
                TextInput({ placeholder: '例如 tokyo-trip', text: this.customSlug })
                  .width('100%')
                  .height(XOPC_BUTTON_HEIGHT_MD)
                  .maxLength(32)
                  .fontSize(14)
                  .fontColor(this.colors.foreground)
                  .backgroundColor(this.colors.input)
                  .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
                  .onChange((val: string): void => { this.customSlug = val; })
              }
              .width('100%')
            }

            // Toggles
            Column() {
              if (this.spaceMode === 'snapshot') {
                this.toggleRow('允许访客本地试玩（刷新重置）', this.allowGuestSandboxPlay, (v: boolean): void => {
                  this.allowGuestSandboxPlay = v;
                })
              }
              this.toggleRow('允许一键 Remix 脱敏蓝图', this.allowRemix, (v: boolean): void => {
                this.allowRemix = v;
              })
              this.toggleRow('附带已选集合初始数据', this.includeRealRecords, (v: boolean): void => {
                this.includeRealRecords = v;
              })
            }
            .width('100%')
            .backgroundColor(this.colors.grouped)
            .borderRadius(this.colors.corner(XOPC_RADIUS_MD))
            .clip(true)

            if ((this.status?.collections.length ?? 0) > 0) {
              Column({ space: 8 }) {
                Text('开放共享的数据集合（白名单）')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .width('100%')
                Scroll() {
                  Row({ space: 8 }) {
                    ForEach(this.status?.collections ?? [], (col: XopcSpaceShareCollectionInfo): void => {
                      Button(col.title && col.title.length > 0 ? col.title : col.name, { type: ButtonType.Capsule })
                        .height(32)
                        .padding({ left: 12, right: 12 })
                        .fontSize(12)
                        .fontColor(this.selectedCollections.includes(col.name) ? this.colors.accent : this.colors.secondary)
                        .backgroundColor(this.selectedCollections.includes(col.name) ? this.colors.accentSoft : this.colors.input)
                        .clickEffect(xopcClickEffect())
                        .onClick((): void => { this.toggleCollection(col.name); })
                    }, (col: XopcSpaceShareCollectionInfo): string => col.name + ':' + (this.selectedCollections.includes(col.name) ? '1' : '0'))
                  }
                }
                .scrollable(ScrollDirection.Horizontal)
                .scrollBar(BarState.Off)
                .width('100%')
              }
              .width('100%')
            }

            // Primary & secondary actions
            Column({ space: 10 }) {
              Button(
                this.busyAction === 'publish'
                  ? '发布中…'
                  : (this.currentBinding() ? '推送更新版本' : '发布到 *.xopc.space'),
                { type: ButtonType.Normal },
              )
                .width('100%')
                .height(XOPC_BUTTON_HEIGHT_MD)
                .fontSize(14)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.onAccent)
                .backgroundColor(this.colors.accent)
                .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
                .enabled(this.busyAction.length === 0 && this.hostedConnected())
                .clickEffect(xopcClickEffect())
                .onClick((): void => { void this.publishOrUpdate(); })

              if (this.currentBinding()) {
                Row({ space: 10 }) {
                  Button(this.busyAction === 'policy' ? '保存中…' : '保存权限设置', { type: ButtonType.Normal })
                    .layoutWeight(1)
                    .height(XOPC_BUTTON_HEIGHT_SM)
                    .fontSize(13)
                    .fontColor(this.colors.foreground)
                    .backgroundColor(this.colors.input)
                    .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
                    .enabled(this.busyAction.length === 0)
                    .clickEffect(xopcClickEffect())
                    .onClick((): void => { void this.savePolicy(); })

                  Button(this.busyAction === 'revoke' ? '撤销中…' : '撤销下线', { type: ButtonType.Normal })
                    .layoutWeight(1)
                    .height(XOPC_BUTTON_HEIGHT_SM)
                    .fontSize(13)
                    .fontColor(this.colors.danger)
                    .backgroundColor(this.colors.dangerSoft)
                    .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
                    .enabled(this.busyAction.length === 0)
                    .clickEffect(xopcClickEffect())
                    .onClick((): void => { void this.confirmAndRevoke(); })
                }
                .width('100%')
              }
            }
            .width('100%')

            // Collaborative controls
            if (this.currentBinding()?.spaceMeta?.spaceMode === 'collaborative') {
              Column({ space: 8 }) {
                Text('多人协作数据同步')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .width('100%')
                Row({ space: 10 }) {
                  Button(this.busyAction === 'sync' ? '同步中…' : '拉取至审核收件箱', { type: ButtonType.Capsule })
                    .layoutWeight(1)
                    .height(XOPC_BUTTON_HEIGHT_SM)
                    .fontSize(12)
                    .fontColor(this.colors.accent)
                    .backgroundColor(this.colors.accentSoft)
                    .enabled(this.busyAction.length === 0)
                    .clickEffect(xopcClickEffect())
                    .onClick((): void => { void this.syncCollab(false); })

                  Button(this.busyAction === 'push' ? '同步中…' : '双向同步', { type: ButtonType.Capsule })
                    .layoutWeight(1)
                    .height(XOPC_BUTTON_HEIGHT_SM)
                    .fontSize(12)
                    .fontColor(this.colors.foreground)
                    .backgroundColor(this.colors.input)
                    .enabled(this.busyAction.length === 0)
                    .clickEffect(xopcClickEffect())
                    .onClick((): void => { void this.syncCollab(true); })
                }
                .width('100%')
              }
              .width('100%')

              Column({ space: 10 }) {
                Text('受邀协作者管理')
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .width('100%')

                Row({ space: 8 }) {
                  TextInput({ placeholder: 'teammate@example.com', text: this.inviteEmail })
                    .layoutWeight(1)
                    .height(XOPC_BUTTON_HEIGHT_MD)
                    .fontSize(14)
                    .fontColor(this.colors.foreground)
                    .backgroundColor(this.colors.input)
                    .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
                    .onChange((val: string): void => { this.inviteEmail = val; })

                  Button(this.inviteRole === 'viewer' ? '只读' : '可编辑', { type: ButtonType.Normal })
                    .height(XOPC_BUTTON_HEIGHT_MD)
                    .padding({ left: 10, right: 10 })
                    .fontSize(12)
                    .fontColor(this.colors.foreground)
                    .backgroundColor(this.colors.input)
                    .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
                    .bindMenu(this.roleMenu())

                  Button('邀请', { type: ButtonType.Normal })
                    .height(XOPC_BUTTON_HEIGHT_MD)
                    .padding({ left: 12, right: 12 })
                    .fontSize(13)
                    .fontColor(this.colors.onAccent)
                    .backgroundColor(this.colors.accent)
                    .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
                    .enabled(this.busyAction.length === 0 && this.inviteEmail.trim().length > 0)
                    .clickEffect(xopcClickEffect())
                    .onClick((): void => { void this.inviteCollaborator(); })
                }
                .width('100%')

                if (this.lastInviteUrl.length > 0) {
                  Row({ space: 8 }) {
                    Text(this.lastInviteUrl)
                      .fontSize(11)
                      .fontColor(this.colors.foreground)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .layoutWeight(1)
                    Text('复制邀请链')
                      .fontSize(12)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.accent)
                      .onClick((): void => { void this.copyLink(this.lastInviteUrl, '已复制专属邀请链接'); })
                  }
                  .width('100%')
                  .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                  .backgroundColor(this.colors.accentSoft)
                  .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
                }

                if ((this.status?.collaborators.length ?? 0) === 0) {
                  Text('暂无受邀成员。若设为「仅受邀邮箱」，添加成员后即可通过邀请链接加入。')
                    .fontSize(12)
                    .fontColor(this.colors.tertiary)
                    .width('100%')
                } else {
                  Column() {
                    ForEach(this.status?.collaborators ?? [], (collab: XopcSpaceShareCollaborator): void => {
                      Row({ space: 8 }) {
                        Text(collab.email)
                          .fontSize(13)
                          .fontColor(this.colors.foreground)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                          .layoutWeight(1)
                        Text(collab.role === 'viewer' ? '只读' : '可编辑')
                          .fontSize(11)
                          .fontColor(this.colors.secondary)
                        Text('移除')
                          .fontSize(12)
                          .fontColor(this.colors.danger)
                          .onClick((): void => { void this.removeCollaborator(collab.email); })
                      }
                      .width('100%')
                      .padding({ left: 14, right: 14, top: 10, bottom: 10 })
                    }, (collab: XopcSpaceShareCollaborator): string => collab.email)
                  }
                  .width('100%')
                  .backgroundColor(this.colors.grouped)
                  .borderRadius(this.colors.corner(XOPC_RADIUS_MD))
                  .clip(true)
                }
              }
              .width('100%')
            }
          }
        }
        .width('100%')
        .padding({ left: XOPC_SHEET_PADDING_X, right: XOPC_SHEET_PADDING_X, top: 8, bottom: 28 })
      }
      .layoutWeight(1)
      .width('100%')
      .scrollBar(BarState.Off)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.colors.panel)
  }
}
