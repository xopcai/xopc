import { xopcConfirmDialog, xopcToast } from '../common/dialogActions';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { common } from '@kit.AbilityKit';
import { XopcA2uiSurface, XopcArtifact, XopcChatPreviewSurface, XopcHistoryMedia, XopcChatRow, XopcMcpAppSurface, XopcProductDelivery, XopcProductReference } from '../model/chat';
import { XopcMobileRoute } from '../model/home';
import { artifactMedia, chatDeliveries, chatProductCapability } from '../common/chatRichContent';
import { parseScheduleProposalFromPresentation } from '../common/chatScheduleHelpers';
import { markdownLink } from '../common/markdown';
import { XopcChatSchedule, XopcChatSchedulePrefill } from '../model/chatSchedule';
import { XopcChatResultCapsule, XopcChatTaskStrip } from './ChatResultCapsule';
import { resolveChatTaskStrip, XopcTaskStripPresentation } from '../common/chatTaskStrip';
import { XopcChatScheduleProposalCard } from './ChatScheduleProposalCard';
import { XopcChatImageGrid } from './ChatImageGrid';
import { XopcChatMediaView } from './ChatMediaView';
import { appSettings } from '../service/settings';
import { hiddenResultCount, previewArtifacts, previewDeliveries } from '../common/chatResultPreview';
import { A2uiSurfacePanel } from './A2uiSurfacePanel';
import { ChatPreviewPanel } from './ChatPreviewPanel';
import { ChatMcpAppPanel } from './ChatMcpAppPanel';
import { chatA2uiSurfaces } from '../common/chatA2ui';
import { chatMcpAppSurfaces, chatPreviewSurfaces } from '../common/chatRichUi';

@ComponentV2
export struct XopcChatResultTail {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param row: XopcChatRow = { id: '', role: 'assistant', text: '' };
  @Param conversationId: string = '';
  @Param messageImageGallery: XopcHistoryMedia[] = [];
  @Param activeSchedule: XopcChatSchedule | null = null;
  @Param draftSchedule: XopcChatSchedule | null = null;
  @Param scheduleLoaded: boolean = false;
  @Param scheduleBusy: boolean = false;
  @Param excludeChatPreviews: boolean = false;
  @Param skillLabels: Map<string, string> = new Map<string, string>();
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Event onFillDraft: (text: string) => void = (_text: string): void => {};
  @Event onActivateSchedule: (scheduleId: string) => void = (_scheduleId: string): void => {};
  @Event onEditSchedule: (prefill: XopcChatSchedulePrefill) => void = (_prefill: XopcChatSchedulePrefill): void => {};
  @Event onCancelSchedule: (scheduleId: string) => void = (_scheduleId: string): void => {};
  @Computed get deliveries(): XopcProductDelivery[] { return chatDeliveries(this.row); }
  @Computed get surfaces(): XopcA2uiSurface[] { return chatA2uiSurfaces(this.row); }
  @Computed get previews(): XopcChatPreviewSurface[] { return this.excludeChatPreviews ? [] : chatPreviewSurfaces(this.row); }
  @Computed get mcpApps(): XopcMcpAppSurface[] { return chatMcpAppSurfaces(this.row); }
  @Computed get artifacts(): XopcArtifact[] { return this.row.outcome?.deliverables || []; }
  @Local expanded: boolean = false;
  @Computed get visibleArtifacts(): XopcArtifact[] { return previewArtifacts(this.nonImageArtifacts, this.expanded); }
  @Computed get visibleDeliveries(): XopcProductDelivery[] { return previewDeliveries(this.nonImageArtifacts, this.deliveries, this.expanded); }
  @Computed get hiddenCount(): number { return hiddenResultCount(this.nonImageArtifacts, this.deliveries); }
  private isImage(artifact: XopcArtifact): boolean {
    return artifact.availability === 'available' && !!(artifact.uri || artifact.workspaceRelativePath)
      && (artifact.kind === 'image' || artifact.mimeType?.startsWith('image/') === true);
  }
  @Computed get imageArtifacts(): XopcArtifact[] { return this.artifacts.filter((item: XopcArtifact): boolean => this.isImage(item)); }
  @Computed get nonImageArtifacts(): XopcArtifact[] { return this.artifacts.filter((item: XopcArtifact): boolean => !this.isImage(item)); }
  @Computed get imageGallery(): XopcHistoryMedia[] { return this.messageImageGallery.length ? this.messageImageGallery : this.imageArtifacts.map((item: XopcArtifact): XopcHistoryMedia => artifactMedia(item)); }
  private status(artifact: XopcArtifact): Resource {
    if (artifact.availability === 'materializing') return $r('app.string.chat_artifact_materializing');
    if (artifact.availability === 'expired') return $r('app.string.chat_artifact_expired');
    if (artifact.availability === 'missing') return $r('app.string.chat_artifact_missing');
    if (artifact.availability === 'failed') return $r('app.string.chat_artifact_failed');
    return $r('app.string.chat_artifact_unavailable');
  }
  private productPage(reference?: XopcProductReference): string {
    if (!chatProductCapability(reference, 'open')) return '';
    switch (reference?.kind) {
      case 'task': return 'tasks';
      case 'project': return 'projects';
      case 'note': return 'notes';
      case 'automation': return 'automations';
      case 'session': return 'chat';
      case 'settings': return 'settings';
      case 'file': return 'files';
      default: return '';
    }
  }
  private operationLabel(operation: string): Resource {
    switch (operation) {
      case 'created': return $r('app.string.chat_product_created');
      case 'updated': return $r('app.string.chat_product_updated');
      case 'started': return $r('app.string.chat_product_started');
      case 'completed': return $r('app.string.chat_tool_done');
      case 'failed': return $r('app.string.chat_tool_failed');
      default: return $r('app.string.chat_product_ready');
    }
  }
  private productState(delivery: XopcProductDelivery): Resource {
    if (delivery.primary?.status === 'inbox') return $r('app.string.chat_product_inbox');
    return this.operationLabel(delivery.operation);
  }
  private taskStripPresentation(delivery: XopcProductDelivery): XopcTaskStripPresentation {
    return resolveChatTaskStrip(delivery, appSettings.effectiveLanguage().startsWith('zh'));
  }
  private productSubtitle(delivery: XopcProductDelivery): ResourceStr {
    if (!delivery.searchResult || !delivery.primary) return this.productState(delivery);
    const zh = appSettings.effectiveLanguage().startsWith('zh');
    const kind = delivery.primary.kind;
    const label = kind === 'task' ? (zh ? '查看任务' : 'View task')
      : kind === 'session' ? (zh ? '对话' : 'Conversation')
      : kind === 'project' ? (zh ? '项目' : 'Project') : (zh ? '笔记' : 'Note');
    const parts: string[] = [label];
    if (delivery.primary.projectTitle) parts.push(delivery.primary.projectTitle);
    if (delivery.primary.summary) parts.push(delivery.primary.summary);
    return parts.join(' · ');
  }
  private canContinueTask(delivery: XopcProductDelivery): boolean {
    return !!delivery.searchResult && delivery.primary?.kind === 'task'
      && chatProductCapability(delivery.primary, 'continue_in_chat');
  }
  private canOpenProduct(reference?: XopcProductReference): boolean {
    return !!this.productPage(reference)
      || (!!this.conversationId && chatProductCapability(reference, 'continue_in_chat'));
  }
  private openProduct(delivery: XopcProductDelivery): void {
    const reference = delivery.primary;
    if (!reference) return;
    const page = delivery.searchResult && reference.kind === 'task' ? 'task-detail' : this.productPage(reference);
    if (page) {
      this.onNavigate({ page, itemId: reference.id });
      return;
    }
    if (!this.conversationId || !chatProductCapability(reference, 'continue_in_chat')) return;
    this.onFillDraft(appSettings.effectiveLanguage().startsWith('zh')
      ? '继续处理「' + reference.title + '」（ID: ' + reference.id + '）：'
      : 'Continue working on "' + reference.title + '" (ID: ' + reference.id + '): ');
  }
  private async openLink(href: string): Promise<void> {
    if (!markdownLink(href)) return;
    try {
      const confirmed = await xopcConfirmDialog(this.getUIContext(), {
        title: $r('app.string.chat_open_link'),
        message: href,
        confirmLabel: $r('app.string.open'),
      });
      if (confirmed) await (this.getUIContext().getHostContext() as common.UIAbilityContext).openLink(href, { appLinkingOnly: false });
    } catch (_) {
      xopcToast(this.getUIContext(), $r('app.string.chat_link_failed'));
    }
  }
  build() {
    if (this.surfaces.length || this.previews.length || this.mcpApps.length
      || (!this.row.live && (this.artifacts.length || this.deliveries.length))) {
      Column({ space: 12 }) {
          Repeat<XopcA2uiSurface>(this.surfaces).each((item: RepeatItem<XopcA2uiSurface>) => {
            A2uiSurfacePanel({ surface: item.item, conversationId: this.conversationId, onNavigate: this.onNavigate })
          }).key((surface: XopcA2uiSurface): string => surface.surfaceId)
          Repeat<XopcChatPreviewSurface>(this.previews).each((item: RepeatItem<XopcChatPreviewSurface>) => {
            ChatPreviewPanel({ preview: item.item })
          }).key((preview: XopcChatPreviewSurface): string => preview.id + ':' + preview.sourceHash)
          Repeat<XopcMcpAppSurface>(this.mcpApps).each((item: RepeatItem<XopcMcpAppSurface>) => {
            ChatMcpAppPanel({
              app: item.item,
              conversationId: this.conversationId,
              onNavigate: this.onNavigate,
              onFillDraft: this.onFillDraft,
            })
          }).key((app: XopcMcpAppSurface): string => app.surfaceId)
          if (this.imageArtifacts.length) {
            XopcChatImageGrid({ files: this.imageArtifacts.map((artifact: XopcArtifact): XopcHistoryMedia => artifactMedia(artifact)),
              gallery: this.imageGallery, conversationId: this.conversationId })
          }
          Repeat<XopcArtifact>(this.visibleArtifacts).each((item: RepeatItem<XopcArtifact>) => {
            if (item.item.availability === 'available' && (item.item.uri || item.item.workspaceRelativePath)) {
              XopcChatMediaView({ file: artifactMedia(item.item), conversationId: this.conversationId, compact: true,
                embedded: true, compactAvailable: true, resultCapsule: true, onNavigate: this.onNavigate })
            } else if (item.item.availability === 'available' && markdownLink(item.item.shareUrl || '')) {
              XopcChatResultCapsule({ title: item.item.title, symbol: $r('sys.symbol.doc'),
                subtitle: $r('app.string.chat_artifact_available'), successful: true,
                entryId: 'chat-artifact-' + item.item.artifactId,
                onOpen: (): void => { this.openLink(item.item.shareUrl || ''); } })
            } else {
              XopcChatResultCapsule({ title: item.item.title, subtitle: this.status(item.item),
                symbol: $r('sys.symbol.doc'), canOpen: false, entryId: 'chat-artifact-' + item.item.artifactId })
            }
          }).key((artifact: XopcArtifact): string => artifact.artifactId)
          Repeat<XopcProductDelivery>(this.visibleDeliveries).each((item: RepeatItem<XopcProductDelivery>) => {
            if (parseScheduleProposalFromPresentation(item.item.presentation)) {
              XopcChatScheduleProposalCard({
                proposal: parseScheduleProposalFromPresentation(item.item.presentation)!,
                activeSchedule: this.activeSchedule,
                draftSchedule: this.draftSchedule,
                scheduleLoaded: this.scheduleLoaded,
                busy: this.scheduleBusy,
                skillLabels: this.skillLabels,
                onActivate: this.onActivateSchedule,
                onEdit: this.onEditSchedule,
                onCancel: this.onCancelSchedule,
              })
            } else if (item.item.primary?.kind === 'task') {
              Column({ space: 4 }) {
                XopcChatTaskStrip({
                  title: item.item.primary?.title || '',
                  statusText: this.taskStripPresentation(item.item).statusText,
                  iconKind: this.taskStripPresentation(item.item).iconKind,
                  detailText: this.taskStripPresentation(item.item).detailText,
                  tone: this.taskStripPresentation(item.item).tone,
                  canOpen: this.canOpenProduct(item.item.primary),
                  entryId: 'chat-product-' + item.item.primary?.id,
                  onOpen: (): void => { this.openProduct(item.item); },
                })
                if (this.canContinueTask(item.item)) {
                  Button($r('app.string.chat_search_continue_task')).height(44).fontSize(13)
                    .id('chat-product-continue-' + item.item.primary?.id)
                    .fontColor(this.colors.accent).backgroundColor(Color.Transparent)
                    .onClick((): void => { this.onNavigate({ page: 'task-chat', itemId: item.item.primary?.id || '' }); })
                }
              }.alignItems(HorizontalAlign.Start)
            } else {
              Column({ space: 4 }) {
                XopcChatResultCapsule({ title: item.item.primary?.title || '', subtitle: this.productSubtitle(item.item),
                  successful: item.item.operation === 'completed',
                  canOpen: this.canOpenProduct(item.item.primary), entryId: 'chat-product-' + item.item.primary?.id,
                  onOpen: (): void => { this.openProduct(item.item); } })
              }.alignItems(HorizontalAlign.Start)
            }
          }).key((delivery: XopcProductDelivery): string =>
            delivery.presentation?.kind === 'chat_schedule_proposal'
              ? ('chat_schedule_proposal:' + (delivery.presentation.scheduleId || ''))
              : (delivery.operation + ':' + delivery.primary?.kind + ':' + delivery.primary?.id))
          if (this.hiddenCount > 0) {
            Button(this.expanded ? $r('app.string.chat_fewer_deliverables') : $r('app.string.chat_more_deliverables', this.hiddenCount))
              .id('chat-result-toggle-' + this.row.id).height(44).constraintSize({ maxWidth: '100%' }).fontSize(13)
              .fontWeight(FontWeight.Medium).fontColor(this.colors.accent).backgroundColor(Color.Transparent)
              .onClick((): void => { this.expanded = !this.expanded; })
          }
      }.id('chat-result-tail-' + this.row.id).width('100%').constraintSize({ maxWidth: 672 })
        .alignItems(HorizontalAlign.Start)
        .margin({ top: 8, bottom: 4 }).accessibilityText($r('app.string.chat_deliverables'))
    }
  }
}
