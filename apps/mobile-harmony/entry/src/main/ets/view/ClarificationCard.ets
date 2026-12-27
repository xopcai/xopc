import { xopcMoreIcon } from '../common/designTokens';
import { xopcClickEffect, xopcRevealTransition } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  localizeApprovalImpact,
  localizeApprovalOperation,
  localizeApprovalQuestion,
  localizeApprovalRationale,
  localizeApprovalTarget,
} from '../model/approvalLocalization';
import { XopcApprovalCommand, XopcApprovalCommandArguments, XopcClarification, XopcClarificationChoice, XopcClarificationCommand } from '../model/clarification';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';
import { XopcClarificationWizard } from './ClarificationWizard';

export interface ClarifyPalette {
  surface: ResourceColor;
  grouped: ResourceColor;
  primaryText: ResourceColor;
  secondaryText: ResourceColor;
  tertiaryText: ResourceColor;
  accent: ResourceColor;
  onAccent: ResourceColor;
  accentSoft: ResourceColor;
  accentText: ResourceColor;
  tonalFill: ResourceColor;
  tonalText: ResourceColor;
  inputFill: ResourceColor;
  badgeAmberFill: ResourceColor;
  badgeAmberTint: ResourceColor;
  danger: ResourceColor;
  dangerSoft: ResourceColor;
}

export function resolveClarifyPalette(colors: XopcThemeColors): ClarifyPalette {
  return {
    surface: colors.panel,
    grouped: colors.grouped,
    primaryText: colors.foreground,
    secondaryText: colors.secondary,
    tertiaryText: colors.tertiary,
    accent: colors.accent,
    onAccent: colors.onAccent,
    accentSoft: colors.accentSoft,
    accentText: colors.accent,
    tonalFill: colors.grouped,
    tonalText: colors.foreground,
    inputFill: colors.input,
    badgeAmberFill: colors.warningFill,
    badgeAmberTint: colors.warningForeground,
    danger: colors.danger,
    dangerSoft: colors.dangerSoft,
  };
}

export function formatClarifyCountdown(seconds: number): string {
  const safe = Math.max(0, seconds);
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return mins.toString() + ':' + (secs < 10 ? '0' : '') + secs.toString();
}

const BOILERPLATE_APPROVAL_RATIONALES: string[] = [
  'Unclassified shell command.',
  'Command working directory is outside the workspace.',
  'Command may access the internet or external services.',
  'Approval required before running this action.',
  'Tool policy requires confirmation.',
];

function mapKnownDirLabel(segment: string, isZh: boolean): string | undefined {
  const lower = segment.toLowerCase();
  if (lower === 'desktop') return isZh ? '桌面' : 'Desktop';
  if (lower === 'downloads') return isZh ? '下载' : 'Downloads';
  if (lower === 'documents') return isZh ? '文档' : 'Documents';
  if (lower === 'pictures') return isZh ? '图片' : 'Pictures';
  if (lower === 'movies') return isZh ? '影片' : 'Movies';
  if (lower === 'videos') return isZh ? '视频' : 'Videos';
  if (lower === 'music') return isZh ? '音乐' : 'Music';
  return undefined;
}

function shortenApprovalPath(raw: string, isZh: boolean): string {
  const norm = raw.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = norm.split('/').filter((segment: string): boolean => segment.length > 0);
  if (parts.length === 0) return raw;
  const leaf = parts[parts.length - 1];
  const mappedLeaf = mapKnownDirLabel(leaf, isZh);
  if (mappedLeaf !== undefined) return mappedLeaf;
  if (parts.length >= 2) {
    const mappedParent = mapKnownDirLabel(parts[parts.length - 2], isZh);
    if (mappedParent !== undefined) {
      return mappedParent + ' / ' + leaf;
    }
    return parts[parts.length - 2] + '/' + leaf;
  }
  return leaf;
}

function formatApprovalLocations(paths: string[] | undefined, isZh: boolean): string {
  if (!paths || paths.length === 0) return '';
  const labels: string[] = [];
  let hasPublic = false;
  for (let i = 0; i < paths.length; i++) {
    const normalized = paths[i].replace(/\\/g, '/').toLowerCase();
    if (normalized.includes('/users/public')) hasPublic = true;
    const label = shortenApprovalPath(paths[i], isZh);
    if (!labels.includes(label)) labels.push(label);
  }
  const sep = isZh ? '、' : ', ';
  const publicNote = hasPublic ? (isZh ? '（含公共目录）' : ' (incl. Public)') : '';
  return labels.slice(0, 4).join(sep) + publicNote;
}

function formatExtraCommandParams(raw: Object | undefined): string {
  if (!raw) return '';
  const source: Record<string, Object> = raw as Record<string, Object>;
  const keys: string[] = Object.keys(source);
  const filtered: Record<string, Object> = {};
  let count = 0;
  for (let i = 0; i < keys.length; i++) {
    const key: string = keys[i];
    if (key === 'cmd' || key === 'command' || key === 'cwd') continue;
    filtered[key] = source[key];
    count += 1;
  }
  return count > 0 ? JSON.stringify(filtered, null, 2) : '';
}

@ComponentV2
export struct XopcClarificationCard {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Require @Param prompt: XopcClarification;
  @Param submitting: boolean = false;
  @Param errorMessage: string = '';
  @Event onRespond: (command: XopcClarificationCommand) => void = (_command: XopcClarificationCommand): void => {};
  @Param draftRecord: string = '';
  @Event onDraft: (record: string) => void = (_record: string): void => {};
  @Local draft: string = '';
  @Local selectedId: string = '';
  @Local editing: boolean = false;
  @Local expanded: boolean = false;
  @Local auditExpanded: boolean = false;
  @Local denyGuidanceOpen: boolean = false;
  @Local denyGuidance: string = '';
  @Local collapsed: boolean = false;
  @Local now: number = Date.now();
  private timer: number = -1;
  private questionId: string = '';

  @Computed get isZh(): boolean {
    return appSettings.effectiveLanguage().startsWith('zh');
  }

  aboutToAppear(): void {
    this.questionId = this.prompt.id;
    this.syncTimer();
  }

  aboutToDisappear(): void {
    this.stopTimer();
  }

  private stopTimer(): void {
    if (this.timer !== -1) { clearInterval(this.timer); this.timer = -1; }
  }

  private syncTimer(): void {
    this.stopTimer();
    if (this.prompt.expiresAt !== undefined) {
      this.timer = setInterval((): void => { this.now = Date.now(); }, 1000);
    }
  }

  @Monitor('prompt')
  onQuestionChange(): void {
    if (this.questionId === this.prompt.id) return;
    this.questionId = this.prompt.id;
    this.draft = '';
    this.selectedId = '';
    this.editing = false;
    this.expanded = false;
    this.auditExpanded = false;
    this.denyGuidanceOpen = false;
    this.denyGuidance = '';
    this.collapsed = false;
    this.syncTimer();
  }

  private remainingSeconds(): number | undefined {
    if (this.prompt.expiresAt === undefined) return undefined;
    return Math.max(0, Math.ceil((this.prompt.expiresAt - this.now) / 1000));
  }

  private expired(): boolean {
    return this.prompt.expiresAt !== undefined && this.prompt.expiresAt <= this.now;
  }

  private disabled(): boolean {
    return this.submitting || this.expired();
  }

  private send(action: string, choiceId: string = '', text: string = '', decision: string = ''): void {
    if (this.disabled()) return;
    const command: XopcClarificationCommand = { action };
    if (decision) {
      command.decision = decision;
      if (decision === 'deny' && text.trim().length > 0 && text.trim().length <= 8000) {
        command.response = { text: text.trim() };
      }
    } else if (action === 'answer') {
      if ((!choiceId && !text.trim()) || text.trim().length > 8000) return;
      command.response = { choiceId: choiceId || undefined, text: text.trim() || undefined };
    }
    this.onRespond(command);
  }

  @Builder
  overflowMenu() {
    Menu() {
      MenuItem({ content: $r('app.string.chat_agent_decide') })
        .onClick((): void => { this.send('agent_decide'); })
      MenuItem({ content: $r('app.string.clarify_cancel') })
        .contentFontColor(this.colors.danger)
        .onClick((): void => { this.send('cancel'); })
    }
  }

  build() {
    if (this.prompt.schemaVersion === 2) {
      XopcClarificationWizard({
        prompt: this.prompt, submitting: this.submitting, errorMessage: this.errorMessage,
        draftRecord: this.draftRecord, onDraft: this.onDraft, onRespond: this.onRespond,
      })
    } else if (this.collapsed && this.prompt.kind !== 'approval') {
      this.collapsedBar(resolveClarifyPalette(this.colors))
    } else if (this.prompt.kind === 'approval') {
      this.approvalCard(resolveClarifyPalette(this.colors))
    } else {
      this.inputCard(resolveClarifyPalette(this.colors))
    }
  }

  @Builder
  collapsedBar(p: ClarifyPalette) {
    Row({ space: 10 }) {
      Column().width(8).height(8).borderRadius(4).backgroundColor(p.accent)
      Text(this.prompt.question).fontSize(14).fontWeight(FontWeight.Medium).fontColor(p.primaryText)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
      Button({ type: ButtonType.Normal }) {
        Row({ space: 4 }) {
          Text($r('app.string.clarify_expand')).fontSize(12).fontWeight(FontWeight.Medium).fontColor(p.tonalText)
          SymbolGlyph($r('sys.symbol.chevron_up')).fontSize(11).fontColor([p.tonalText])
        }.padding({ left: 12, right: 10 })
      }.height(32).borderRadius(16).backgroundColor(p.tonalFill)
        .onClick((): void => { this.collapsed = false; })
    }.width('100%').padding({ left: 14, right: 12, top: 10, bottom: 10 })
      .backgroundColor(p.surface).borderRadius(this.colors.corner(18))
  }

  private approvalCommand(): XopcApprovalCommand | undefined {
    if (this.prompt.approval?.command) return this.prompt.approval.command;
    const args = this.prompt.approval?.argumentsPreview as XopcApprovalCommandArguments | undefined;
    const text = args?.cmd ?? args?.command;
    if (!text || typeof text !== 'string') return undefined;
    return { text, workingDirectory: typeof args?.cwd === 'string' ? args.cwd : undefined };
  }

  private isVaultFillApproval(): boolean {
    return this.prompt.approval?.operation === 'Fill saved login';
  }

  private isBrowserApproval(): boolean {
    const op = this.prompt.approval?.operation;
    return op === 'Fill saved login' || op === 'Open website' || op === 'Submit form' || op === 'Upload files';
  }

  private inferredActionKind(command: XopcApprovalCommand | undefined): string {
    if (!command) return '';
    if (command.actionKind) return command.actionKind;
    if (command.removalTargets !== undefined) return 'delete';
    if (command.mayAccessNetwork) return 'network';
    return 'exec';
  }

  private approvalRemovesFiles(): boolean {
    const command = this.approvalCommand();
    return this.inferredActionKind(command) === 'delete' || command?.removalTargets !== undefined;
  }

  private approvalHeaderSubtitle(): ResourceStr {
    const command = this.approvalCommand();
    if (command && this.approvalCaution()) return $r('app.string.clarify_high_risk_eyebrow');
    if (command && command.outsideWorkspace) return $r('app.string.clarify_outside_eyebrow');
    if (this.isBrowserApproval()) return $r('app.string.clarify_browser_confirm_title');
    return $r('app.string.clarify_approval_title');
  }

  private approvalTitle(): ResourceStr {
    const command = this.approvalCommand();
    if (command) {
      const kind = this.inferredActionKind(command);
      if (kind === 'delete' || command.removalTargets !== undefined) return $r('app.string.clarify_remove_files');
      if (kind === 'read') {
        return command.outsideWorkspace ? $r('app.string.clarify_read_outside_files') : $r('app.string.clarify_read_files');
      }
      if (kind === 'write') {
        return command.outsideWorkspace ? $r('app.string.clarify_write_outside_files') : $r('app.string.clarify_write_files');
      }
      if (kind === 'network') return $r('app.string.clarify_network_command');
      return $r('app.string.clarify_run_command');
    }
    const op = this.prompt.approval?.operation;
    if (op === 'Fill saved login') return $r('app.string.clarify_browser_vault_fill_title');
    if (op === 'Open website') return $r('app.string.clarify_browser_open_site_title');
    if (op === 'Submit form') return $r('app.string.clarify_browser_submit_form_title');
    if (op === 'Upload files') return $r('app.string.clarify_browser_upload_files_title');
    if (op && op.trim().length > 0) return localizeApprovalOperation(op, this.isZh);
    return localizeApprovalQuestion(this.prompt.question, this.isZh);
  }

  private approveActionLabel(): ResourceStr {
    if (this.submitting) return $r('app.string.clarify_submitting');
    if (this.isVaultFillApproval()) return $r('app.string.clarify_browser_vault_approve');
    if (this.isBrowserApproval()) return $r('app.string.clarify_browser_approve_once');
    if (this.approvalRemovesFiles()) return $r('app.string.clarify_confirm_delete');
    return $r('app.string.clarify_approve');
  }

  private denyActionLabel(): ResourceStr {
    if (this.isVaultFillApproval()) return $r('app.string.clarify_browser_vault_deny');
    if (this.isBrowserApproval() || this.approvalCaution()) return $r('app.string.clarify_cancel');
    return $r('app.string.clarify_deny');
  }

  private approvalCaution(): boolean {
    return this.approvalRemovesFiles() || this.prompt.approval?.riskTier === 'tier3';
  }

  private canApproveForSession(): boolean {
    const approval = this.prompt.approval;
    return !this.approvalCaution() && approval?.rememberScope !== undefined && approval.riskTier !== 'tier3'
      && (approval.allowedDecisions === undefined || approval.allowedDecisions.includes('approve_session'));
  }

  private commandLocations(command: XopcApprovalCommand): string {
    if (command.accessedPaths && command.accessedPaths.length > 0) {
      return formatApprovalLocations(command.accessedPaths, this.isZh);
    }
    if (command.outsideWorkspace && command.workingDirectory) {
      return formatApprovalLocations([command.workingDirectory], this.isZh);
    }
    return '';
  }

  private commandIntent(command: XopcApprovalCommand): ResourceStr {
    if (command.summary && command.summary.trim().length > 0) return command.summary.trim();
    const rationale = this.prompt.approval?.rationale?.trim() ?? '';
    if (rationale.length > 0 && !BOILERPLATE_APPROVAL_RATIONALES.includes(rationale)) {
      return localizeApprovalRationale(rationale, this.isZh);
    }
    const kind = this.inferredActionKind(command);
    const locations = this.commandLocations(command);
    if (kind === 'delete' || command.removalTargets !== undefined) {
      return locations
        ? $r('app.string.clarify_intent_delete_locations', locations)
        : $r('app.string.clarify_remove_impact');
    }
    if (kind === 'read') {
      return locations
        ? $r('app.string.clarify_intent_read_locations', locations)
        : $r('app.string.clarify_intent_read_default');
    }
    if (kind === 'write') {
      return locations
        ? $r('app.string.clarify_intent_write_locations', locations)
        : $r('app.string.clarify_intent_write_default');
    }
    if (kind === 'network' || command.mayAccessNetwork) {
      return $r('app.string.clarify_intent_network_default');
    }
    if (command.outsideWorkspace && locations) {
      return $r('app.string.clarify_intent_outside_locations', locations);
    }
    return $r('app.string.clarify_intent_exec_default');
  }

  @Builder
  approvalTagPill(label: ResourceStr, bg: ResourceColor, fg: ResourceColor) {
    Text(label)
      .fontSize(11).fontWeight(FontWeight.Medium).fontColor(fg)
      .padding({ left: 9, right: 9, top: 4, bottom: 4 })
      .borderRadius(999).backgroundColor(bg)
  }

  @Builder
  approvalCommandDetails(command: XopcApprovalCommand, p: ClarifyPalette) {
    Column({ space: 10 }) {
      // Slot 2: Plain-language intent
      Text(this.commandIntent(command)).fontSize(14).fontColor(p.primaryText).width('100%')

      // Slot 3a: Nature tags
      Scroll() {
        Row({ space: 6 }) {
          if (this.approvalRemovesFiles()) {
            this.approvalTagPill($r('app.string.clarify_tag_deletes'), p.dangerSoft, p.danger)
          } else if (this.inferredActionKind(command) === 'read') {
            this.approvalTagPill($r('app.string.clarify_tag_read_only'), p.accentSoft, p.accentText)
          } else if (this.inferredActionKind(command) === 'write') {
            this.approvalTagPill($r('app.string.clarify_tag_writes'), p.badgeAmberFill, p.badgeAmberTint)
          }
          if (command.outsideWorkspace) {
            this.approvalTagPill($r('app.string.clarify_tag_outside_workspace'), p.badgeAmberFill, p.badgeAmberTint)
          }
          if (command.mayAccessNetwork) {
            this.approvalTagPill($r('app.string.clarify_tag_network'), p.badgeAmberFill, p.badgeAmberTint)
          } else if (this.inferredActionKind(command) === 'read') {
            this.approvalTagPill($r('app.string.clarify_tag_offline'), p.grouped, p.secondaryText)
          }
        }
      }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%')

      // Slot 3b: Removal targets or friendly locations
      if (command.removalTargets && command.removalTargets.length > 0) {
        Column({ space: 4 }) {
          Text($r('app.string.clarify_removal_targets_count', command.removalTargets.length))
            .fontSize(12).fontWeight(FontWeight.Medium).fontColor(p.danger).width('100%')
          ForEach(command.removalTargets, (targetPath: string) => {
            Text(targetPath).fontSize(12).fontFamily('monospace').fontColor(p.primaryText).width('100%')
          }, (targetPath: string): string => targetPath)
        }.width('100%').padding(11).borderRadius(12).backgroundColor(p.dangerSoft)
      } else if (this.commandLocations(command).length > 0) {
        Row({ space: 10 }) {
          Text($r('app.string.clarify_accessed_locations')).fontSize(12).fontColor(p.tertiaryText).width(56)
          Text(this.commandLocations(command)).fontSize(13).fontColor(p.primaryText).layoutWeight(1)
        }.width('100%').padding({ left: 12, right: 12, top: 10, bottom: 10 }).borderRadius(12).backgroundColor(p.grouped)
      }

      // Slot 4: Layer 2 Audit Details (collapsed for Tier 2, always expanded for Tier 3)
      Column() {
        if (this.approvalCaution()) {
          Row({ space: 6 }) {
            Text($r('app.string.clarify_audit_high_risk')).fontSize(12).fontWeight(FontWeight.Medium).fontColor(p.secondaryText).layoutWeight(1)
            if (command.shell) {
              Text(command.shell).fontSize(11).fontColor(p.tertiaryText)
            }
          }.width('100%').padding({ left: 12, right: 12, top: 9, bottom: 9 })
        } else {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              Text($r('app.string.clarify_audit_toggle')).fontSize(12).fontWeight(FontWeight.Medium).fontColor(p.secondaryText).layoutWeight(1)
              if (command.shell) {
                Text(command.shell).fontSize(11).fontColor(p.tertiaryText)
              }
              SymbolGlyph(this.auditExpanded ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
                .fontSize(12).fontColor([p.tertiaryText])
            }.width('100%').padding({ left: 12, right: 12, top: 10, bottom: 10 })
          }.width('100%').backgroundColor(Color.Transparent)
            .onClick((): void => { this.auditExpanded = !this.auditExpanded; })
        }

        if (this.approvalCaution() || this.auditExpanded) {
          Column({ space: 8 }) {
            Scroll() {
              Text(command.text).fontSize(12).fontFamily('monospace').fontColor(p.primaryText).width('100%')
            }.width('100%').constraintSize({ maxHeight: 160 }).padding(9).borderRadius(8).backgroundColor(p.surface)
            if (command.truncated) {
              Text($r('app.string.clarify_preview_truncated')).fontSize(12).fontColor(p.badgeAmberTint).width('100%')
            }
            if (command.workingDirectory) {
              this.approvalCommandField($r('app.string.clarify_working_directory'), command.workingDirectory, p)
            }
            if (this.shouldShowCommandAuditRationale(command)) {
              this.approvalCommandField(
                $r('app.string.clarify_audit_rationale'),
                localizeApprovalRationale(this.prompt.approval!.rationale!, this.isZh),
                p
              )
            }
            if (formatExtraCommandParams(this.prompt.approval?.argumentsPreview).length > 0) {
              this.approvalCommandField($r('app.string.clarify_audit_extra_params'), formatExtraCommandParams(this.prompt.approval?.argumentsPreview), p)
            }
          }.width('100%').padding({ left: 10, right: 10, bottom: 10 })
            .transition(xopcRevealTransition(TransitionEdge.TOP, this.layout.reduceMotion))
        }
      }.width('100%').borderRadius(12).backgroundColor(p.grouped).clip(true)
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  private shouldShowCommandAuditRationale(command: XopcApprovalCommand): boolean {
    const raw = this.prompt.approval?.rationale?.trim() ?? '';
    if (raw.length === 0) return false;
    const localized = localizeApprovalRationale(raw, this.isZh);
    const intent = this.commandIntent(command);
    return typeof intent !== 'string' || localized !== intent;
  }

  private nonCommandBodyText(): string {
    const rawRationale = this.prompt.approval?.rationale?.trim() ?? '';
    if (rawRationale.length > 0) {
      return localizeApprovalRationale(rawRationale, this.isZh);
    }
    const rawOp = this.prompt.approval?.operation?.trim() ?? '';
    const rawQuestion = this.prompt.question?.trim() ?? '';
    if (rawOp.length === 0 || rawQuestion.length === 0 || rawQuestion === rawOp) {
      return '';
    }
    const localizedQuestion = localizeApprovalQuestion(rawQuestion, this.isZh);
    const title = this.approvalTitle();
    if (typeof title === 'string' && localizedQuestion === title.trim()) {
      return '';
    }
    return localizedQuestion;
  }

  @Builder
  approvalCommandField(label: ResourceStr, value: string, p: ClarifyPalette) {
    Column({ space: 3 }) {
      Text(label).fontSize(12).fontWeight(FontWeight.Medium).fontColor(p.secondaryText)
      Text(value).fontSize(13).fontColor(p.primaryText).width('100%')
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  approvalCard(p: ClarifyPalette) {
    Column({ space: 12 }) {
      Row({ space: 10 }) {
        Column() {
          SymbolGlyph(this.isVaultFillApproval() ? $r('sys.symbol.lock') : $r('sys.symbol.checkmark_shield_fill'))
            .fontSize(16)
            .fontColor([this.approvalCaution() ? p.danger : p.badgeAmberTint])
        }.width(34).height(34).borderRadius(10).backgroundColor(this.approvalCaution() ? p.dangerSoft : p.badgeAmberFill)
          .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
        Column({ space: 2 }) {
          Text(this.approvalHeaderSubtitle()).fontSize(12).fontColor(p.secondaryText).width('100%')
          Text(this.approvalTitle())
            .fontSize(15).fontWeight(FontWeight.Medium).fontColor(p.primaryText).width('100%')
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (this.remainingSeconds() !== undefined) {
          Text(this.expired() ? $r('app.string.clarify_expired') : formatClarifyCountdown(this.remainingSeconds() ?? 0))
            .fontSize(12).fontWeight(FontWeight.Medium)
            .fontColor(this.expired() ? p.danger : ((this.remainingSeconds() ?? 999) <= 60 ? p.badgeAmberTint : p.secondaryText))
            .padding({ left: 9, right: 9, top: 4, bottom: 4 }).borderRadius(999)
            .backgroundColor(this.expired() ? p.dangerSoft : ((this.remainingSeconds() ?? 999) <= 60 ? p.badgeAmberFill : p.grouped))
        }
      }.width('100%').alignItems(VerticalAlign.Center)

      if (!this.approvalCommand() && this.nonCommandBodyText().length > 0) {
        Text(this.nonCommandBodyText())
          .fontSize(13).fontColor(p.secondaryText).width('100%')
      }

      if (this.approvalCommand()) {
        this.approvalCommandDetails(this.approvalCommand()!, p)
      } else if (this.prompt.approval && (this.prompt.approval.target || this.prompt.approval.impact || this.prompt.approval.argumentsPreview)) {
        Column() {
          if (this.prompt.approval.target) {
            Row({ space: 10 }) {
              Text($r('app.string.clarify_target')).fontSize(12).fontColor(p.tertiaryText).width(44)
              Text(localizeApprovalTarget(this.prompt.approval.target, this.isZh))
                .fontSize(13).fontColor(p.primaryText).layoutWeight(1)
            }.width('100%').padding({ left: 14, right: 14, top: 10, bottom: 10 }).alignItems(VerticalAlign.Top)
          }
          if (this.prompt.approval.impact) {
            Row({ space: 10 }) {
              Text($r('app.string.clarify_impact')).fontSize(12).fontColor(p.tertiaryText).width(44)
              Text(localizeApprovalImpact(this.prompt.approval.impact, this.isZh))
                .fontSize(13).fontColor(p.primaryText).layoutWeight(1)
            }.width('100%').padding({ left: 14, right: 14, top: 10, bottom: 10 }).alignItems(VerticalAlign.Top)
          }
          if (this.prompt.approval.argumentsPreview) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 10 }) {
                Text($r('app.string.clarify_details')).fontSize(12).fontColor(p.tertiaryText).width(44)
                Text($r('app.string.clarify_params_count', Object.keys(this.prompt.approval.argumentsPreview).length))
                  .fontSize(13).fontColor(p.secondaryText).layoutWeight(1)
                SymbolGlyph(this.expanded ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
                  .fontSize(12).fontColor([p.tertiaryText])
              }.width('100%').padding({ left: 14, right: 14, top: 10, bottom: 10 })
            }.width('100%').backgroundColor(Color.Transparent)
              .onClick((): void => { this.expanded = !this.expanded; })
            if (this.expanded) {
              Scroll() {
                Text(JSON.stringify(this.prompt.approval.argumentsPreview, null, 2))
                  .fontSize(11).fontColor(p.secondaryText).width('100%')
              }.constraintSize({ maxHeight: 130 }).padding({ left: 14, right: 14, bottom: 10 }).width('100%')
                .transition(xopcRevealTransition(TransitionEdge.TOP, this.layout.reduceMotion))
            }
          }
        }.width('100%').backgroundColor(p.grouped).borderRadius(14).clip(true)
      }

      if (this.denyGuidanceOpen) {
        Row({ space: 8 }) {
          TextInput({ text: this.denyGuidance, placeholder: $r('app.string.clarify_deny_note_placeholder') })
            .layoutWeight(1).height(38).fontSize(13).fontColor(p.primaryText)
            .backgroundColor(p.inputFill).borderRadius(10).enabled(!this.disabled())
            .onChange((val: string): void => { this.denyGuidance = val; })
          Button({ type: ButtonType.Normal }) {
            Text($r('app.string.clarify_deny')).fontSize(12).fontWeight(FontWeight.Medium).fontColor(p.tonalText)
          }.height(38).padding({ left: 12, right: 12 }).borderRadius(10).backgroundColor(p.tonalFill).enabled(!this.disabled())
            .onClick((): void => { this.send('answer', '', this.denyGuidance, 'deny'); })
        }.width('100%')
      }

      if (this.errorMessage) { Text(this.errorMessage).fontSize(12).fontColor(p.danger).width('100%') }
      Row({ space: 8 }) {
        Text(this.approvalCaution()
          ? $r('app.string.clarify_high_risk_once')
          : (this.canApproveForSession() && this.approvalCommand()
            ? $r('app.string.clarify_session_scope') : $r('app.string.clarify_once')))
          .fontSize(12).fontColor(p.secondaryText).layoutWeight(1)
        if (!this.denyGuidanceOpen) {
          Button({ type: ButtonType.Normal }) {
            Text($r('app.string.clarify_deny_with_note')).fontSize(12).fontWeight(FontWeight.Medium).fontColor(p.accentText)
          }.height(28).padding({ left: 6, right: 6 }).borderRadius(this.colors.corner(8)).backgroundColor(Color.Transparent).enabled(!this.disabled())
            .onClick((): void => { this.denyGuidanceOpen = true; })
        }
      }.width('100%').alignItems(VerticalAlign.Center)
      if (this.canApproveForSession()) {
        Button({ type: ButtonType.Normal }) {
          Text($r('app.string.clarify_approve_session')).fontSize(14).fontWeight(FontWeight.Medium).fontColor(p.tonalText)
        }.width('100%').constraintSize({ minHeight: 44 }).borderRadius(12)
          .backgroundColor(p.tonalFill).enabled(!this.disabled())
          .onClick((): void => { this.send('answer', '', '', 'approve_session'); })
      }

      Row({ space: 10 }) {
        Button({ type: ButtonType.Normal }) {
          Text(this.approveActionLabel())
            .fontSize(14).fontWeight(FontWeight.Medium).fontColor(p.onAccent)
        }.layoutWeight(1).constraintSize({ minHeight: 44 }).borderRadius(12)
          .backgroundColor(this.approvalRemovesFiles() ? p.danger : p.accent).enabled(!this.disabled())
          .opacity(this.disabled() ? 0.45 : 1)
          .onClick((): void => { this.send('answer', '', '', 'approve'); })
        Button({ type: ButtonType.Normal }) {
          Text(this.denyActionLabel()).fontSize(14).fontWeight(FontWeight.Medium).fontColor(p.tonalText)
        }.layoutWeight(1).constraintSize({ minHeight: 44 }).borderRadius(12).backgroundColor(p.tonalFill).enabled(!this.disabled())
          .opacity(this.disabled() ? 0.45 : 1)
          .onClick((): void => { this.send('answer', '', this.denyGuidance, 'deny'); })
      }.width('100%')
    }.padding(16).width('100%').backgroundColor(p.surface).borderRadius(this.colors.corner(20))
  }

  @Builder
  inputCard(p: ClarifyPalette) {
    Column() {
      Row({ space: 4 }) {
        if (this.remainingSeconds() !== undefined) {
          Text(this.expired() ? $r('app.string.clarify_expired') : formatClarifyCountdown(this.remainingSeconds() ?? 0))
            .fontSize(12).fontColor(this.expired() ? p.danger : p.secondaryText)
        }
        Blank().layoutWeight(1)
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph(xopcMoreIcon()).fontSize(18).fontColor([p.secondaryText])
        }.width(36).height(36).borderRadius(10).backgroundColor(Color.Transparent).enabled(!this.disabled())
          .clickEffect(xopcClickEffect())
          .accessibilityText($r('app.string.clarify_more')).bindMenu(this.overflowMenu)
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(14).fontColor([p.secondaryText])
        }.width(32).height(32).borderRadius(8).backgroundColor(Color.Transparent)
          .accessibilityText($r('app.string.clarify_collapse'))
          .onClick((): void => { this.collapsed = true; })
      }.width('100%').padding({ left: 16, right: 10, top: 8, bottom: 2 }).alignItems(VerticalAlign.Center)

      Scroll() {
        Column({ space: 12 }) {
          Text(this.prompt.question).fontSize(15).fontWeight(FontWeight.Medium).fontColor(p.primaryText).width('100%')

          if ((this.prompt.choiceDetails?.length ?? 0) > 0) {
            Column() {
              ForEach(this.prompt.choiceDetails ?? [], (choice: XopcClarificationChoice) => {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 12 }) {
                    Column({ space: 2 }) {
                      Row({ space: 6 }) {
                        Text(choice.label).fontSize(14).fontWeight(FontWeight.Medium)
                          .fontColor(this.selectedId === choice.id ? p.accentText : p.primaryText)
                        if (this.prompt.recommendedChoiceId === choice.id) {
                          Text($r('app.string.clarify_recommended')).fontSize(11).fontWeight(FontWeight.Medium)
                            .fontColor(p.accentText).padding({ left: 7, right: 7, top: 2, bottom: 2 })
                            .borderRadius(999).backgroundColor(p.accentSoft)
                        }
                      }
                      if (choice.description) {
                        Text(choice.description).fontSize(12).fontColor(p.secondaryText).width('100%')
                      }
                    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                    Column() {
                      if (this.selectedId === choice.id) {
                        Text('✓').fontSize(11).fontWeight(FontWeight.Bold).fontColor(p.onAccent)
                      }
                    }.width(20).height(20).borderRadius(10)
                      .backgroundColor(this.selectedId === choice.id ? p.accent : p.inputFill)
                      .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
                  }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 }).alignItems(VerticalAlign.Center)
                }.width('100%').constraintSize({ minHeight: 48 })
                  .backgroundColor(this.selectedId === choice.id ? p.accentSoft : Color.Transparent)
                  .enabled(!this.disabled())
                  .onClick((): void => {
                    if (this.prompt.interactionMode === 'compose' || this.editing || this.draft) {
                      this.editing = true; this.selectedId = choice.id;
                    } else {
                      this.selectedId = choice.id; this.send('answer', choice.id);
                    }
                  })
              }, (choice: XopcClarificationChoice): string => choice.id)
              Button({ type: ButtonType.Normal }) {
                Row({ space: 10 }) {
                  Text(this.selectedId ? $r('app.string.clarify_supplement') : $r('app.string.clarify_custom'))
                    .fontSize(14).fontColor(p.secondaryText).layoutWeight(1)
                  SymbolGlyph(this.editing ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
                    .fontSize(12).fontColor([p.tertiaryText])
                }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 })
              }.width('100%').constraintSize({ minHeight: 46 }).backgroundColor(Color.Transparent)
                .enabled(!this.disabled())
                .onClick((): void => { this.editing = !this.editing; })
            }.width('100%').backgroundColor(p.grouped).borderRadius(14).clip(true)
          }

          if (this.editing || (this.prompt.choiceDetails?.length ?? 0) === 0) {
            Column({ space: 6 }) {
              if (this.selectedId) {
                Row() {
                  Text((this.prompt.choiceDetails ?? []).find((c: XopcClarificationChoice): boolean => c.id === this.selectedId)?.label ?? '')
                    .fontSize(12).fontColor(p.secondaryText).maxLines(1).layoutWeight(1)
                  Button({ type: ButtonType.Normal }) {
                    Text($r('app.string.clarify_clear')).fontSize(12).fontColor(p.tertiaryText)
                  }.height(26).padding({ left: 6, right: 6 }).borderRadius(this.colors.corner(8)).backgroundColor(Color.Transparent).enabled(!this.disabled())
                    .onClick((): void => { this.selectedId = ''; })
                }.width('100%')
              }
              TextArea({ text: this.draft, placeholder: this.selectedId ? $r('app.string.clarify_supplement') : $r('app.string.clarify_placeholder') })
                .constraintSize({ minHeight: 72, maxHeight: 132 }).width('100%').fontSize(14).fontColor(p.primaryText)
                .backgroundColor(p.inputFill).borderRadius(12)
                .enabled(!this.disabled())
                .onChange((text: string): void => { this.draft = text; if (text) this.editing = true; })
              if (this.draft.trim().length >= 6400) {
                Text(this.draft.trim().length.toString() + '/8000').fontSize(11)
                  .fontColor(this.draft.trim().length > 8000 ? p.danger : p.tertiaryText).width('100%')
              }
            }.width('100%')
          }

          if (this.errorMessage) { Text(this.errorMessage).fontSize(12).fontColor(p.danger).width('100%') }
        }.padding({ left: 16, right: 16, bottom: 12 }).width('100%')
      }.constraintSize({ maxHeight: 320 }).width('100%')

      if (this.editing || (this.prompt.choiceDetails?.length ?? 0) === 0 || this.submitting) {
        Row() {
          Blank().layoutWeight(1)
          Button({ type: ButtonType.Normal }) {
            Text(this.submitting ? $r('app.string.clarify_submitting') : $r('app.string.send'))
              .fontSize(14).fontWeight(FontWeight.Medium).fontColor(p.onAccent)
          }.height(38).padding({ left: 20, right: 20 }).borderRadius(19).backgroundColor(p.accent)
            .enabled(!this.disabled() && this.draft.trim().length <= 8000 && (!!this.selectedId || !!this.draft.trim()))
            .opacity((!this.disabled() && this.draft.trim().length <= 8000 && (!!this.selectedId || !!this.draft.trim())) ? 1 : 0.4)
            .onClick((): void => { this.send('answer', this.selectedId, this.draft); })
        }.width('100%').padding({ left: 16, right: 16, top: 10, bottom: 10 })
      }
    }.width('100%').backgroundColor(p.surface).borderRadius(this.colors.corner(20))
  }
}
