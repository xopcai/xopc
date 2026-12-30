import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcHubRow } from './MobileComponents';

interface AutomationIdeaItem {
  id: string;
  category: string;
  title: Resource;
  cadence: Resource;
  summary: Resource;
  prompt: Resource;
  symbol: Resource;
}

interface AutomationIdeaCategory {
  key: string;
  label: Resource;
}

const AUTOMATION_IDEA_CATEGORIES: AutomationIdeaCategory[] = [
  { key: 'all', label: $r('app.string.automation_examples_cat_all') },
  { key: 'briefing', label: $r('app.string.automation_examples_cat_briefing') },
  { key: 'project', label: $r('app.string.automation_examples_cat_project') },
  { key: 'reminder', label: $r('app.string.automation_examples_cat_reminder') },
];

function automationIdeaCatalog(projectScoped: boolean): AutomationIdeaItem[] {
  return [
    {
      id: 'morning',
      category: 'briefing',
      title: $r('app.string.automation_idea_morning'),
      cadence: $r('app.string.automation_idea_morning_cadence'),
      summary: $r('app.string.automation_idea_morning_summary'),
      prompt: $r('app.string.automation_idea_morning_prompt'),
      symbol: $r('sys.symbol.sun_max'),
    },
    {
      id: 'weekly',
      category: 'briefing',
      title: $r('app.string.automation_idea_weekly'),
      cadence: $r('app.string.automation_idea_weekly_cadence'),
      summary: $r('app.string.automation_idea_weekly_summary'),
      prompt: $r('app.string.automation_idea_weekly_prompt'),
      symbol: $r('sys.symbol.doc_text'),
    },
    {
      id: 'project',
      category: 'project',
      title: $r('app.string.automation_idea_project'),
      cadence: $r('app.string.automation_idea_project_cadence'),
      summary: $r('app.string.automation_idea_project_summary'),
      prompt: projectScoped
        ? $r('app.string.automation_idea_current_project_prompt')
        : $r('app.string.automation_idea_project_prompt'),
      symbol: $r('sys.symbol.folder'),
    },
    {
      id: 'reminder',
      category: 'reminder',
      title: $r('app.string.automation_idea_reminder'),
      cadence: $r('app.string.automation_idea_reminder_cadence'),
      summary: $r('app.string.automation_idea_reminder_summary'),
      prompt: $r('app.string.automation_idea_reminder_prompt'),
      symbol: $r('sys.symbol.bell'),
    },
    {
      id: 'health',
      category: 'project',
      title: $r('app.string.automation_idea_health'),
      cadence: $r('app.string.automation_idea_health_cadence'),
      summary: $r('app.string.automation_idea_health_summary'),
      prompt: $r('app.string.automation_idea_health_prompt'),
      symbol: $r('sys.symbol.checkmark_shield_fill'),
    },
    {
      id: 'evening',
      category: 'briefing',
      title: $r('app.string.automation_idea_evening'),
      cadence: $r('app.string.automation_idea_evening_cadence'),
      summary: $r('app.string.automation_idea_evening_summary'),
      prompt: $r('app.string.automation_idea_evening_prompt'),
      symbol: $r('sys.symbol.clock'),
    },
  ];
}

@ComponentV2
export struct XopcAutomationIdeas {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param projectScoped: boolean = false;
  @Param showHeading: boolean = true;
  @Event onChoose: (prompt: string) => void = (_prompt: string): void => {};

  @Builder
  idea(id: string, title: Resource, summary: Resource, prompt: Resource, symbol: Resource) {
    XopcHubRow({
      heading: title,
      summary,
      symbol,
      compact: true,
      onOpen: (): void => {
        const text = this.getUIContext().getHostContext()?.resourceManager.getStringSync(prompt.id);
        if (text) this.onChoose(text);
      },
    }).id('automation-idea-' + id)
  }

  build() {
    Column({ space: 8 }) {
      if (this.showHeading) {
        Text($r('app.string.automation_ideas_title')).fontSize(13).fontWeight(FontWeight.Medium)
          .fontColor(this.colors.secondary).width('100%').padding({ left: 8, right: 8 })
      }
      this.idea('morning', $r('app.string.automation_idea_morning'), $r('app.string.automation_idea_morning_summary'),
        $r('app.string.automation_idea_morning_prompt'), $r('sys.symbol.sun_max'))
      this.idea('weekly', $r('app.string.automation_idea_weekly'), $r('app.string.automation_idea_weekly_summary'),
        $r('app.string.automation_idea_weekly_prompt'), $r('sys.symbol.doc_text'))
      this.idea('project', $r('app.string.automation_idea_project'), $r('app.string.automation_idea_project_summary'),
        this.projectScoped ? $r('app.string.automation_idea_current_project_prompt') : $r('app.string.automation_idea_project_prompt'),
        $r('sys.symbol.folder'))
      this.idea('reminder', $r('app.string.automation_idea_reminder'), $r('app.string.automation_idea_reminder_summary'),
        $r('app.string.automation_idea_reminder_prompt'), $r('sys.symbol.bell'))
    }.id('automation-ideas').width('100%').alignItems(HorizontalAlign.Start)
  }
}

@ComponentV2
export struct XopcAutomationExamplesSheet {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param projectScoped: boolean = false;
  @Event onChoose: (prompt: string) => void = (_prompt: string): void => {};
  @Event onCreateCustom: () => void = (): void => {};
  @Local selectedCategory: string = 'all';

  private filteredIdeas(): AutomationIdeaItem[] {
    return automationIdeaCatalog(this.projectScoped).filter((item: AutomationIdeaItem): boolean =>
      this.selectedCategory === 'all' || item.category === this.selectedCategory);
  }

  private resolvePrompt(prompt: Resource): string {
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(prompt.id) ?? '';
  }

  build() {
    Column() {
      Column({ space: 4 }) {
        Text($r('app.string.automation_ideas_title'))
          .fontSize(18).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
        Text($r('app.string.automation_examples_subtitle'))
          .fontSize(13).fontColor(this.colors.secondary)
      }.width('100%').alignItems(HorizontalAlign.Start)
        .padding({ left: 20, right: 20, top: 8, bottom: 12 })

      Scroll() {
        Row({ space: 8 }) {
          ForEach(AUTOMATION_IDEA_CATEGORIES, (cat: AutomationIdeaCategory) => {
            Button({ type: ButtonType.Normal }) {
              Text(cat.label)
                .fontSize(13).fontWeight(FontWeight.Medium)
                .fontColor(this.selectedCategory === cat.key ? this.colors.accent : this.colors.secondary)
                .maxLines(1)
            }.id('automation-examples-cat-' + cat.key)
              .height(32).padding({ left: 13, right: 13 }).borderRadius(16)
              .backgroundColor(this.selectedCategory === cat.key ? this.colors.accentSoft : this.colors.input)
              .accessibilitySelected(this.selectedCategory === cat.key)
              .onClick((): void => { this.selectedCategory = cat.key; })
          }, (cat: AutomationIdeaCategory): string => cat.key)
        }.padding({ left: 20, right: 20 })
      }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
        .width('100%').margin({ bottom: 12 })

      List({ space: 8 }) {
        ForEach(this.filteredIdeas(), (item: AutomationIdeaItem) => {
          ListItem() {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 12 }) {
                Row() {
                  SymbolGlyph(item.symbol).fontSize(19).fontColor([this.colors.accent]).accessibilityLevel('no')
                }.width(40).height(40).justifyContent(FlexAlign.Center)
                  .borderRadius(this.colors.corner(12)).backgroundColor(this.colors.panel)
                Column({ space: 4 }) {
                  Row({ space: 6 }) {
                    Text(item.title)
                      .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)
                    Text(item.cadence)
                      .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                      .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                      .borderRadius(10).backgroundColor(this.colors.input)
                      .maxLines(1).flexShrink(0)
                  }.width('100%').alignItems(VerticalAlign.Center)
                  Text(item.summary)
                    .fontSize(13).lineHeight(18).fontColor(this.colors.secondary)
                    .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                Row() {
                  SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([this.colors.accent])
                    .accessibilityLevel('no')
                }.width(28).height(28).justifyContent(FlexAlign.Center)
                  .borderRadius(14).backgroundColor(this.colors.accentSoft)
              }.width('100%').padding({ left: 13, right: 13, top: 12, bottom: 12 }).alignItems(VerticalAlign.Center)
            }.id('automation-idea-' + item.id).width('100%').padding(0)
              .backgroundColor(this.colors.surface)
              .borderRadius(this.colors.corner(16)).clipShape(this.colors.cornerClip(16))
              .clickEffect(xopcClickEffect())
              .onClick((): void => {
                const prompt = this.resolvePrompt(item.prompt);
                if (prompt) this.onChoose(prompt);
              })
          }
        }, (item: AutomationIdeaItem): string => item.id)
      }.id('automation-examples-list').layoutWeight(1).width('100%')
        .padding({ left: 16, right: 16, bottom: 8 }).scrollBar(BarState.Off)

      Row() {
        Text($r('app.string.automation_examples_footer_hint'))
          .fontSize(12).fontColor(this.colors.secondary)
        Blank().layoutWeight(1)
        Button({ type: ButtonType.Normal }) {
          Row({ space: 4 }) {
            Text($r('app.string.automation_examples_custom_cta'))
              .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(12).fontColor([this.colors.accent])
              .accessibilityLevel('no')
          }.alignItems(VerticalAlign.Center)
        }.id('automation-examples-custom').height(36).padding({ left: 8, right: 4 })
          .backgroundColor(Color.Transparent)
          .onClick((): void => { this.onCreateCustom(); })
      }.width('100%').padding({ left: 20, right: 16, top: 10, bottom: 16 }).alignItems(VerticalAlign.Center)
        .backgroundColor(this.colors.grouped)
    }.id('automation-examples-sheet').width('100%').height('100%')
      .backgroundColor(this.colors.panel)
  }
}
