import {
  XOPC_DISABLED_OPACITY,
  XOPC_ICON_CHEVRON,
  XOPC_RADIUS_MD,
  XOPC_RADIUS_SM,
  XOPC_SHEET_PADDING_X,
} from '../common/designTokens';
import { xopcClickEffect, xopcPagerAnimated, xopcPagerDuration } from '../common/motionTokens';
import { XopcPagerProgress, XopcSegmentedTabs } from './SegmentedTabs';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { XopcChatContextViewModel } from '../viewmodel/chatContextViewModel';
import { XopcContextRef, XopcContextSource, XopcHostDirectory, XopcReferenceItem } from '../model/chat';
import { XopcProject } from '../model/workspace';
import {
  XopcButton,
  XopcEmptyHint,
  XopcErrorState,
  XopcInlineBanner,
  XopcListSkeleton,
  XopcSheetHeader,
} from './MobileComponents';

@ComponentV2
struct XopcContextCardRow {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param heading: ResourceStr = '';
  @Param summary: ResourceStr = '';
  @Param symbol: Resource = $r('sys.symbol.doc');
  @Param navigable: boolean = true;
  @Param selected: boolean = false;
  @Param clickable: boolean = true;
  @Param cardEnabled: boolean = true;
  @Event onOpen: () => void = (): void => {};

  private surfaceFill(): Resource {
    if (this.selected) return this.colors.accentSoft;
    return this.colors.light ? this.colors.grouped : this.colors.input;
  }

  private iconTint(): Resource {
    return this.selected ? this.colors.accent : this.colors.secondary;
  }

  private interactive(): boolean {
    return this.cardEnabled && this.clickable;
  }

  build() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        Stack() {
          SymbolGlyph(this.symbol).fontSize(17).fontColor([this.iconTint()])
        }
          .width(34)
          .height(34)
          .borderRadius(this.colors.corner(10))
          .backgroundColor(this.colors.panel)
        Column({ space: 2 }) {
          Text(this.heading)
            .fontSize(15)
            .lineHeight(21)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.summary !== '') {
            Text(this.summary)
              .fontSize(12)
              .lineHeight(17)
              .fontColor(this.colors.secondary)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (this.selected) {
          SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent]).accessibilityLevel('no')
        } else if (this.navigable) {
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(XOPC_ICON_CHEVRON)
            .fontColor([this.colors.tertiary]).accessibilityLevel('no')
        }
      }
        .width('100%')
        .constraintSize({ minHeight: 56 })
        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
        .alignItems(VerticalAlign.Center)
    }
      .width('100%')
      .padding(0)
      .backgroundColor(this.surfaceFill())
      .borderRadius(this.colors.corner(XOPC_RADIUS_MD))
      .clipShape(this.colors.cornerClip(XOPC_RADIUS_MD))
      .enabled(this.cardEnabled)
      .opacity(this.cardEnabled ? 1 : XOPC_DISABLED_OPACITY)
      .hoverEffect(this.interactive() ? HoverEffect.Auto : HoverEffect.None)
      .clickEffect(this.interactive() ? xopcClickEffect() : null)
      .onClick((): void => { if (this.interactive()) this.onOpen(); })
  }
}

@ComponentV2
export struct XopcChatContext {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param model: XopcChatContextViewModel = new XopcChatContextViewModel();
  @Param initialMode: string = 'context';
  @Param initialReferenceKind: string = 'note';
  @Param refs: XopcContextRef[] = [];
  @Event onMode: (mode: string) => void = (_mode: string): void => {};
  @Event onScope: (project: string | null, mode?: string) => void = (_project: string | null, _mode?: string): void => {};
  @Event onReference: (item: XopcReferenceItem) => void = (_item: XopcReferenceItem): void => {};
  @Event onClose: () => void = (): void => {};
  @Event onRetry: () => void = (): void => {};
  @Local mode: string = 'context';
  @Local kind: string = 'note';
  @Local search: string = '';
  @Local path: string = '';
  private searchTimer: number = -1;
  private readonly referenceKinds: string[] = ['note', 'task', 'file'];
  private referencePager: SwiperController = new SwiperController();
  private pagerProgress: XopcPagerProgress = new XopcPagerProgress();

  private referenceKindIndex(kind: string = this.kind): number {
    return Math.max(0, this.referenceKinds.indexOf(kind));
  }

  aboutToAppear(): void {
    this.kind = this.initialReferenceKind;
    this.choose(this.initialMode);
  }

  aboutToDisappear(): void {
    clearTimeout(this.searchTimer);
  }

  private choose(mode: string): void {
    this.mode = mode;
    this.onMode(mode);
    if (mode === 'context') {
      if (this.model.summary) this.model.error = '';
      return;
    }
    if (mode === 'project' || mode === 'environment') void this.model.choices(mode);
    else if (mode === 'directory') void this.model.browse(this.model.config?.effectiveWorkspacePath || '');
    else if (mode === 'references') void this.model.searchReferences(this.kind, this.search, this.path);
  }

  private selectKind(kind: string, syncPager: boolean = true): void {
    const previous = this.referenceKindIndex();
    const target = this.referenceKinds.indexOf(kind);
    clearTimeout(this.searchTimer);
    this.kind = kind;
    this.search = '';
    this.path = '';
    void this.model.searchReferences(kind, '', '');
    if (syncPager && target >= 0 && target !== previous) {
      this.referencePager.changeIndex(target, xopcPagerAnimated(this.layout.reduceMotion, target - previous));
    }
  }

  private selectScope(projectId: string | null, mode?: string): void {
    if ((this.model.summary?.work.project?.id || null) === projectId
      && (mode === undefined || this.model.summary?.environment?.kind === mode)) {
      this.onClose();
      return;
    }
    this.onScope(projectId, mode);
  }

  private canGoBack(): boolean {
    return this.initialMode === 'context' && this.mode !== 'context';
  }

  private canChangeDirectory(): boolean {
    return !!this.model.summary
      && !this.model.summary.work.project
      && !this.model.summary.work.task
      && !!this.model.config
      && !this.model.config.workingDirectoryLocked;
  }

  private sheetHeading(): ResourceStr {
    if (this.mode === 'project') return $r('app.string.chat_project');
    if (this.mode === 'environment') return $r('app.string.chat_environment');
    if (this.mode === 'directory') return $r('app.string.chat_change_directory');
    if (this.mode === 'references') return $r('app.string.chat_add_reference');
    return $r('app.string.chat_context');
  }

  private sourceSymbol(source: XopcContextSource): Resource {
    if (source.kind === 'task') return $r('sys.symbol.checkmark_circle');
    if (source.kind === 'note') return $r('sys.symbol.doc_text');
    return $r('sys.symbol.doc');
  }

  private referenceSymbol(item: XopcReferenceItem): Resource {
    if (item.kind === 'task') return $r('sys.symbol.checkmark_circle');
    if (item.directory) return $r('sys.symbol.folder');
    if (item.kind === 'note') return $r('sys.symbol.doc_text');
    return $r('sys.symbol.doc');
  }

  private isReferenceSelected(item: XopcReferenceItem): boolean {
    return this.refs.some((ref: XopcContextRef): boolean => ref.kind === item.kind && ref.sourceId === item.id);
  }

  private environmentSummary(): string {
    const environment = this.model.summary?.environment;
    if (!environment) return '';
    return environment.branch ? environment.rootPath + ' · ' + environment.branch : environment.rootPath;
  }

  private retryCurrentMode(): void {
    if (this.mode === 'context') this.onRetry();
    else this.choose(this.mode);
  }

  build() {
    Column() {
      XopcSheetHeader({
        heading: this.sheetHeading(),
        showBack: this.canGoBack(),
        onBack: (): void => { this.choose('context'); },
        onClose: (): void => { this.onClose(); },
      })

      Column({ space: 10 }) {
        if (this.mode === 'context') {
          Text($r('app.string.chat_context_hint'))
            .width('100%')
            .fontSize(12)
            .lineHeight(18)
            .fontColor(this.colors.secondary)
        }

        if (this.mode === 'references') {
          XopcSegmentedTabs({
            options: [
              { key: 'note', label: $r('app.string.notes'), testId: 'assistant-reference-tab-note' },
              { key: 'task', label: $r('app.string.tasks'), testId: 'assistant-reference-tab-task' },
              { key: 'file', label: $r('app.string.files'), testId: 'assistant-reference-tab-file' },
            ],
            selectedKey: this.kind,
            pagerProgress: this.pagerProgress,
            swipeToSelect: true,
            onSelect: (key: string): void => { this.selectKind(key); },
          })

          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(17).fontColor([this.colors.secondary])
            TextInput({ text: this.search, placeholder: $r('app.string.search') })
              .layoutWeight(1)
              .height(44)
              .padding(0)
              .fontSize(14)
              .backgroundColor(Color.Transparent)
              .fontColor(this.colors.foreground)
              .placeholderColor(this.colors.tertiary)
              .onChange((value: string): void => {
                this.search = value;
                clearTimeout(this.searchTimer);
                this.searchTimer = setTimeout((): void => {
                  void this.model.searchReferences(this.kind, value, this.path);
                }, 250);
              })
          }
            .width('100%')
            .height(44)
            .padding({ left: 14, right: 14 })
            .backgroundColor(this.colors.input)
            .borderRadius(this.colors.corner(22))
            .alignItems(VerticalAlign.Center)

          if (this.kind === 'file' && this.path) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(14).fontColor([this.colors.accent])
                Text(this.path)
                  .fontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.accent)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1)
              }.width('100%').alignItems(VerticalAlign.Center)
            }
              .width('100%')
              .height(38)
              .padding({ left: 12, right: 12 })
              .backgroundColor(this.colors.accentSoft)
              .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
              .clipShape(this.colors.cornerClip(XOPC_RADIUS_SM))
              .clickEffect(xopcClickEffect())
              .onClick((): void => {
                const parts = this.path.split('/');
                parts.pop();
                this.path = parts.join('/');
                this.search = '';
                void this.model.searchReferences(this.kind, '', this.path);
              })
          }

          if (this.refs.length >= 5 && this.kind !== 'file') {
            XopcInlineBanner({ message: $r('app.string.chat_ref_limit'), tone: 'info' })
          }
        }

        if (this.mode === 'references') {
          Swiper(this.referencePager) {
            ForEach(this.referenceKinds, (pageKind: string) => {
              Column() {
                if (pageKind !== this.kind || this.model.loading) {
                  XopcListSkeleton()
                } else if (this.model.error) {
                  Column() {
                    XopcErrorState({
                      error: this.model.error,
                      context: 'collection',
                      compact: true,
                      actionLabel: $r('app.string.refresh'),
                      onAction: (): void => { this.retryCurrentMode(); },
                    })
                  }.layoutWeight(1).width('100%').justifyContent(FlexAlign.Center)
                } else {
                  List({ space: 8 }) {
                    if (!this.model.references.length) {
                      ListItem() {
                        XopcEmptyHint({ message: $r('app.string.ms_no_match'), centered: true })
                      }
                    } else {
                      ForEach(this.model.references, (item: XopcReferenceItem) => {
                        ListItem() {
                          XopcContextCardRow({
                            heading: item.title || $r('app.string.untitled'),
                            summary: item.description,
                            symbol: this.referenceSymbol(item),
                            navigable: !!item.directory,
                            selected: this.isReferenceSelected(item),
                            cardEnabled: !this.model.loading
                              && !this.isReferenceSelected(item)
                              && (item.kind === 'file' || this.refs.length < 5),
                            onOpen: (): void => {
                              if (item.directory) {
                                this.path = item.relativePath || '';
                                this.search = '';
                                void this.model.searchReferences('file', '', this.path);
                              } else {
                                this.onReference(item);
                              }
                            },
                          })
                        }
                      }, (item: XopcReferenceItem): string => item.kind + ':' + item.id)
                    }
                  }.height('100%').width('100%').scrollBar(BarState.Off)
                }
              }.width('100%').height('100%')
                .accessibilityLevel(pageKind === this.kind ? 'auto' : 'no-hide-descendants')
            }, (pageKind: string): string => pageKind)
          }.id('assistant-reference-pager').index(this.referenceKindIndex())
            .loop(false).indicator(false).cachedCount(1)
            .duration(xopcPagerDuration(this.layout.reduceMotion))
            .onContentDidScroll((_selected: number, index: number, position: number, length: number): void => {
              this.pagerProgress.update(index, position, length);
            })
            .onAnimationEnd((): void => { this.pagerProgress.reset(); })
            .onChange((index: number): void => {
              const next = this.referenceKinds[index];
              if (next && next !== this.kind) this.selectKind(next, false);
            })
            .layoutWeight(1).width('100%').clip(true)
        } else if (this.model.loading) {
          Column() {
            XopcListSkeleton()
          }.layoutWeight(1).width('100%')
        } else if (this.model.error) {
          Column() {
            XopcErrorState({
              error: this.model.error,
              context: 'collection',
              compact: true,
              actionLabel: $r('app.string.refresh'),
              onAction: (): void => { this.retryCurrentMode(); },
            })
          }.layoutWeight(1).width('100%').justifyContent(FlexAlign.Center)
        } else {
          List({ space: 8 }) {
            if (this.mode === 'project') {
              ListItem() {
                XopcContextCardRow({
                  heading: $r('app.string.chat_no_project'),
                  symbol: $r('sys.symbol.folder'),
                  navigable: false,
                  selected: !this.model.summary?.work.project,
                  onOpen: (): void => { this.selectScope(null); },
                })
              }
              ForEach(this.model.projects, (project: XopcProject) => {
                ListItem() {
                  XopcContextCardRow({
                    heading: project.name,
                    summary: project.description || project.workspaceRoot || '',
                    symbol: $r('sys.symbol.folder'),
                    navigable: false,
                    selected: this.model.summary?.work.project?.id === project.id,
                    onOpen: (): void => { this.selectScope(project.id); },
                  })
                }
              }, (project: XopcProject): string => project.id)
            } else if (this.mode === 'environment') {
              ListItem() {
                XopcContextCardRow({
                  heading: 'Local',
                  symbol: $r('sys.symbol.desktop'),
                  navigable: false,
                  selected: this.model.summary?.environment?.kind === 'local_checkout',
                  cardEnabled: !this.model.loading && !!this.model.environment?.localAvailable,
                  onOpen: (): void => {
                    if (this.model.summary?.work.project) {
                      this.selectScope(this.model.summary.work.project.id, 'local_checkout');
                    }
                  },
                })
              }
              ListItem() {
                XopcContextCardRow({
                  heading: 'Worktree',
                  summary: this.model.environment?.worktreeUnavailableReason || '',
                  symbol: $r('sys.symbol.code'),
                  navigable: false,
                  selected: this.model.summary?.environment?.kind === 'managed_worktree',
                  cardEnabled: !this.model.loading && !!this.model.environment && !this.model.environment.worktreeUnavailableReason,
                  onOpen: (): void => {
                    if (this.model.summary?.work.project) {
                      this.selectScope(this.model.summary.work.project.id, 'managed_worktree');
                    }
                  },
                })
              }
            } else if (this.mode === 'directory') {
              if (this.model.config?.workingDirectoryLocked) {
                ListItem() {
                  XopcContextCardRow({
                    heading: $r('app.string.chat_directory_locked'),
                    symbol: $r('sys.symbol.lock'),
                    navigable: false,
                    clickable: false,
                  })
                }
              } else if (this.model.directories) {
                ListItem() {
                  Row({ space: 8 }) {
                    SymbolGlyph($r('sys.symbol.folder')).fontSize(15).fontColor([this.colors.secondary])
                    Text(this.model.directories.currentPath)
                      .fontSize(12)
                      .lineHeight(17)
                      .fontColor(this.colors.secondary)
                      .layoutWeight(1)
                      .maxLines(3)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                  }
                    .width('100%')
                    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                    .backgroundColor(this.colors.light ? this.colors.grouped : this.colors.input)
                    .borderRadius(this.colors.corner(XOPC_RADIUS_SM))
                }
                if (this.model.directories.parentPath !== null && this.model.directories.parentPath !== undefined) {
                  ListItem() {
                    XopcContextCardRow({
                      heading: $r('app.string.chat_parent_directory'),
                      summary: this.model.directories.parentPath,
                      symbol: $r('sys.symbol.arrow_up'),
                      onOpen: (): void => { void this.model.browse(this.model.directories?.parentPath || ''); },
                    })
                  }
                }
                ForEach(
                  this.model.directories.entries.filter((item: XopcHostDirectory): boolean => item.isDirectory),
                  (item: XopcHostDirectory) => {
                    ListItem() {
                      XopcContextCardRow({
                        heading: item.name,
                        symbol: $r('sys.symbol.folder'),
                        onOpen: (): void => { void this.model.browse(item.absolutePath); },
                      })
                    }
                  },
                  (item: XopcHostDirectory): string => item.absolutePath,
                )
              }
            } else if (this.model.summary) {
              ListItem() {
                XopcContextCardRow({
                  heading: this.model.summary.work.project?.title || $r('app.string.chat_no_project'),
                  summary: this.model.summary.work.task?.title || '',
                  symbol: $r('sys.symbol.folder'),
                  onOpen: (): void => { this.choose('project'); },
                })
              }
              if (this.model.summary.environment) {
                ListItem() {
                  XopcContextCardRow({
                    heading: this.model.summary.environment.kind === 'managed_worktree' ? 'Worktree' : 'Local',
                    summary: this.environmentSummary(),
                    symbol: this.model.summary.environment.kind === 'managed_worktree'
                      ? $r('sys.symbol.code') : $r('sys.symbol.desktop'),
                    onOpen: (): void => { this.choose(this.model.summary?.work.project ? 'environment' : 'directory'); },
                  })
                }
              }
              if (this.model.summary.sources.length || this.model.summary.sourcesHasMore) {
                ListItem() {
                  Text($r('app.string.chat_linked_sources'))
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.secondary)
                    .width('100%')
                    .padding({ top: 6, bottom: 2 })
                }
                ForEach(this.model.summary.sources, (source: XopcContextSource) => {
                  ListItem() {
                    XopcContextCardRow({
                      heading: source.title || $r('app.string.untitled'),
                      summary: source.unavailable ? $r('app.string.chat_source_unavailable') : '',
                      symbol: this.sourceSymbol(source),
                      navigable: false,
                      clickable: false,
                    })
                  }
                }, (source: XopcContextSource): string => source.id)
                if (this.model.summary.sourcesHasMore) {
                  ListItem() {
                    Text($r('app.string.chat_more_sources'))
                      .fontSize(12)
                      .fontColor(this.colors.tertiary)
                      .width('100%')
                      .padding({ top: 2 })
                  }
                }
              }
            }
          }
            .layoutWeight(1)
            .width('100%')
            .scrollBar(BarState.Off)
        }

        if (this.mode === 'context' && this.model.summary && !this.model.loading && !this.model.error) {
          if (this.canChangeDirectory()) {
            Row({ space: 10 }) {
              Column() {
                XopcButton({
                  label: $r('app.string.chat_change_directory'),
                  variant: 'secondary',
                  buttonSize: 'md',
                  icon: $r('sys.symbol.folder'),
                  fullWidth: true,
                  onAction: (): void => { this.choose('directory'); },
                })
              }.layoutWeight(1)
              Column() {
                XopcButton({
                  label: $r('app.string.chat_add_reference'),
                  variant: 'tonal',
                  buttonSize: 'md',
                  icon: $r('sys.symbol.plus'),
                  fullWidth: true,
                  onAction: (): void => { this.choose('references'); },
                })
              }.layoutWeight(1)
            }.width('100%').padding({ top: 4 })
          } else {
            Column() {
              XopcButton({
                label: $r('app.string.chat_add_reference'),
                variant: 'tonal',
                buttonSize: 'md',
                icon: $r('sys.symbol.plus'),
                fullWidth: true,
                onAction: (): void => { this.choose('references'); },
              })
            }.width('100%').padding({ top: 4 })
          }
        }

        if (this.mode === 'directory' && this.model.directories?.currentPath && !this.model.config?.workingDirectoryLocked) {
          Column() {
            XopcButton({
              label: $r('app.string.chat_use_directory'),
              variant: 'primary',
              buttonSize: 'lg',
              fullWidth: true,
              loading: this.model.loading,
              onAction: async (): Promise<void> => {
                if (await this.model.setDirectory()) {
                  this.choose('context');
                }
              },
            })
          }.width('100%').padding({ top: 4 })
        }
      }
        .width('100%')
        .layoutWeight(1)
        .padding({ left: XOPC_SHEET_PADDING_X, right: XOPC_SHEET_PADDING_X, bottom: 20 })
    }
      .width('100%')
      .height('100%')
      .backgroundColor(this.colors.panel)
  }
}
