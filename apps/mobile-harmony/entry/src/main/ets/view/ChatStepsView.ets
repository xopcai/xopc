import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatBlock, XopcChatRow } from '../model/chat';
import {
  chatLiveStages,
  chatAssistantAmbientStatus,
  chatStageStatus,
  XopcAssistantAmbientStatus,
} from '../common/chatLiveActivity';

function ambientStatusResource(key: string): Resource {
  switch (key) {
    case 'assistant_ambient_computer': return $r('app.string.assistant_ambient_computer');
    case 'assistant_ambient_browser': return $r('app.string.assistant_ambient_browser');
    case 'assistant_ambient_image': return $r('app.string.assistant_ambient_image');
    case 'assistant_ambient_music': return $r('app.string.assistant_ambient_music');
    case 'assistant_ambient_video': return $r('app.string.assistant_ambient_video');
    case 'assistant_ambient_task': return $r('app.string.assistant_ambient_task');
    case 'assistant_ambient_memory': return $r('app.string.assistant_ambient_memory');
    case 'assistant_ambient_search': return $r('app.string.assistant_ambient_search');
    case 'assistant_ambient_webpage': return $r('app.string.assistant_ambient_webpage');
    case 'assistant_ambient_materials': return $r('app.string.assistant_ambient_materials');
    case 'assistant_ambient_content': return $r('app.string.assistant_ambient_content');
    case 'assistant_ambient_working': return $r('app.string.assistant_ambient_working');
    default: return $r('app.string.chat_steps_working');
  }
}

@ComponentV2
export struct XopcChatStepsView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param row: XopcChatRow = { id: '', role: 'assistant', text: '' };
  @Param animateDots: boolean = true;
  @Param staged: boolean = false;
  @Param paused: boolean = false;
  @Event onShowDetail: (row: XopcChatRow) => void = (_row: XopcChatRow): void => {};
  @Computed get stages(): XopcChatBlock[] { return this.staged ? chatLiveStages(this.row) : []; }
  @Computed get stageStatus(): string { return this.staged ? (this.paused ? 'waiting' : chatStageStatus(this.row)) : ''; }
  @Computed get ambientStatus(): XopcAssistantAmbientStatus | undefined {
    return this.staged ? undefined : chatAssistantAmbientStatus(this.row);
  }

  build() {
    Column({ space: 8 }) {
      if (this.staged) {
        ForEach(this.stages, (stage: XopcChatBlock) => {
          Text(stage.text).id('chat-stage-' + stage.id).fontSize(13).lineHeight(20)
            .fontColor(this.colors.secondary).width('100%').textAlign(TextAlign.Start)
        }, (stage: XopcChatBlock): string => stage.id)
      }
      if (this.stageStatus) {
        Text(this.stageStatus === 'failed' ? $r('app.string.chat_response_failed')
          : this.stageStatus === 'waiting' ? $r('app.string.chat_response_waiting') : $r('app.string.chat_response_interrupted'))
          .fontSize(13).fontColor(this.stageStatus === 'failed' ? this.colors.danger : this.colors.secondary)
          .width('100%').textAlign(TextAlign.Start)
      } else {
        Row({ space: 8 }) {
          Row({ space: 6 }) {
            ForEach([0, 1, 2], (index: number) => {
              XopcWaitingDot({ dotIndex: index, animate: this.animateDots })
            }, (index: number): string => index.toString())
          }
          if (this.ambientStatus) {
            Row({ space: 5 }) {
              Text(this.ambientStatus.emoji).fontSize(13).accessibilityLevel('no')
              Text(ambientStatusResource(this.ambientStatus.key))
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.alignItems(VerticalAlign.Center)
          }
        }.id('chat-waiting-dots-' + this.row.id)
          .constraintSize({ minWidth: 72, minHeight: 44 })
          .padding({ left: this.ambientStatus ? 14 : 12, right: this.ambientStatus ? 14 : 12, top: 10, bottom: 10 })
          .justifyContent(FlexAlign.Center).alignItems(VerticalAlign.Center)
          .borderRadius(this.colors.corner(22)).backgroundColor(this.colors.input)
          .accessibilityText(this.ambientStatus ? ambientStatusResource(this.ambientStatus.key) : $r('app.string.chat_steps_working'))
      }
    }.id('chat-waiting-' + this.row.id).width('100%').alignItems(HorizontalAlign.Start)
  }
}

@ComponentV2
struct XopcWaitingDot {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param dotIndex: number = 0;
  @Param animate: boolean = true;
  @Local lifted: boolean = false;
  @Monitor('animate') onAnimationChange(): void { this.lifted = this.animate; }
  build() {
    Circle().width(7).height(7).fill(this.colors.secondary)
      .opacity(this.animate && this.lifted ? 0.85 : 0.4)
      .translate({ y: this.animate && this.lifted ? -3 : 0 })
      .scale({ x: this.animate && this.lifted ? 1.08 : 0.92, y: this.animate && this.lifted ? 1.08 : 0.92 })
      .animation({ duration: this.animate ? 600 : 0, curve: Curve.EaseInOut,
        delay: this.animate ? this.dotIndex * 150 : 0, iterations: this.animate ? -1 : 1, playMode: PlayMode.Alternate })
      .onAppear((): void => { this.lifted = this.animate; })
      .accessibilityLevel('no')
  }
}
