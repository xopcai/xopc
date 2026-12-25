import { validateAttachmentSize } from '../common/attachments';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatAttachment } from '../model/chat';
import { editChatImageAttachment } from '../service/chatImageEditing';

@ComponentV2
export struct XopcChatImageEditorSheet {
  @Param attachments: XopcChatAttachment[] = [];
  @Param targetIndex: number = -1;
  @Event onApply: (index: number, edited: XopcChatAttachment) => void = (): void => {};
  @Event onClose: () => void = (): void => {};

  @Local rotation: number = 0;
  @Local aspect: string = 'original';
  @Local busy: boolean = false;
  @Local errorMessage: string = '';
  private alive: boolean = true;

  @Local colors: XopcThemeColors = appThemeColors;

  aboutToDisappear(): void {
    this.alive = false;
  }

  @Monitor('targetIndex')
  onTargetIndexChange(): void {
    this.rotation = 0;
    this.aspect = 'original';
    this.busy = false;
    this.errorMessage = '';
  }

  private async applyEdit(): Promise<void> {
    const index = this.targetIndex;
    if (this.busy || index < 0 || index >= this.attachments.length) return;
    if (this.rotation === 0 && this.aspect === 'original') {
      this.onClose();
      return;
    }
    this.busy = true;
    this.errorMessage = '';
    try {
      const edited = await editChatImageAttachment(this.attachments[index], this.rotation, this.aspect);
      if (!this.alive || this.targetIndex !== index || index >= this.attachments.length) return;
      validateAttachmentSize(
        edited.size,
        this.attachments.filter((_file: XopcChatAttachment, i: number): boolean => i !== index),
      );
      this.onApply(index, edited);
      this.onClose();
    } catch (error) {
      if (this.alive) this.errorMessage = (error as Error).message;
    } finally {
      if (this.alive) this.busy = false;
    }
  }

  build() {
    Column({ space: 16 }) {
      Row({ space: 8 }) {
        Text($r('app.string.chat_image_edit')).fontSize(20).fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground).layoutWeight(1)
        Button($r('app.string.cancel')).height(44).backgroundColor(Color.Transparent).fontColor(this.colors.secondary)
          .enabled(!this.busy).onClick((): void => { this.onClose(); })
        Button($r('app.string.chat_image_apply')).height(44).backgroundColor(this.colors.accent)
          .fontColor(this.colors.onAccent)
          .enabled(!this.busy).onClick((): void => { void this.applyEdit(); })
      }.width('100%')
      Stack({ alignContent: Alignment.Center }) {
        if (this.targetIndex >= 0 && this.targetIndex < this.attachments.length) {
          Image('data:' + this.attachments[this.targetIndex].mimeType + ';base64,' + this.attachments[this.targetIndex].data)
            .width('100%').height('100%').objectFit(ImageFit.Contain).rotate({ angle: this.rotation })
            .accessibilityText(this.attachments[this.targetIndex].name)
        }
        if (this.busy) {
          LoadingProgress().width(32).height(32).color(this.colors.accent)
        }
      }.width('100%').layoutWeight(1).constraintSize({ minHeight: 220 })
        .borderRadius(this.colors.corner(16)).clip(true).backgroundColor(this.colors.grouped)
      Row({ space: 8 }) {
        Button($r('app.string.chat_image_rotate')).height(44).layoutWeight(1)
          .backgroundColor(this.colors.input).fontColor(this.colors.foreground)
          .enabled(!this.busy).onClick((): void => { this.rotation = (this.rotation + 90) % 360; })
        Button($r('app.string.reset')).height(44).layoutWeight(1)
          .backgroundColor(this.colors.input).fontColor(this.colors.secondary)
          .enabled(!this.busy).onClick((): void => { this.rotation = 0; this.aspect = 'original'; })
      }.width('100%')
      Row({ space: 6 }) {
        ForEach(['original', 'square', '4:3', '16:9'], (option: string) => {
          Button(option === 'original' ? $r('app.string.chat_image_original') : option)
            .height(40).layoutWeight(1).fontSize(12)
            .backgroundColor(this.aspect === option ? this.colors.accentSoft : this.colors.input)
            .fontColor(this.aspect === option ? this.colors.accent : this.colors.secondary)
            .enabled(!this.busy).onClick((): void => { this.aspect = option; })
        }, (option: string): string => option)
      }.width('100%')
      if (this.errorMessage) {
        Text($r('app.string.chat_image_edit_failed')).fontSize(13).fontColor(this.colors.danger).width('100%')
      }
    }.id('chat-image-editor').width('100%').height('100%').padding(20)
  }
}
