import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';

interface AutomationStarterItem {
  id: string;
  title: Resource;
  prompt: Resource;
  symbol: Resource;
}

function automationStarterCatalog(projectScoped: boolean): AutomationStarterItem[] {
  return [
    {
      id: 'morning',
      title: $r('app.string.automation_idea_morning'),
      prompt: $r('app.string.automation_idea_morning_prompt'),
      symbol: $r('sys.symbol.sun_max'),
    },
    {
      id: 'weekly',
      title: $r('app.string.automation_idea_weekly'),
      prompt: $r('app.string.automation_idea_weekly_prompt'),
      symbol: $r('sys.symbol.doc_text'),
    },
    {
      id: 'project',
      title: $r('app.string.automation_idea_project'),
      prompt: projectScoped
        ? $r('app.string.automation_idea_current_project_prompt')
        : $r('app.string.automation_idea_project_prompt'),
      symbol: $r('sys.symbol.folder'),
    },
    {
      id: 'reminder',
      title: $r('app.string.automation_idea_reminder'),
      prompt: $r('app.string.automation_idea_reminder_prompt'),
      symbol: $r('sys.symbol.bell'),
    },
  ];
}

@ComponentV2
export struct XopcAutomationStarters {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param projectScoped: boolean = false;
  @Param showHeading: boolean = true;
  @Event onChoose: (prompt: string) => void = (_prompt: string): void => {};

  private resolvePrompt(prompt: Resource): string {
    try {
      return this.getUIContext().getHostContext()?.resourceManager.getStringSync(prompt.id) ?? '';
    } catch (_err) {
      return '';
    }
  }

  build() {
    Column({ space: 9 }) {
      if (this.showHeading) {
        Text($r('app.string.automation_ideas_title'))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.tertiary)
          .width('100%')
          .padding({ left: 2, right: 2 })
      }
      ForEach(automationStarterCatalog(this.projectScoped), (item: AutomationStarterItem) => {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 10 }) {
            SymbolGlyph(item.symbol)
              .fontSize(17)
              .fontColor([this.colors.secondary])
              .accessibilityLevel('no')
            Text(item.title)
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
              .textAlign(TextAlign.Start)
            SymbolGlyph($r('sys.symbol.plus'))
              .fontSize(16)
              .fontColor([this.colors.tertiary])
              .accessibilityLevel('no')
          }
            .width('100%')
            .padding({ left: 15, right: 15, top: 13, bottom: 13 })
            .alignItems(VerticalAlign.Center)
        }
          .id('automation-starter-' + item.id)
          .width('100%')
          .padding(0)
          .backgroundColor(Color.Transparent)
          .border({ width: 1.2, color: this.colors.border, style: BorderStyle.Dashed })
          .borderRadius(this.colors.corner(16))
          .clipShape(this.colors.cornerClip(16))
          .clickEffect(xopcClickEffect())
          .onClick((): void => {
            const prompt = this.resolvePrompt(item.prompt);
            if (prompt) this.onChoose(prompt);
          })
      }, (item: AutomationStarterItem): string => item.id)
    }
      .id('automation-starters')
      .width('100%')
      .alignItems(HorizontalAlign.Start)
  }
}
