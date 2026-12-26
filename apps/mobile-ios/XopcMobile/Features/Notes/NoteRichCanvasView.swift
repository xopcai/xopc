import SwiftUI
import UIKit

/// Native WYSIWYG block + inline note editor canvas with floating 5-slot accessory capsule,
/// compact Aa formatting half-sheet, contextual table bar, and cursor-accurate block insertion.
struct NoteRichCanvasView: View {
    @Environment(\.mobileTheme) var mobileTheme
    @Environment(\.colorScheme) var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @Binding var title: String
    @Binding var markdown: String
    let configuration: GatewayConfiguration
    let noteID: String?
    let attachments: [NoteAttachment]
    var initialFocusBlock: Int?
    var externalRevision: Int = 0
    var undoTrigger: Int = 0
    var redoTrigger: Int = 0
    var onHistoryChange: (Bool, Bool) -> Void = { _, _ in }
    var onActiveBlockChange: (Int) -> Void = { _ in }
    var onRequestPhoto: () -> Void = {}
    var onRequestScan: () -> Void = {}
    var onRequestVoiceClip: () -> Void = {}
    var onRequestFile: () -> Void = {}
    var onOpenAttachment: (NoteAttachment) -> Void = { _ in }
    var onDismissEditing: () -> Void = {}

    enum FocusField: Hashable {
        case title
        case block(String)
        case tableCell(String, Int, Int) // blockId, row (-1 = header), col
    }

    @State var blocks: [NoteDocBlock] = []
    @State var activeBlockIndex = 0
    @State var lastSerialized = ""
    @State var undoStack: [String] = []
    @State var redoStack: [String] = []
    @State var formatSheetOpen = false
    @State var linkAlertOpen = false
    @State var linkLabelDraft = ""
    @State var linkURLDraft = ""
    @State var pendingBlockFocus: String?
    @FocusState var focusedField: FocusField?

    var activeBlock: NoteDocBlock? {
        blocks.indices.contains(activeBlockIndex) ? blocks[activeBlockIndex] : nil
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        TextField("标题", text: $title, axis: .vertical)
                            .font(.title.bold())
                            .foregroundStyle(mobileTheme.foreground)
                            .focused($focusedField, equals: .title)
                            .submitLabel(.next)
                            .accessibilityIdentifier("note-canvas-title")
                            .onChange(of: title) { _, newValue in
                                if newValue.contains("\n") {
                                    title = newValue.replacingOccurrences(of: "\n", with: "")
                                    focusBlock(at: 0)
                                }
                            }

                        ForEach(Array(blocks.enumerated()), id: \.element.id) { index, block in
                            blockRow(block: block, index: index)
                                .id(block.id)
                        }

                        // Tap canvas bottom whitespace to focus/create trailing paragraph
                        Color.clear
                            .frame(maxWidth: .infinity, minHeight: 140)
                            .contentShape(Rectangle())
                            .onTapGesture {
                                focusOrAppendTrailingParagraph()
                            }
                    }
                    .padding(.horizontal, 20)
                    .padding(.top, 6)
                    .padding(.bottom, 24)
                    .frame(maxWidth: 740, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
                .contentMargins(.top, 0, for: .scrollContent)
                .defaultScrollAnchor(.top)
                .scrollDismissesKeyboard(.interactively)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .onChange(of: focusedField) { _, focus in
                    if focus != nil {
                        pendingBlockFocus = nil
                    }
                    if case let .block(id) = focus, let index = blocks.firstIndex(where: { $0.id == id }) {
                        activeBlockIndex = index
                    }
                }
                .onChange(of: activeBlockIndex) { _, newIndex in
                    onActiveBlockChange(newIndex)
                    if newIndex > 0, blocks.indices.contains(newIndex) {
                        let id = blocks[newIndex].id
                        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                            proxy.scrollTo(id, anchor: .center)
                        }
                    }
                }
            }

            floatingAccessoryCapsule
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(mobileTheme.canvas)
        .sheet(isPresented: $formatSheetOpen) {
            NoteFormatHalfSheet(
                activeBlock: activeBlock,
                onApplyBlockKind: { kind, level in applyBlockStyle(kind: kind, level: level) },
                onToggleInline: { prefix, suffix, placeholder in applyInlineWrap(prefix: prefix, suffix: suffix, placeholder: placeholder) },
                onApplyHighlight: { tone in applyHighlight(tone: tone) },
                onInsertLink: {
                    formatSheetOpen = false
                    linkLabelDraft = ""
                    linkURLDraft = ""
                    linkAlertOpen = true
                },
                onAdjustIndent: { delta in adjustIndent(delta: delta) }
            )
            .presentationDetents([.height(300)])
            .presentationDragIndicator(.visible)
        }
        .alert("插入链接", isPresented: $linkAlertOpen) {
            TextField("显示文字", text: $linkLabelDraft)
            TextField("https://example.com", text: $linkURLDraft)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
            Button("取消", role: .cancel) {}
            Button("插入") { insertLinkIntoActiveBlock() }
        } message: {
            Text("链接将插入到当前段落末尾。")
        }
        .onAppear {
            hydrate(from: markdown, resetHistory: true)
            if let initialFocusBlock, blocks.indices.contains(initialFocusBlock) {
                focusBlock(at: initialFocusBlock)
            } else if title.isEmpty, markdown.isEmpty {
                focusedField = .title
            } else if !blocks.isEmpty {
                focusBlock(at: min(max(0, initialFocusBlock ?? 0), blocks.count - 1))
            }
        }
        .onChange(of: externalRevision) { _, _ in
            if markdown != lastSerialized {
                hydrate(from: markdown, resetHistory: false)
            }
        }
        .onChange(of: markdown) { _, newValue in
            if newValue != lastSerialized {
                hydrate(from: newValue, resetHistory: false)
            }
        }
        .onChange(of: undoTrigger) { _, newValue in
            if newValue > 0 {
                performUndo()
            }
        }
        .onChange(of: redoTrigger) { _, newValue in
            if newValue > 0 {
                performRedo()
            }
        }
    }
}
