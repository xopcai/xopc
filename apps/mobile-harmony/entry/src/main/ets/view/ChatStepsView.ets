import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatBlock, XopcChatRow } from '../model/chat';
import {
  chatAgentLiveStatusKey,
  chatLiveCompletedCount,
  chatLiveStages,
  chatPersonalAmbientStatus,
  chatStageStatus,
  XopcPersonalAmbientStatus,
} from '../common/chatLiveActivity';

function liveStatusResource(key: string): Resource {
  switch (key) {
    case 'personal_ambient_computer': return $r('app.string.personal_ambient_computer');
    case 'personal_ambient_phone': return $r('app.string.personal_ambient_phone');
    case 'personal_ambient_browser': return $r('app.string.personal_ambient_browser');
    case 'personal_ambient_image': return $r('app.string.personal_ambient_image');
    case 'personal_ambient_music': return $r('app.string.personal_ambient_music');
    case 'personal_ambient_video': return $r('app.string.personal_ambient_video');
    case 'personal_ambient_task': return $r('app.string.personal_ambient_task');
    case 'personal_ambient_memory': return $r('app.string.personal_ambient_memory');
    case 'personal_ambient_search': return $r('app.string.personal_ambient_search');
    case 'personal_ambient_webpage': return $r('app.string.personal_ambient_webpage');
    case 'personal_ambient_materials': return $r('app.string.personal_ambient_materials');
    case 'personal_ambient_content': return $r('app.string.personal_ambient_content');
    case 'personal_ambient_working': return $r('app.string.personal_ambient_working');
    case 'agent_live_preparing_tools': return $r('app.string.agent_live_preparing_tools');
    case 'agent_live_computer': return $r('app.string.agent_live_computer');
    case 'agent_live_phone': return $r('app.string.agent_live_phone');
    case 'agent_live_browser': return $r('app.string.agent_live_browser');
    case 'agent_live_image': return $r('app.string.agent_live_image');
    case 'agent_live_music': return $r('app.string.agent_live_music');
    case 'agent_live_video': return $r('app.string.agent_live_video');
    case 'agent_live_delegate': return $r('app.string.agent_live_delegate');
    case 'agent_live_memory': return $r('app.string.agent_live_memory');
    case 'agent_live_search': return $r('app.string.agent_live_search');
    case 'agent_live_webpage': return $r('app.string.agent_live_webpage');
    case 'agent_live_code': return $r('app.string.agent_live_code');
    case 'agent_live_read': return $r('app.string.agent_live_read');
    case 'agent_live_edit': return $r('app.string.agent_live_edit');
    case 'agent_live_command': return $r('app.string.agent_live_command');
    case 'agent_live_plan': return $r('app.string.agent_live_plan');
    case 'agent_live_tool': return $r('app.string.agent_live_tool');
    case 'agent_live_responding': return $r('app.string.agent_live_responding');
    case 'agent_live_retrying': return $r('app.string.agent_live_retrying');
    default: return $r('app.string.agent_live_thinking');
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
  @Computed get ambientStatus(): XopcPersonalAmbientStatus | undefined {
    return this.staged ? undefined : chatPersonalAmbientStatus(this.row);
  }
  @Computed get agentStatusKey(): string { return chatAgentLiveStatusKey(this.row); }
  @Computed get completedCount(): number { return chatLiveCompletedCount(this.row); }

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
      } else if (this.staged) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            Row({ space: 5 }) {
              ForEach([0, 1, 2], (index: number) => {
                XopcWaitingDot({ dotIndex: index, animate: this.animateDots, dotSize: 6 })
              }, (index: number): string => index.toString())
            }
            Text(liveStatusResource(this.agentStatusKey))
              .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            if (this.completedCount > 0) {
              Text($r('app.string.agent_live_steps_done_sep', this.completedCount))
                .fontSize(13).fontColor(this.colors.secondary).maxLines(1)
            }
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(12).fontColor([this.colors.secondary]).opacity(0.7)
          }.alignItems(VerticalAlign.Center)
        }.id('chat-waiting-dots-' + this.row.id)
          .constraintSize({ minWidth: 72, minHeight: 44 })
          .padding({ left: 14, right: 14, top: 10, bottom: 10 })
          .borderRadius(this.colors.corner(22)).backgroundColor(this.colors.input)
          .accessibilityText(liveStatusResource(this.agentStatusKey))
          .onClick((): void => { this.onShowDetail(this.row); })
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
              Text(liveStatusResource(this.ambientStatus.key))
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.alignItems(VerticalAlign.Center)
          }
        }.id('chat-waiting-dots-' + this.row.id)
          .constraintSize({ minWidth: 72, minHeight: 44 })
          .padding({ left: this.ambientStatus ? 14 : 12, right: this.ambientStatus ? 14 : 12, top: 10, bottom: 10 })
          .justifyContent(FlexAlign.Center).alignItems(VerticalAlign.Center)
          .borderRadius(this.colors.corner(22)).backgroundColor(this.colors.input)
          .accessibilityText(this.ambientStatus ? liveStatusResource(this.ambientStatus.key) : $r('app.string.chat_steps_working'))
      }
    }.id('chat-waiting-' + this.row.id).width('100%').alignItems(HorizontalAlign.Start)
  }
}

@ComponentV2
struct XopcWaitingDot {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param dotIndex: number = 0;
  @Param animate: boolean = true;
  @Param dotSize: number = 7;
  @Local lifted: boolean = false;
  @Monitor('animate') onAnimationChange(): void { this.lifted = this.animate; }
  build() {
    Circle().width(this.dotSize).height(this.dotSize).fill(this.colors.secondary)
      .opacity(this.animate && this.lifted ? 0.85 : 0.4)
      .translate({ y: this.animate && this.lifted ? -3 : 0 })
      .scale({ x: this.animate && this.lifted ? 1.08 : 0.92, y: this.animate && this.lifted ? 1.08 : 0.92 })
      .animation({ duration: this.animate ? 600 : 0, curve: Curve.EaseInOut,
        delay: this.animate ? this.dotIndex * 150 : 0, iterations: this.animate ? -1 : 1, playMode: PlayMode.Alternate })
      .onAppear((): void => { this.lifted = this.animate; })
      .accessibilityLevel('no')
  }
}
