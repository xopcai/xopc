import { LengthMetrics } from '@kit.ArkUI';
import {
  BrowserLiveStatus,
  defaultViewportForPreset,
} from '../common/browserLiveCoordinate';
import { xopcSheetOptions } from '../common/dialogActions';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  XopcBrowserInputFieldDefinition,
  XopcBrowserInputFormStartData,
  XopcBrowserInputFormView,
  XopcBrowserInputGenericCredentialOption,
  XopcBrowserInputPickedSummaryItem,
  XopcBrowserInputSavedAccountOption,
  XopcBrowserInputSelectionChoice,
  XopcBrowserInputSelectionOption,
  XopcBrowserInputSelectionPage,
  XopcBrowserInputSubmitBindPayload,
  XopcBrowserInputSubmitDirectPayload,
  XopcBrowserInputSubmitSavedPayload,
  XopcBrowserInputSubmitSelectionsPayload,
  XopcBrowserInteractionApiError,
  XopcBrowserTakeoverView,
  browserInputValuesFromMap,
  formatBrowserInteractionError,
  generateUuidV4,
  isTerminalBrowserInputStatus,
  localizedBrowserInputValidationError,
  parseBrowserInteractionApiError,
  validateBrowserInputFieldValue,
} from '../model/browserInteraction';
import {
  browserLiveController,
  XopcBrowserLiveController,
} from '../service/browserLiveAccess';
import { XopcChatViewModel } from '../viewmodel/chatViewModel';

type BrowserInputSheetKind = '' | 'direct_form' | 'stage_page' | 'bind_credential';

function inputTypeForField(field: XopcBrowserInputFieldDefinition): InputType {
  if (field.control === 'secret') return InputType.Password;
  switch (field.keyboard) {
    case 'number':
      return InputType.Number;
    case 'phone':
      return InputType.PhoneNumber;
    case 'email':
      return InputType.Email;
    default:
      if (field.purpose === 'email') return InputType.Email;
      if (field.purpose === 'phone') return InputType.PhoneNumber;
      if (field.purpose === 'otp') return InputType.Number;
      return InputType.Normal;
  }
}

function fallbackStatusFromTakeover(takeover: XopcBrowserTakeoverView): BrowserLiveStatus {
  const mode = takeover.driver === 'extension' ? 'extension' : 'managed';
  return {
    available: true,
    mode,
    interactive: mode === 'managed',
    webrtcAvailable: true,
    status: 'needs_user',
    runId: takeover.runId,
    browserSessionId: takeover.browserSessionId || 'default',
    assistanceId: takeover.assistanceId,
    assistanceStatus: 'open',
    url: takeover.url ?? '',
    title: takeover.title,
    viewport: defaultViewportForPreset('mobile'),
    ownControl: false,
    controlEpoch: 0,
    privacyPaused: false,
  };
}

@ComponentV2
export struct XopcBrowserInputCard {
  @Local colors: XopcThemeColors = appThemeColors;
  @Require @Param form: XopcBrowserInputFormView;
  @Require @Param chat: XopcChatViewModel;
  @Param zh: boolean = true;
  @Param readonly: boolean = false;
  @Event onBeforeOpenSheet: () => void = (): void => {};

  @Local peekData?: XopcBrowserInputFormStartData = undefined;
  @Local peeking: boolean = false;
  @Local starting: boolean = false;
  @Local submittingId: string = '';
  @Local errorText: string = '';

  // Multi-page personal_info selection state.
  @Local pageIndex: number = 0;
  @Local selectedByPage: Map<string, string> = new Map<string, string>();
  @Local stagedByPage: Map<string, XopcBrowserInputSelectionOption> = new Map<string, XopcBrowserInputSelectionOption>();

  // Secure sheet state.
  @Local sheetOpen: boolean = false;
  @Local sheetKind: BrowserInputSheetKind = '';
  @Local sheetStartData?: XopcBrowserInputFormStartData = undefined;
  @Local sheetStagePageId: string = '';
  @Local sheetStagePageTitle: string = '';
  @Local sheetBindCredential?: XopcBrowserInputGenericCredentialOption = undefined;
  @Local sheetValues: Map<string, string> = new Map<string, string>();
  @Local sheetRevealed: Map<string, boolean> = new Map<string, boolean>();
  @Local sheetFieldErrors: Map<string, string> = new Map<string, string>();
  @Local sheetSaveToVault: boolean = false;
  @Local sheetSubmitting: boolean = false;
  @Local sheetError: string = '';

  private sheetIdempotencyKey: string = '';
  private lastPeekedFormId: string = '';
  private disposed: boolean = false;
  private readonly privacyOwnerKey: string = 'input-card:' + generateUuidV4();

  aboutToAppear(): void {
    this.disposed = false;
    if (this.shouldAutoPeek()) {
      void this.loadPeek();
    }
  }

  aboutToDisappear(): void {
    this.disposed = true;
    this.wipeSheetSecrets();
    this.sheetOpen = false;
    browserLiveController.setSecureSheetPrivacyMode(false, this.privacyOwnerKey);
  }

  @Monitor('form')
  onFormChanged(): void {
    if (this.sheetOpen && this.form.status !== 'init') {
      this.closeSheet();
    }
    if (this.lastPeekedFormId !== this.form.formId) {
      this.peekData = undefined;
      this.pageIndex = 0;
      this.selectedByPage = new Map<string, string>();
      this.stagedByPage = new Map<string, XopcBrowserInputSelectionOption>();
      this.errorText = '';
    }
    if (this.shouldAutoPeek() && this.lastPeekedFormId !== this.form.formId) {
      void this.loadPeek();
    }
  }

  private shouldAutoPeek(): boolean {
    return this.form.status === 'init' && this.form.mode === 'selection' && !this.readonly;
  }

  private isCredential(): boolean {
    return this.form.category === 'credential';
  }

  private isTerminal(): boolean {
    return isTerminalBrowserInputStatus(this.form.status);
  }

  private summaryText(): string {
    const summary = this.form.pickedSummary;
    if (!summary || summary.length === 0) return this.form.siteHost;
    const hints: string[] = [];
    for (let i = 0; i < summary.length; i++) {
      const item: XopcBrowserInputPickedSummaryItem = summary[i];
      if (item.hint) hints.push(item.hint);
    }
    return hints.length > 0 ? hints.join(' · ') : this.form.siteHost;
  }

  private selectionPages(): XopcBrowserInputSelectionPage[] {
    return this.peekData?.selectionPages ?? [];
  }

  private activeSelectionPage(): XopcBrowserInputSelectionPage | undefined {
    const pages = this.selectionPages();
    if (pages.length === 0) return undefined;
    const clamped = Math.min(this.pageIndex, Math.max(0, pages.length - 1));
    return pages[clamped];
  }

  private optionsForPage(page: XopcBrowserInputSelectionPage): XopcBrowserInputSelectionOption[] {
    const list: XopcBrowserInputSelectionOption[] = page.options.slice();
    const stagedLocal = this.stagedByPage.get(page.pageId);
    if (stagedLocal) {
      list.push(stagedLocal);
    } else if (page.staged) {
      list.push(page.staged);
    }
    return list;
  }

  private selectedPageCount(): number {
    const pages = this.selectionPages();
    let count = 0;
    for (let i = 0; i < pages.length; i++) {
      const picked = this.selectedByPage.get(pages[i].pageId);
      if (picked && picked.length > 0) count++;
    }
    return count;
  }

  private allPagesSelected(): boolean {
    const pages = this.selectionPages();
    return pages.length > 0 && this.selectedPageCount() === pages.length;
  }

  private stageFieldsForPage(
    data: XopcBrowserInputFormStartData,
    pageId: string,
  ): XopcBrowserInputFieldDefinition[] {
    const pages = data.selectionPages ?? [];
    const targetPage = pages.find((p: XopcBrowserInputSelectionPage): boolean => p.pageId === pageId);
    if (targetPage && targetPage.fieldKeys.length > 0) {
      return data.fields.filter((f: XopcBrowserInputFieldDefinition): boolean => targetPage.fieldKeys.includes(f.key));
    }
    const byKey = data.fields.filter((f: XopcBrowserInputFieldDefinition): boolean => f.key === pageId);
    return byKey.length > 0 ? byKey : data.fields;
  }

  private visibleSheetFields(): XopcBrowserInputFieldDefinition[] {
    const data = this.sheetStartData;
    if (!data) return [];
    if (this.sheetKind !== 'stage_page') return data.fields;
    return this.stageFieldsForPage(data, this.sheetStagePageId);
  }

  private isStaleVaultError(apiErr?: XopcBrowserInteractionApiError): boolean {
    if (!apiErr) return false;
    return apiErr.code === 'SAVED_ACCOUNT_UNAVAILABLE'
      || apiErr.code === 'SAVED_DETAIL_UNAVAILABLE'
      || apiErr.code === 'VAULT_REVISION_CONFLICT';
  }

  private isTerminalFormError(apiErr?: XopcBrowserInteractionApiError): boolean {
    if (!apiErr) return false;
    return apiErr.code === 'FORM_CLOSED'
      || apiErr.code === 'FORM_EXPIRED'
      || apiErr.code === 'FORM_STALE'
      || apiErr.code === 'FORM_NOT_FOUND'
      || apiErr.status === 410;
  }

  private handleTerminalFormError(formId: string): void {
    if (this.sheetOpen) {
      this.closeSheet();
    } else {
      this.wipeSheetSecrets();
    }
    this.chat.markBrowserInputFormExpired(formId);
  }

  private wipeSheetSecrets(): void {
    this.sheetValues = new Map<string, string>();
    this.sheetRevealed = new Map<string, boolean>();
    this.sheetFieldErrors = new Map<string, string>();
    this.sheetError = '';
    this.sheetIdempotencyKey = '';
  }

  private closeSheet(): void {
    this.wipeSheetSecrets();
    this.sheetOpen = false;
    this.sheetKind = '';
    this.sheetStartData = undefined;
    this.sheetStagePageId = '';
    this.sheetStagePageTitle = '';
    this.sheetBindCredential = undefined;
    this.sheetSubmitting = false;
    browserLiveController.setSecureSheetPrivacyMode(false, this.privacyOwnerKey);
  }

  private openDirectOrStageSheet(
    kind: 'direct_form' | 'stage_page',
    data: XopcBrowserInputFormStartData,
    pageId: string = '',
    pageTitle: string = '',
  ): void {
    this.wipeSheetSecrets();
    this.sheetKind = kind;
    this.sheetStartData = data;
    this.sheetStagePageId = pageId;
    this.sheetStagePageTitle = pageTitle;
    this.sheetBindCredential = undefined;
    this.sheetSaveToVault = data.saveOffered === true && data.sensitiveOrigin !== true;

    const fields = kind === 'stage_page'
      ? this.stageFieldsForPage(data, pageId)
      : data.fields;
    const initial = new Map<string, string>();
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      initial.set(f.key, f.prefill ?? '');
    }
    this.sheetValues = initial;
    this.sheetOpen = true;
    browserLiveController.setSecureSheetPrivacyMode(true, this.privacyOwnerKey);
  }

  private openBindCredentialSheet(credential: XopcBrowserInputGenericCredentialOption): void {
    this.onBeforeOpenSheet();
    this.wipeSheetSecrets();
    this.sheetKind = 'bind_credential';
    this.sheetStartData = undefined;
    this.sheetBindCredential = credential;
    this.sheetOpen = true;
    browserLiveController.setSecureSheetPrivacyMode(true, this.privacyOwnerKey);
  }

  private setSheetFieldValue(key: string, value: string): void {
    if ((this.sheetValues.get(key) ?? '') === value) return;
    const next = new Map<string, string>(this.sheetValues);
    next.set(key, value);
    this.sheetValues = next;
    this.sheetIdempotencyKey = '';
    if (this.sheetFieldErrors.has(key)) {
      const errs = new Map<string, string>(this.sheetFieldErrors);
      errs.delete(key);
      this.sheetFieldErrors = errs;
    }
    if (this.sheetError) this.sheetError = '';
  }

  private toggleSheetReveal(key: string): void {
    const next = new Map<string, boolean>(this.sheetRevealed);
    next.set(key, !(this.sheetRevealed.get(key) === true));
    this.sheetRevealed = next;
  }

  private selectPageOption(pageId: string, optionId: string): void {
    const next = new Map<string, string>(this.selectedByPage);
    next.set(pageId, optionId);
    this.selectedByPage = next;
  }

  private async loadPeek(preserveError: boolean = false): Promise<void> {
    if (!this.shouldAutoPeek()) return;
    const targetFormId = this.form.formId;
    this.lastPeekedFormId = targetFormId;
    this.peeking = true;
    if (!preserveError) {
      this.errorText = '';
    }
    try {
      const data = await this.chat.peekBrowserInputForm(targetFormId);
      if (this.disposed || this.form.formId !== targetFormId) return;
      this.peekData = data;
      if (data.selectionPages && data.selectionPages.length > 0) {
        const nextSelected = new Map<string, string>(this.selectedByPage);
        for (let i = 0; i < data.selectionPages.length; i++) {
          const page = data.selectionPages[i];
          if (!nextSelected.has(page.pageId) && page.staged) {
            nextSelected.set(page.pageId, page.staged.optionId);
          }
        }
        this.selectedByPage = nextSelected;
      }
    } catch (error) {
      if (this.disposed || this.form.formId !== targetFormId) return;
      const apiErr = parseBrowserInteractionApiError(error as Error);
      if (this.isTerminalFormError(apiErr)) {
        this.handleTerminalFormError(targetFormId);
      } else {
        this.errorText = formatBrowserInteractionError(error as Error, this.zh);
      }
    } finally {
      if (!this.disposed && this.form.formId === targetFormId) {
        this.peeking = false;
      }
    }
  }

  private async handleOpenDirectForm(): Promise<void> {
    if (this.readonly || this.form.status !== 'init' || this.starting) return;
    const targetFormId = this.form.formId;
    this.onBeforeOpenSheet();
    this.starting = true;
    this.errorText = '';
    try {
      const data = await this.chat.startBrowserInputForm(targetFormId);
      if (this.disposed || this.form.formId !== targetFormId || this.form.status !== 'init') {
        return;
      }
      this.openDirectOrStageSheet('direct_form', data);
    } catch (error) {
      if (this.disposed || this.form.formId !== targetFormId) return;
      const apiErr = parseBrowserInteractionApiError(error as Error);
      if (this.isTerminalFormError(apiErr)) {
        this.handleTerminalFormError(targetFormId);
      } else {
        this.errorText = formatBrowserInteractionError(error as Error, this.zh);
      }
    } finally {
      if (!this.disposed) {
        this.starting = false;
      }
    }
  }

  private async handleOpenStagePage(pageId: string, pageTitle: string): Promise<void> {
    if (this.readonly || this.form.status !== 'init' || this.starting) return;
    const targetFormId = this.form.formId;
    this.onBeforeOpenSheet();
    this.starting = true;
    this.errorText = '';
    try {
      const data = await this.chat.startBrowserInputForm(targetFormId);
      if (this.disposed || this.form.formId !== targetFormId || this.form.status !== 'init') {
        return;
      }
      this.openDirectOrStageSheet('stage_page', data, pageId, pageTitle);
    } catch (error) {
      if (this.disposed || this.form.formId !== targetFormId) return;
      const apiErr = parseBrowserInteractionApiError(error as Error);
      if (this.isTerminalFormError(apiErr)) {
        this.handleTerminalFormError(targetFormId);
      } else {
        this.errorText = formatBrowserInteractionError(error as Error, this.zh);
      }
    } finally {
      if (!this.disposed) {
        this.starting = false;
      }
    }
  }

  private async handleSelectSavedAccount(account: XopcBrowserInputSavedAccountOption): Promise<void> {
    if (this.readonly || this.form.status !== 'init' || this.submittingId !== '') return;
    const targetFormId = this.form.formId;
    this.submittingId = account.itemId;
    this.errorText = '';
    try {
      const isTotp = Boolean(
        this.peekData
        && this.peekData.fields.length === 1
        && this.peekData.fields[0].purpose === 'otp',
      );
      const payload: XopcBrowserInputSubmitSavedPayload = {
        mode: 'saved',
        itemId: account.itemId,
        expectedRevision: account.revision,
      };
      if (isTotp) payload.isTotp = true;
      await this.chat.submitBrowserInputForm(targetFormId, payload, generateUuidV4());
    } catch (error) {
      if (this.disposed || this.form.formId !== targetFormId) return;
      const apiErr = parseBrowserInteractionApiError(error as Error);
      if (this.isTerminalFormError(apiErr)) {
        this.handleTerminalFormError(targetFormId);
      } else {
        this.errorText = formatBrowserInteractionError(error as Error, this.zh);
        if (this.isStaleVaultError(apiErr)) {
          void this.loadPeek(true);
        }
      }
    } finally {
      if (!this.disposed) {
        this.submittingId = '';
      }
    }
  }

  private async handleSubmitSelections(): Promise<void> {
    if (this.readonly || this.form.status !== 'init' || this.submittingId !== '' || !this.allPagesSelected()) return;
    const targetFormId = this.form.formId;
    this.submittingId = 'selections';
    this.errorText = '';
    try {
      const pages = this.selectionPages();
      const selections: XopcBrowserInputSelectionChoice[] = [];
      for (let i = 0; i < pages.length; i++) {
        const optionId = this.selectedByPage.get(pages[i].pageId) ?? '';
        if (optionId) {
          selections.push({ pageId: pages[i].pageId, optionId });
        }
      }
      const payload: XopcBrowserInputSubmitSelectionsPayload = {
        mode: 'selections',
        selections,
      };
      await this.chat.submitBrowserInputForm(targetFormId, payload, generateUuidV4());
    } catch (error) {
      if (this.disposed || this.form.formId !== targetFormId) return;
      const apiErr = parseBrowserInteractionApiError(error as Error);
      if (this.isTerminalFormError(apiErr)) {
        this.handleTerminalFormError(targetFormId);
      } else {
        this.errorText = formatBrowserInteractionError(error as Error, this.zh);
        if (this.isStaleVaultError(apiErr)) {
          void this.loadPeek(true);
        }
      }
    } finally {
      if (!this.disposed) {
        this.submittingId = '';
      }
    }
  }

  private async handleSubmitDirectOrStageSheet(): Promise<void> {
    if (this.sheetSubmitting || !this.sheetStartData) return;
    const targetFormId = this.form.formId;
    this.sheetError = '';
    const fields = this.visibleSheetFields();
    const errs = new Map<string, string>();
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i];
      const raw = this.sheetValues.get(field.key) ?? '';
      const check = validateBrowserInputFieldValue(field, raw);
      if (!check.ok) {
        errs.set(field.key, localizedBrowserInputValidationError(check.code, this.zh, check.message));
      }
    }
    if (errs.size > 0) {
      this.sheetFieldErrors = errs;
      return;
    }

    const valuesRecord = browserInputValuesFromMap(this.sheetValues);
    const saveOffered = this.sheetStartData.saveOffered === true;
    const saveFlag = saveOffered ? this.sheetSaveToVault : false;

    this.sheetSubmitting = true;
    try {
      if (this.sheetKind === 'direct_form') {
        if (!this.sheetIdempotencyKey) {
          this.sheetIdempotencyKey = generateUuidV4();
        }
        const payload: XopcBrowserInputSubmitDirectPayload = {
          mode: 'direct',
          values: valuesRecord,
          saveToVault: saveFlag,
        };
        await this.chat.submitBrowserInputForm(targetFormId, payload, this.sheetIdempotencyKey);
      } else {
        const staged = await this.chat.stageBrowserInputFormPage(
          targetFormId,
          this.sheetStagePageId,
          valuesRecord,
          saveFlag,
        );
        if (this.disposed || this.form.formId !== targetFormId) return;
        const opt: XopcBrowserInputSelectionOption = {
          optionId: staged.optionId,
          hint: staged.hint,
          detail: saveFlag
            ? (this.zh ? '本次新填（将存入保险箱）' : 'Entered for this form (will save to Vault)')
            : (this.zh ? '本次临时填写' : 'Entered for this form'),
          staged: true,
        };
        const nextStaged = new Map<string, XopcBrowserInputSelectionOption>(this.stagedByPage);
        nextStaged.set(staged.pageId, opt);
        this.stagedByPage = nextStaged;
        this.selectPageOption(staged.pageId, staged.optionId);
      }
      if (!this.disposed) {
        this.closeSheet();
      }
    } catch (error) {
      if (this.disposed || this.form.formId !== targetFormId) return;
      const apiErr = parseBrowserInteractionApiError(error as Error);
      if (this.isTerminalFormError(apiErr)) {
        this.handleTerminalFormError(targetFormId);
      } else if (apiErr && apiErr.fieldKey) {
        const nextErrs = new Map<string, string>(this.sheetFieldErrors);
        nextErrs.set(apiErr.fieldKey, apiErr.message);
        this.sheetFieldErrors = nextErrs;
      } else {
        this.sheetError = formatBrowserInteractionError(error as Error, this.zh);
      }
    } finally {
      if (!this.disposed) {
        this.sheetSubmitting = false;
      }
    }
  }

  private async handleConfirmBindCredential(): Promise<void> {
    if (this.sheetSubmitting || !this.sheetBindCredential) return;
    const targetFormId = this.form.formId;
    this.sheetSubmitting = true;
    this.sheetError = '';
    try {
      if (!this.sheetIdempotencyKey) {
        this.sheetIdempotencyKey = generateUuidV4();
      }
      const payload: XopcBrowserInputSubmitBindPayload = {
        mode: 'bind_credential',
        credentialId: this.sheetBindCredential.itemId,
        expectedRevision: this.sheetBindCredential.revision,
      };
      await this.chat.submitBrowserInputForm(targetFormId, payload, this.sheetIdempotencyKey);
      if (!this.disposed) {
        this.closeSheet();
      }
    } catch (error) {
      if (this.disposed || this.form.formId !== targetFormId) return;
      const apiErr = parseBrowserInteractionApiError(error as Error);
      if (this.isTerminalFormError(apiErr)) {
        this.handleTerminalFormError(targetFormId);
      } else if (this.isStaleVaultError(apiErr)) {
        this.closeSheet();
        this.errorText = formatBrowserInteractionError(error as Error, this.zh);
        void this.loadPeek(true);
      } else {
        this.sheetError = formatBrowserInteractionError(error as Error, this.zh);
      }
    } finally {
      if (!this.disposed) {
        this.sheetSubmitting = false;
      }
    }
  }

  private sheetTitleText(): string {
    if (this.sheetKind === 'bind_credential') {
      return this.zh ? '确认绑定保险箱账号' : 'Confirm Vault binding';
    }
    if (this.sheetKind === 'stage_page') {
      return this.sheetStagePageTitle || this.form.title;
    }
    return this.sheetStartData?.title ?? this.form.title;
  }

  private sheetSubtitleText(): string {
    if (this.sheetKind === 'bind_credential') {
      return this.form.siteHost;
    }
    return this.sheetStartData?.siteHost ?? this.form.siteHost;
  }

  private genericCredentialDetail(cred: XopcBrowserInputGenericCredentialOption): string {
    const parts: string[] = [];
    if (cred.accountHint) parts.push(cred.accountHint);
    if (cred.website) parts.push(cred.website);
    if (cred.owner) parts.push(cred.owner);
    return parts.join(' · ');
  }

  @Builder
  private secureSheetContent() {
    Column({ space: 0 }) {
      // Fixed header
      Row({ space: 10 }) {
        Column() {
          SymbolGlyph(this.sheetKind === 'bind_credential' || this.isCredential()
            ? $r('sys.symbol.lock')
            : $r('sys.symbol.person'))
            .fontSize(15)
            .fontColor([this.colors.accent])
        }
        .width(32)
        .height(32)
        .borderRadius(10)
        .backgroundColor(this.colors.accentSoft)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)

        Column({ space: 2 }) {
          Text(this.sheetTitleText())
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.sheetSubtitleText())
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(14).fontColor([this.colors.secondary])
        }
        .id('browser-input-sheet-close')
        .width(32)
        .height(32)
        .padding(0)
        .backgroundColor(this.colors.panel)
        .enabled(!this.sheetSubmitting)
        .onClick((): void => { this.closeSheet(); })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 14, bottom: 12 })
      .alignItems(VerticalAlign.Center)

      if (this.sheetKind === 'bind_credential' && this.sheetBindCredential) {
        Scroll() {
          Column({ space: 14 }) {
            Row({ space: 10 }) {
              SymbolGlyph($r('sys.symbol.exclamationmark_triangle'))
                .fontSize(16)
                .fontColor([this.colors.warningForeground])
              Column({ space: 4 }) {
                Text(this.zh ? '请核对当前网站域名以防钓鱼' : 'Verify the website domain before binding')
                  .fontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
                Text(this.zh
                  ? ('确认后，将把保险箱中的「' + this.sheetBindCredential.title + '」绑定至 ' + this.form.siteHost + ' 并直接填入当前页面。')
                  : ('Confirming will bind "' + this.sheetBindCredential.title + '" from Vault to ' + this.form.siteHost + ' and fill it directly into this page.'))
                  .fontSize(12)
                  .lineHeight(18)
                  .fontColor(this.colors.secondary)
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start)
            }
            .width('100%')
            .padding(12)
            .borderRadius(12)
            .backgroundColor(this.colors.warningFill)
            .alignItems(VerticalAlign.Top)

            Column({ space: 10 }) {
              Row() {
                Text(this.zh ? '目标网站' : 'Target site').fontSize(12).fontColor(this.colors.secondary)
                Blank().layoutWeight(1)
                Text(this.form.siteHost).fontSize(13).fontWeight(FontWeight.Medium).fontFamily('monospace').fontColor(this.colors.foreground)
              }.width('100%')

              Row() {
                Text(this.zh ? '保险箱条目' : 'Vault entry').fontSize(12).fontColor(this.colors.secondary)
                Blank().layoutWeight(1)
                Text(this.sheetBindCredential.title).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              }.width('100%')

              if (this.sheetBindCredential.accountHint) {
                Row() {
                  Text(this.zh ? '账号' : 'Account').fontSize(12).fontColor(this.colors.secondary)
                  Blank().layoutWeight(1)
                  Text(this.sheetBindCredential.accountHint).fontSize(13).fontColor(this.colors.foreground)
                }.width('100%')
              }
              if (this.sheetBindCredential.website) {
                Row() {
                  Text(this.zh ? '登记网址' : 'Recorded website').fontSize(12).fontColor(this.colors.secondary)
                  Blank().layoutWeight(1)
                  Text(this.sheetBindCredential.website).fontSize(12).fontColor(this.colors.secondary)
                }.width('100%')
              }
            }
            .width('100%')
            .padding(14)
            .borderRadius(12)
            .backgroundColor(this.colors.panel)
          }
          .width('100%')
          .padding(16)
        }
        .layoutWeight(1)
        .width('100%')

        Column({ space: 8 }) {
          if (this.sheetError) {
            Text(this.sheetError).fontSize(12).fontColor(this.colors.danger).width('100%')
          }
          Row({ space: 10 }) {
            Button(this.zh ? '取消' : 'Cancel', { type: ButtonType.Normal })
              .layoutWeight(1)
              .height(44)
              .borderRadius(12)
              .backgroundColor(this.colors.panel)
              .fontColor(this.colors.foreground)
              .enabled(!this.sheetSubmitting)
              .onClick((): void => { this.closeSheet(); })

            Button(this.sheetSubmitting
              ? (this.zh ? '正在绑定…' : 'Binding…')
              : (this.zh ? '确认绑定并填入' : 'Bind & fill'), { type: ButtonType.Normal })
              .id('browser-input-bind-confirm')
              .layoutWeight(1)
              .height(44)
              .borderRadius(12)
              .backgroundColor(this.colors.accent)
              .fontColor(this.colors.onAccent)
              .enabled(!this.sheetSubmitting)
              .onClick((): void => { void this.handleConfirmBindCredential(); })
          }.width('100%')
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 10, bottom: 16 })
      } else {
        Scroll() {
          Column({ space: 14 }) {
            Row({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.lock')).fontSize(14).fontColor([this.colors.accent])
              Text(this.zh
                ? ('内容将直接安全填入 ' + this.sheetSubtitleText() + '，不会进入模型上下文或聊天记录。')
                : ('Values are filled directly into ' + this.sheetSubtitleText() + ' and never sent to the model.'))
                .fontSize(12)
                .lineHeight(17)
                .fontColor(this.colors.secondary)
                .layoutWeight(1)
            }
            .width('100%')
            .padding(10)
            .borderRadius(12)
            .backgroundColor(this.colors.panel)
            .alignItems(VerticalAlign.Top)

            ForEach(this.visibleSheetFields(), (field: XopcBrowserInputFieldDefinition) => {
              Column({ space: 6 }) {
                Text(field.label + (field.required ? ' *' : ''))
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
                  .width('100%')

                if (field.control === 'choice' && field.options && field.options.length > 0) {
                  Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
                    ForEach(field.options, (opt: string) => {
                      Button(opt, { type: ButtonType.Normal })
                        .height(34)
                        .padding({ left: 12, right: 12 })
                        .borderRadius(17)
                        .fontSize(13)
                        .backgroundColor((this.sheetValues.get(field.key) ?? '') === opt
                          ? this.colors.accent
                          : this.colors.input)
                        .fontColor((this.sheetValues.get(field.key) ?? '') === opt
                          ? this.colors.onAccent
                          : this.colors.foreground)
                        .enabled(!this.sheetSubmitting)
                        .onClick((): void => {
                          this.setSheetFieldValue(field.key, opt);
                        })
                    }, (opt: string): string => field.key + ':' + opt)
                  }.width('100%')
                } else if (field.control === 'secret') {
                  Row({ space: 6 }) {
                    TextInput({
                      text: this.sheetValues.get(field.key) ?? '',
                      placeholder: field.label,
                    })
                      .id('browser-input-field-' + field.key)
                      .layoutWeight(1)
                      .height(44)
                      .maxLength(field.maxLength ?? 4096)
                      .type(InputType.Password)
                      .showPassword(this.sheetRevealed.get(field.key) === true)
                      .showPasswordIcon(false)
                      .enableAutoFill(false)
                      .fontSize(14)
                      .fontColor(this.colors.foreground)
                      .backgroundColor(Color.Transparent)
                      .enabled(!this.sheetSubmitting)
                      .onChange((val: string): void => {
                        this.setSheetFieldValue(field.key, val);
                      })

                    Button({ type: ButtonType.Normal }) {
                      SymbolGlyph($r('sys.symbol.eye'))
                        .fontSize(16)
                        .fontColor([this.sheetRevealed.get(field.key) === true ? this.colors.accent : this.colors.tertiary])
                    }
                    .id('browser-input-reveal-' + field.key)
                    .width(36)
                    .height(36)
                    .borderRadius(10)
                    .backgroundColor(Color.Transparent)
                    .onClick((): void => {
                      this.toggleSheetReveal(field.key);
                    })
                  }
                  .width('100%')
                  .padding({ left: 10, right: 6 })
                  .borderRadius(12)
                  .backgroundColor(this.colors.input)
                  .alignItems(VerticalAlign.Center)
                } else {
                  TextInput({
                    text: this.sheetValues.get(field.key) ?? '',
                    placeholder: field.control === 'date' ? 'YYYY-MM-DD' : field.label,
                  })
                    .id('browser-input-field-' + field.key)
                    .width('100%')
                    .height(44)
                    .maxLength(field.maxLength ?? 4096)
                    .type(inputTypeForField(field))
                    .enableAutoFill(false)
                    .fontSize(14)
                    .padding({ left: 12, right: 12 })
                    .fontColor(this.colors.foreground)
                    .backgroundColor(this.colors.input)
                    .borderRadius(12)
                    .enabled(!this.sheetSubmitting)
                    .onChange((val: string): void => {
                      this.setSheetFieldValue(field.key, val);
                    })
                }

                if (this.sheetFieldErrors.get(field.key)) {
                  Text(this.sheetFieldErrors.get(field.key) ?? '')
                    .fontSize(11)
                    .fontColor(this.colors.danger)
                    .width('100%')
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
            }, (field: XopcBrowserInputFieldDefinition): string => field.key)

            if (this.sheetStartData?.saveOffered === true) {
              Row({ space: 10 }) {
                Column({ space: 2 }) {
                  Text(this.zh ? '加密保存到保险箱，下次可一键选用' : 'Save encrypted to Vault for next time')
                    .fontSize(13)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.foreground)
                  if (this.sheetStartData?.sensitiveOrigin === true) {
                    Text(this.zh ? '敏感/金融站点仅限人工确认填入。' : 'Sensitive sites always require manual confirmation.')
                      .fontSize(11)
                      .fontColor(this.colors.secondary)
                  }
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start)

                Toggle({ type: ToggleType.Switch, isOn: this.sheetSaveToVault })
                  .id('browser-input-save-toggle')
                  .selectedColor(this.colors.accent)
                  .enabled(!this.sheetSubmitting)
                  .onChange((checked: boolean): void => {
                    this.sheetSaveToVault = checked;
                    this.sheetIdempotencyKey = '';
                  })
              }
              .width('100%')
              .padding(12)
              .borderRadius(12)
              .backgroundColor(this.colors.panel)
              .alignItems(VerticalAlign.Center)
            }
          }
          .width('100%')
          .padding(16)
        }
        .layoutWeight(1)
        .width('100%')

        Column({ space: 8 }) {
          if (this.sheetError) {
            Text(this.sheetError).fontSize(12).fontColor(this.colors.danger).width('100%')
          }
          Row({ space: 10 }) {
            Button(this.zh ? '取消' : 'Cancel', { type: ButtonType.Normal })
              .layoutWeight(1)
              .height(44)
              .borderRadius(12)
              .backgroundColor(this.colors.panel)
              .fontColor(this.colors.foreground)
              .enabled(!this.sheetSubmitting)
              .onClick((): void => { this.closeSheet(); })

            Button(this.sheetSubmitting
              ? (this.zh ? '正在提交…' : 'Submitting…')
              : (this.sheetKind === 'stage_page'
                ? (this.zh ? '确认此项' : 'Use this value')
                : (this.zh ? '填入并继续' : 'Fill & continue')), { type: ButtonType.Normal })
              .id('browser-input-sheet-submit')
              .layoutWeight(1)
              .height(44)
              .borderRadius(12)
              .backgroundColor(this.colors.accent)
              .fontColor(this.colors.onAccent)
              .enabled(!this.sheetSubmitting)
              .onClick((): void => { void this.handleSubmitDirectOrStageSheet(); })
          }.width('100%')
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 10, bottom: 16 })
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.colors.surface)
  }

  build() {
    Column({ space: 4 }) {
      if (this.isTerminal()) {
        // Terminal compact single-row pill
        Row({ space: 10 }) {
          Column() {
            SymbolGlyph(this.form.status === 'filled'
              ? $r('sys.symbol.checkmark_circle_fill')
              : (this.isCredential() ? $r('sys.symbol.lock') : $r('sys.symbol.person')))
              .fontSize(14)
              .fontColor([this.form.status === 'filled' ? this.colors.success : this.colors.tertiary])
          }
          .width(28)
          .height(28)
          .borderRadius(14)
          .backgroundColor(this.form.status === 'filled' ? this.colors.panel : this.colors.input)
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)

          Column({ space: 1 }) {
            Text(this.form.title)
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.summaryText())
              .fontSize(11)
              .fontColor(this.colors.secondary)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)

          Row({ space: 4 }) {
            SymbolGlyph(this.form.status === 'filled' ? $r('sys.symbol.checkmark_circle') : $r('sys.symbol.clock'))
              .fontSize(12)
              .fontColor([this.form.status === 'filled' ? this.colors.success : this.colors.tertiary])
            Text(this.form.status === 'filled'
              ? (this.zh ? '已填写' : 'Filled')
              : (this.zh ? '已失效' : 'Expired'))
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.form.status === 'filled' ? this.colors.success : this.colors.tertiary)
          }
          .height(28)
          .padding({ left: 10, right: 10 })
          .borderRadius(14)
          .backgroundColor(this.colors.input)
          .alignItems(VerticalAlign.Center)
        }
        .id('browser-input-card-' + this.form.formId)
        .width('100%')
        .padding({ left: 10, right: 8, top: 8, bottom: 8 })
        .borderRadius(22)
        .backgroundColor(this.colors.chat.card)
        .opacity(this.form.status === 'filled' ? 1 : 0.75)
        .alignItems(VerticalAlign.Center)
      } else if (this.form.mode === 'form') {
        // Active form mode: compact single-row pill
        Row({ space: 10 }) {
          Column() {
            SymbolGlyph(this.isCredential() ? $r('sys.symbol.lock') : $r('sys.symbol.person'))
              .fontSize(14)
              .fontColor([this.colors.accent])
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.colors.accentSoft)
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)

          Column({ space: 1 }) {
            Text(this.form.title)
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.form.siteHost)
              .fontSize(11)
              .fontColor(this.colors.secondary)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)

          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              if (this.starting) {
                LoadingProgress().width(13).height(13).color(this.colors.onAccent)
              }
              Text(this.zh ? '去填写' : 'Fill in')
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.onAccent)
            }.alignItems(VerticalAlign.Center)
          }
          .id('browser-input-fill-btn-' + this.form.formId)
          .height(32)
          .padding({ left: 13, right: 13 })
          .borderRadius(16)
          .backgroundColor(this.colors.accent)
          .enabled(!this.readonly && !this.starting)
          .onClick((): void => { void this.handleOpenDirectForm(); })
        }
        .id('browser-input-card-' + this.form.formId)
        .width('100%')
        .padding({ left: 10, right: 8, top: 8, bottom: 8 })
        .borderRadius(22)
        .backgroundColor(this.colors.panel)
        .alignItems(VerticalAlign.Center)

        if (this.form.message) {
          Text(this.form.message)
            .fontSize(12)
            .lineHeight(17)
            .fontColor(this.colors.secondary)
            .padding({ left: 10, right: 8 })
            .width('100%')
        }
        if (this.errorText) {
          Text(this.errorText)
            .fontSize(12)
            .fontColor(this.colors.danger)
            .padding({ left: 10, right: 8 })
            .width('100%')
        }
      } else {
        // Active selection mode card
        Column({ space: 10 }) {
          Row({ space: 10 }) {
            Column() {
              SymbolGlyph(this.isCredential() ? $r('sys.symbol.lock') : $r('sys.symbol.person'))
                .fontSize(14)
                .fontColor([this.colors.accent])
            }
            .width(30)
            .height(30)
            .borderRadius(15)
            .backgroundColor(this.colors.accentSoft)
            .justifyContent(FlexAlign.Center)
            .alignItems(HorizontalAlign.Center)

            Column({ space: 1 }) {
              Text(this.form.title)
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              Text(this.form.siteHost)
                .fontSize(11)
                .fontColor(this.colors.secondary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start)

            if (!this.isCredential() && this.selectionPages().length > 1) {
              Row({ space: 4 }) {
                Button({ type: ButtonType.Circle }) {
                  SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(12).fontColor([this.colors.secondary])
                }
                .width(26)
                .height(26)
                .padding(0)
                .backgroundColor(this.colors.input)
                .enabled(this.pageIndex > 0)
                .opacity(this.pageIndex > 0 ? 1 : 0.35)
                .onClick((): void => {
                  this.pageIndex = Math.max(0, this.pageIndex - 1);
                })

                Text((this.pageIndex + 1).toString() + ' / ' + this.selectionPages().length.toString())
                  .fontSize(11)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)

                Button({ type: ButtonType.Circle }) {
                  SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(12).fontColor([this.colors.secondary])
                }
                .width(26)
                .height(26)
                .padding(0)
                .backgroundColor(this.colors.input)
                .enabled(this.pageIndex < this.selectionPages().length - 1)
                .opacity(this.pageIndex < this.selectionPages().length - 1 ? 1 : 0.35)
                .onClick((): void => {
                  this.pageIndex = Math.min(this.selectionPages().length - 1, this.pageIndex + 1);
                })
              }.alignItems(VerticalAlign.Center)
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)

          if (this.peeking && !this.peekData) {
            Column({ space: 8 }) {
              Row().width('100%').height(40).borderRadius(12).backgroundColor(this.colors.input)
              Row().width('100%').height(40).borderRadius(12).backgroundColor(this.colors.input)
            }.width('100%')
          } else if (this.isCredential()) {
            Column({ space: 8 }) {
              if (this.peekData?.savedAccountsPrompt) {
                Text(this.peekData.savedAccountsPrompt)
                  .fontSize(12)
                  .fontColor(this.colors.secondary)
                  .width('100%')
              }

              if ((this.peekData?.savedAccounts?.length ?? 0) > 0) {
                ForEach(this.peekData?.savedAccounts ?? [], (account: XopcBrowserInputSavedAccountOption, idx: number) => {
                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 10 }) {
                      Text((idx + 1).toString())
                        .fontSize(11)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.colors.secondary)
                        .width(22)
                        .height(22)
                        .textAlign(TextAlign.Center)
                        .borderRadius(11)
                        .backgroundColor(this.colors.input)

                      Column({ space: 2 }) {
                        Row({ space: 6 }) {
                          Text(account.label)
                            .fontSize(13)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.colors.foreground)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                          if (account.hasTotp === true) {
                            Text('2FA')
                              .fontSize(10)
                              .fontWeight(FontWeight.Medium)
                              .fontColor(this.colors.accent)
                              .padding({ left: 6, right: 6, top: 1, bottom: 1 })
                              .borderRadius(8)
                              .backgroundColor(this.colors.accentSoft)
                          }
                        }.alignItems(VerticalAlign.Center)
                        Text(account.hint)
                          .fontSize(11)
                          .fontColor(this.colors.secondary)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                      }
                      .layoutWeight(1)
                      .alignItems(HorizontalAlign.Start)

                      if (this.submittingId === account.itemId) {
                        LoadingProgress().width(14).height(14).color(this.colors.accent)
                      } else {
                        Text(this.zh ? '填入' : 'Fill')
                          .fontSize(12)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.colors.accent)
                      }
                    }
                    .width('100%')
                    .padding({ left: 10, right: 12, top: 8, bottom: 8 })
                    .alignItems(VerticalAlign.Center)
                  }
                  .id('browser-input-saved-' + account.itemId)
                  .width('100%')
                  .borderRadius(12)
                  .backgroundColor(this.colors.surface)
                  .enabled(!this.readonly && this.submittingId === '')
                  .onClick((): void => { void this.handleSelectSavedAccount(account); })
                }, (account: XopcBrowserInputSavedAccountOption): string => account.itemId + ':' + account.revision)
              }

              if ((this.peekData?.vaultCredentials?.length ?? 0) > 0) {
                Column({ space: 6 }) {
                  Row({ space: 4 }) {
                    SymbolGlyph($r('sys.symbol.checkmark_shield_fill')).fontSize(12).fontColor([this.colors.tertiary])
                    Text(this.zh ? '从保险箱选择（需确认绑定当前网站）' : 'From Vault (confirm binding to this site)')
                      .fontSize(11)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.tertiary)
                  }.width('100%').padding({ top: 4 })

                  ForEach(this.peekData?.vaultCredentials ?? [], (cred: XopcBrowserInputGenericCredentialOption, idx: number) => {
                    Button({ type: ButtonType.Normal }) {
                      Row({ space: 10 }) {
                        Text(((this.peekData?.savedAccounts?.length ?? 0) + idx + 1).toString())
                          .fontSize(11)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.colors.secondary)
                          .width(22)
                          .height(22)
                          .textAlign(TextAlign.Center)
                          .borderRadius(11)
                          .backgroundColor(this.colors.surface)

                        Column({ space: 2 }) {
                          Text(cred.title)
                            .fontSize(13)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.colors.foreground)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                          if (this.genericCredentialDetail(cred)) {
                            Text(this.genericCredentialDetail(cred))
                              .fontSize(11)
                              .fontColor(this.colors.secondary)
                              .maxLines(1)
                              .textOverflow({ overflow: TextOverflow.Ellipsis })
                          }
                        }
                        .layoutWeight(1)
                        .alignItems(HorizontalAlign.Start)

                        Text(this.zh ? '确认绑定' : 'Bind')
                          .fontSize(12)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.colors.secondary)
                      }
                      .width('100%')
                      .padding({ left: 10, right: 12, top: 8, bottom: 8 })
                      .alignItems(VerticalAlign.Center)
                    }
                    .id('browser-input-generic-' + cred.itemId)
                    .width('100%')
                    .borderRadius(12)
                    .backgroundColor(this.colors.input)
                    .enabled(!this.readonly && this.submittingId === '')
                    .onClick((): void => { this.openBindCredentialSheet(cred); })
                  }, (cred: XopcBrowserInputGenericCredentialOption): string => cred.itemId + ':' + cred.revision)
                }.width('100%')
              }

              Button({ type: ButtonType.Normal }) {
                Row({ space: 8 }) {
                  SymbolGlyph($r('sys.symbol.plus')).fontSize(13).fontColor([this.colors.secondary])
                  Text(this.zh ? '使用其他账号登录' : 'Use another account')
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.secondary)
                  Blank().layoutWeight(1)
                  if (this.starting) {
                    LoadingProgress().width(13).height(13).color(this.colors.secondary)
                  }
                }
                .width('100%')
                .padding({ left: 12, right: 12, top: 9, bottom: 9 })
                .alignItems(VerticalAlign.Center)
              }
              .id('browser-input-other-account-' + this.form.formId)
              .width('100%')
              .borderRadius(12)
              .backgroundColor(this.colors.input)
              .enabled(!this.readonly && !this.starting && this.submittingId === '')
              .onClick((): void => { void this.handleOpenDirectForm(); })
            }.width('100%')
          } else if (this.activeSelectionPage()) {
            Column({ space: 8 }) {
              Text(this.activeSelectionPage()?.prompt ?? '')
                .fontSize(12)
                .fontColor(this.colors.secondary)
                .width('100%')

              ForEach(this.optionsForPage(this.activeSelectionPage()!), (option: XopcBrowserInputSelectionOption, idx: number) => {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 10 }) {
                    Column() {
                      if (this.selectedByPage.get(this.activeSelectionPage()!.pageId) === option.optionId) {
                        SymbolGlyph($r('sys.symbol.checkmark')).fontSize(11).fontColor([this.colors.onAccent])
                      } else {
                        Text((idx + 1).toString()).fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                      }
                    }
                    .width(22)
                    .height(22)
                    .borderRadius(11)
                    .backgroundColor(this.selectedByPage.get(this.activeSelectionPage()!.pageId) === option.optionId
                      ? this.colors.accent
                      : this.colors.input)
                    .justifyContent(FlexAlign.Center)
                    .alignItems(HorizontalAlign.Center)

                    Column({ space: 2 }) {
                      Text(option.hint)
                        .fontSize(13)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.colors.foreground)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                      if (option.detail) {
                        Text(option.detail)
                          .fontSize(11)
                          .fontColor(this.colors.secondary)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                      } else if (option.staged === true) {
                        Text(this.zh ? '本次临时填写' : 'Entered for this form')
                          .fontSize(11)
                          .fontColor(this.colors.accent)
                      }
                    }
                    .layoutWeight(1)
                    .alignItems(HorizontalAlign.Start)
                  }
                  .width('100%')
                  .padding({ left: 10, right: 12, top: 8, bottom: 8 })
                  .alignItems(VerticalAlign.Center)
                }
                .id('browser-input-option-' + option.optionId)
                .width('100%')
                .borderRadius(12)
                .backgroundColor(this.selectedByPage.get(this.activeSelectionPage()!.pageId) === option.optionId
                  ? this.colors.accentSoft
                  : this.colors.surface)
                .enabled(!this.readonly && this.submittingId === '')
                .onClick((): void => {
                  const active = this.activeSelectionPage();
                  if (active) {
                    this.selectPageOption(active.pageId, option.optionId);
                  }
                })
              }, (option: XopcBrowserInputSelectionOption): string => option.optionId)

              if (this.activeSelectionPage()?.purpose !== 'choice') {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 8 }) {
                    SymbolGlyph($r('sys.symbol.plus')).fontSize(13).fontColor([this.colors.accent])
                    Text(this.activeSelectionPage()?.otherLabel ?? (this.zh ? '填写其他…' : 'Enter another…'))
                      .fontSize(12)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.accent)
                    Blank().layoutWeight(1)
                    if (this.starting) {
                      LoadingProgress().width(13).height(13).color(this.colors.accent)
                    }
                  }
                  .width('100%')
                  .padding({ left: 12, right: 12, top: 9, bottom: 9 })
                  .alignItems(VerticalAlign.Center)
                }
                .id('browser-input-stage-other-' + (this.activeSelectionPage()?.pageId ?? ''))
                .width('100%')
                .borderRadius(12)
                .backgroundColor(this.colors.input)
                .enabled(!this.readonly && !this.starting && this.submittingId === '')
                .onClick((): void => {
                  const active = this.activeSelectionPage();
                  if (active) {
                    void this.handleOpenStagePage(active.pageId, active.prompt);
                  }
                })
              }

              Row({ space: 8 }) {
                Text(this.zh
                  ? ('已选 ' + this.selectedPageCount().toString() + ' / ' + this.selectionPages().length.toString())
                  : ('Selected ' + this.selectedPageCount().toString() + ' / ' + this.selectionPages().length.toString()))
                  .fontSize(12)
                  .fontColor(this.colors.secondary)
                Blank().layoutWeight(1)

                if (this.pageIndex < this.selectionPages().length - 1) {
                  Button(this.zh ? '下一个' : 'Next', { type: ButtonType.Normal })
                    .id('browser-input-next-page')
                    .height(32)
                    .padding({ left: 14, right: 14 })
                    .borderRadius(16)
                    .fontSize(12)
                    .backgroundColor(this.colors.accent)
                    .fontColor(this.colors.onAccent)
                    .enabled(Boolean(this.selectedByPage.get(this.activeSelectionPage()!.pageId)))
                    .onClick((): void => {
                      this.pageIndex = Math.min(this.selectionPages().length - 1, this.pageIndex + 1);
                    })
                } else {
                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 5 }) {
                      if (this.submittingId === 'selections') {
                        LoadingProgress().width(13).height(13).color(this.colors.onAccent)
                      }
                      Text(this.zh ? '提交并填入' : 'Fill & submit')
                        .fontSize(12)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.colors.onAccent)
                    }.alignItems(VerticalAlign.Center)
                  }
                  .id('browser-input-submit-selections')
                  .height(32)
                  .padding({ left: 14, right: 14 })
                  .borderRadius(16)
                  .backgroundColor(this.colors.accent)
                  .enabled(!this.readonly && this.allPagesSelected() && this.submittingId === '')
                  .onClick((): void => { void this.handleSubmitSelections(); })
                }
              }
              .width('100%')
              .padding({ top: 6 })
              .alignItems(VerticalAlign.Center)
            }.width('100%')
          } else {
            Row() {
              Blank().layoutWeight(1)
              Button(this.zh ? '去填写' : 'Fill in', { type: ButtonType.Normal })
                .height(32)
                .padding({ left: 14, right: 14 })
                .borderRadius(16)
                .fontSize(12)
                .backgroundColor(this.colors.accent)
                .fontColor(this.colors.onAccent)
                .enabled(!this.readonly && !this.starting)
                .onClick((): void => { void this.handleOpenDirectForm(); })
            }.width('100%')
          }

          if (this.errorText) {
            Text(this.errorText).fontSize(12).fontColor(this.colors.danger).width('100%')
          }
        }
        .id('browser-input-card-' + this.form.formId)
        .width('100%')
        .padding(14)
        .borderRadius(18)
        .backgroundColor(this.colors.panel)
        .alignItems(HorizontalAlign.Start)
      }
    }
    .width('100%')
    .bindSheet(this.sheetOpen, this.secureSheetContent, xopcSheetOptions('large', {
      height: '82%',
      backgroundColor: this.colors.surface,
      onWillDismiss: (action: DismissSheetAction): void => {
        if (!this.sheetSubmitting) {
          action.dismiss();
        }
      },
      onDisappear: (): void => {
        if (this.sheetOpen) {
          this.closeSheet();
        }
      },
    }))
  }
}

@ComponentV2
export struct XopcBrowserTakeoverCard {
  @Local colors: XopcThemeColors = appThemeColors;
  @Require @Param takeover: XopcBrowserTakeoverView;
  @Require @Param chat: XopcChatViewModel;
  @Param browserLive: XopcBrowserLiveController = browserLiveController;
  @Param zh: boolean = true;
  @Param readonly: boolean = false;
  @Event onBeforeOpen: () => void = (): void => {};

  @Local opening: boolean = false;
  @Local errorText: string = '';
  private disposed: boolean = false;

  aboutToAppear(): void {
    this.disposed = false;
  }

  aboutToDisappear(): void {
    this.disposed = true;
  }

  private isPayment(): boolean {
    return this.takeover.kind === 'payment';
  }

  private isTerminal(): boolean {
    return this.takeover.phase === 'completed' || this.takeover.phase === 'expired';
  }

  private iconSymbol(): Resource {
    if (this.takeover.phase === 'completed') return $r('sys.symbol.checkmark_circle_fill');
    if (this.takeover.kind === 'payment') return $r('sys.symbol.exclamationmark_triangle');
    if (this.takeover.kind === 'captcha') return $r('sys.symbol.checkmark_shield_fill');
    if (this.takeover.kind === 'login') return $r('sys.symbol.lock');
    return $r('sys.symbol.desktop');
  }

  private actionLabel(): string {
    if (this.takeover.phase === 'controlling') {
      return this.zh ? '接管中' : 'In control';
    }
    if (this.takeover.phase === 'in_progress') {
      return this.isPayment()
        ? (this.zh ? '继续支付' : 'Resume payment')
        : (this.zh ? '继续接管' : 'Resume');
    }
    return this.isPayment()
      ? (this.zh ? '去支付' : 'Pay now')
      : (this.zh ? '去接管' : 'Take over');
  }

  private async handleOpenTakeover(): Promise<void> {
    if (this.readonly || this.isTerminal() || this.opening) return;
    this.onBeforeOpen();
    this.opening = true;
    this.errorText = '';
    const assistanceId = this.takeover.assistanceId;
    const conversationId = this.takeover.conversationId;
    const clientId = this.browserLive.clientId();
    try {
      const updated = await this.chat.openBrowserTakeover(
        assistanceId,
        conversationId,
        clientId,
        false,
      );
      if (this.disposed) {
        void this.chat.dismissBrowserTakeover(updated.assistanceId, updated.conversationId, clientId)
          .catch((): void => {});
        return;
      }
      const opened = await this.browserLive.openTakeoverSession(
        updated.conversationId,
        updated.assistanceId,
        updated.driver,
        fallbackStatusFromTakeover(updated),
      );
      if (!opened) {
        try {
          await this.chat.dismissBrowserTakeover(updated.assistanceId, updated.conversationId, clientId);
        } catch (_) {}
        if (!this.disposed) {
          this.errorText = this.browserLive.errorMessage
            || (this.zh ? '当前浏览器实时画面不可用，请稍后重试。' : 'Live browser view is unavailable right now. Please try again.');
        }
      }
    } catch (error) {
      if (!this.disposed) {
        this.errorText = formatBrowserInteractionError(error as Error, this.zh);
      }
    } finally {
      if (!this.disposed) {
        this.opening = false;
      }
    }
  }

  build() {
    Column({ space: 4 }) {
      Row({ space: 10 }) {
        Column() {
          SymbolGlyph(this.iconSymbol())
            .fontSize(14)
            .fontColor([this.takeover.phase === 'completed'
              ? this.colors.success
              : this.takeover.phase === 'expired'
                ? this.colors.tertiary
                : this.isPayment()
                  ? this.colors.warningForeground
                  : this.colors.accent])
        }
        .width(30)
        .height(30)
        .borderRadius(15)
        .backgroundColor(this.takeover.phase === 'completed'
          ? this.colors.panel
          : this.takeover.phase === 'expired'
            ? this.colors.input
            : this.isPayment()
              ? this.colors.warningFill
              : this.colors.accentSoft)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)

        Column({ space: 2 }) {
          Row({ space: 6 }) {
            Text(this.takeover.title)
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
            if (this.takeover.amountText) {
              Text(this.takeover.amountText)
                .fontSize(13)
                .fontWeight(FontWeight.Bold)
                .fontFeature('"tnum" 1')
                .fontColor(this.colors.foreground)
                .maxLines(1)
            }
          }.width('100%').alignItems(VerticalAlign.Center)

          if (this.takeover.site) {
            Text(this.takeover.site)
              .fontSize(11)
              .fontColor(this.colors.secondary)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        if (this.takeover.phase === 'completed') {
          Row({ space: 4 }) {
            SymbolGlyph($r('sys.symbol.checkmark_circle')).fontSize(12).fontColor([this.colors.success])
            Text(this.zh ? '已完成' : 'Done')
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.success)
          }
          .height(28)
          .padding({ left: 10, right: 10 })
          .borderRadius(14)
          .backgroundColor(this.colors.input)
          .alignItems(VerticalAlign.Center)
        } else if (this.takeover.phase === 'expired') {
          Row({ space: 4 }) {
            SymbolGlyph($r('sys.symbol.clock')).fontSize(12).fontColor([this.colors.tertiary])
            Text(this.zh ? '已失效' : 'Expired')
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.tertiary)
          }
          .height(28)
          .padding({ left: 10, right: 10 })
          .borderRadius(14)
          .backgroundColor(this.colors.input)
          .alignItems(VerticalAlign.Center)
        } else {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              if (this.opening) {
                LoadingProgress()
                  .width(13)
                  .height(13)
                  .color(this.takeover.phase === 'controlling' ? this.colors.foreground : this.colors.onAccent)
              }
              Text(this.actionLabel())
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.takeover.phase === 'controlling' ? this.colors.foreground : this.colors.onAccent)
            }.alignItems(VerticalAlign.Center)
          }
          .id('browser-takeover-action-' + this.takeover.assistanceId)
          .height(32)
          .padding({ left: 13, right: 13 })
          .borderRadius(16)
          .backgroundColor(this.takeover.phase === 'controlling' ? this.colors.input : this.colors.accent)
          .enabled(!this.readonly && !this.opening)
          .onClick((): void => { void this.handleOpenTakeover(); })
        }
      }
      .id('browser-takeover-card-' + this.takeover.assistanceId)
      .width('100%')
      .padding({ left: 10, right: 8, top: 8, bottom: 8 })
      .borderRadius(22)
      .backgroundColor(this.isTerminal() ? this.colors.chat.card : this.colors.panel)
      .opacity(this.takeover.phase === 'expired' ? 0.75 : 1)
      .alignItems(VerticalAlign.Center)

      if (this.takeover.message && !this.isTerminal()) {
        Text(this.takeover.message)
          .fontSize(12)
          .lineHeight(17)
          .fontColor(this.colors.secondary)
          .padding({ left: 10, right: 8 })
          .width('100%')
      }
      if (this.errorText) {
        Text(this.errorText)
          .fontSize(12)
          .fontColor(this.colors.danger)
          .padding({ left: 10, right: 8 })
          .width('100%')
      }
    }
    .width('100%')
  }
}
