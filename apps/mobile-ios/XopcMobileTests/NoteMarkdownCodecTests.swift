import Foundation
import Testing
@testable import XopcMobile

struct NoteMarkdownCodecTests {
    @Test func roundTripsHeadingsListsChecklistsAndQuotes() {
        let source = """
        # 项目周报

        ## 本周完成

        ### 细节整理

        - 第一项
          - 嵌套子项
        1. 有序一项
        2. 有序二项
        - [ ] 未完成任务
          - [x] 已完成子任务

        > 这是一段引用
        > 第二行引用
        """

        let blocks = NoteMarkdownCodec.parseNoteDocument(source)
        #expect(blocks.count == 10)
        #expect(blocks[0].kind == .heading && blocks[0].level == 1 && blocks[0].text == "项目周报")
        #expect(blocks[1].kind == .heading && blocks[1].level == 2 && blocks[1].text == "本周完成")
        #expect(blocks[2].kind == .heading && blocks[2].level == 3 && blocks[2].text == "细节整理")
        #expect(blocks[3].kind == .bullet && blocks[3].level == 0 && blocks[3].text == "第一项")
        #expect(blocks[4].kind == .bullet && blocks[4].level == 1 && blocks[4].text == "嵌套子项")
        #expect(blocks[5].kind == .numbered && blocks[5].order == 1 && blocks[5].text == "有序一项")
        #expect(blocks[6].kind == .numbered && blocks[6].order == 2 && blocks[6].text == "有序二项")
        #expect(blocks[7].kind == .todo && blocks[7].level == 0 && blocks[7].checked == false && blocks[7].text == "未完成任务")
        #expect(blocks[8].kind == .todo && blocks[8].level == 1 && blocks[8].checked == true && blocks[8].text == "已完成子任务")
        #expect(blocks[9].kind == .quote && blocks[9].text == "这是一段引用\n第二行引用")

        let serialized = NoteMarkdownCodec.serializeNoteDocument(blocks)
        #expect(serialized == source)
    }

    @Test func parsesAndSerializesFiveToneHighlightsAndInlineFormatting() {
        let line = "普通 **粗体** *斜体* ~~删除~~ `code` [官网](https://example.com) ==默认暖黄== =={mint}薄荷== =={blue}浅蓝== =={purple}柔紫== =={coral}珊瑚=="
        let runs = NoteMarkdownCodec.parseInlineRuns(line)

        #expect(runs.contains(where: { $0.text == "粗体" && $0.bold }))
        #expect(runs.contains(where: { $0.text == "斜体" && $0.italic }))
        #expect(runs.contains(where: { $0.text == "删除" && $0.strike }))
        #expect(runs.contains(where: { $0.text == "code" && $0.code }))
        #expect(runs.contains(where: { $0.text == "官网" && $0.href == "https://example.com" }))
        #expect(runs.contains(where: { $0.text == "默认暖黄" && $0.highlight == .amber }))
        #expect(runs.contains(where: { $0.text == "薄荷" && $0.highlight == .mint }))
        #expect(runs.contains(where: { $0.text == "浅蓝" && $0.highlight == .blue }))
        #expect(runs.contains(where: { $0.text == "柔紫" && $0.highlight == .purple }))
        #expect(runs.contains(where: { $0.text == "珊瑚" && $0.highlight == .coral }))

        let reserialized = NoteMarkdownCodec.serializeInlineRuns(runs)
        #expect(reserialized == line)
    }

    @Test func roundTripsCalloutBlocksForAllSupportedKinds() {
        let source = """
        > [!NOTE]
        > 普通提示内容

        > [!TIP]
        > 实用技巧

        > [!IMPORTANT]
        > 重要说明

        > [!WARNING]
        > 风险注意

        > [!CAUTION]
        > 高危警示
        """

        let blocks = NoteMarkdownCodec.parseNoteDocument(source)
        #expect(blocks.count == 5)
        #expect(blocks.map(\.kind) == Array(repeating: .callout, count: 5))
        #expect(blocks.map(\.calloutKind) == [.note, .tip, .important, .warning, .caution])
        #expect(NoteMarkdownCodec.serializeNoteDocument(blocks) == source)
    }

    @Test func roundTripsTablesCodeBlocksAndDividers() {
        let source = """
        | 名称 | 数量 | 备注 |
        | --- | :---: | ---: |
        | A\\|B | 12 | `x|y` |
        | C | 34 | 完成 |

        ---

        ```swift
        let count = 42
        print(count)
        ```
        """

        let blocks = NoteMarkdownCodec.parseNoteDocument(source)
        #expect(blocks.count == 3)

        #expect(blocks[0].kind == .table)
        #expect(blocks[0].headers == ["名称", "数量", "备注"])
        #expect(blocks[0].alignments == [.left, .center, .right])
        #expect(blocks[0].rows == [["A|B", "12", "`x|y`"], ["C", "34", "完成"]])

        #expect(blocks[1].kind == .divider)

        #expect(blocks[2].kind == .code)
        #expect(blocks[2].language == "swift")
        #expect(blocks[2].text == "let count = 42\nprint(count)")

        #expect(NoteMarkdownCodec.serializeNoteDocument(blocks) == source)
    }

    @Test func roundTripsCompactThumbImagesAndInlineAttachmentCapsules() {
        let source = """
        ![架构图](xopc-attachment://notes/note-1/att-img-1)

        ![白板快照|thumb](xopc-attachment://notes/note-1/att-img-2)

        [会议录音.m4a](xopc-attachment://notes/note-1/att-audio-1)
        """

        let blocks = NoteMarkdownCodec.parseNoteDocument(source)
        #expect(blocks.count == 3)
        #expect(blocks[0].kind == .image && blocks[0].alt == "架构图" && !blocks[0].compactImage)
        #expect(blocks[1].kind == .image && blocks[1].alt == "白板快照" && blocks[1].compactImage)
        #expect(blocks[2].kind == .attachment && blocks[2].alt == "会议录音.m4a")
        #expect(NoteMarkdownCodec.noteAttachmentID(from: blocks[2].href) == "att-audio-1")
        #expect(NoteMarkdownCodec.serializeNoteDocument(blocks) == source)
    }

    @Test func togglesMarkdownTasksWhileSkippingFencedCodeBlocks() {
        let source = """
        - [ ] 第一项
        ```markdown
        - [ ] 代码块里的假待办
        ```
        - [x] 第二项
          - [ ] 第三项
        """

        let toggledFirst = NoteMarkdownCodec.toggleMarkdownTask(in: source, at: 0, checked: true)
        #expect(toggledFirst.contains("- [x] 第一项"))
        #expect(toggledFirst.contains("```markdown\n- [ ] 代码块里的假待办\n```"))

        let toggledThird = NoteMarkdownCodec.toggleMarkdownTask(in: toggledFirst, at: 2, checked: true)
        #expect(toggledThird.contains("  - [x] 第三项"))

        let uncheckedSecond = NoteMarkdownCodec.toggleMarkdownTask(in: toggledThird, at: 1, checked: false)
        #expect(uncheckedSecond.contains("- [ ] 第二项"))
    }

    @Test func insertsAttachmentMarkdownAfterSpecifiedBlock() {
        let source = """
        # 标题

        第一段

        第二段
        """
        let imageAttachment = NoteAttachment(
            id: "img-99",
            type: "image",
            mimeType: "image/jpeg",
            fileName: "sketch.jpg",
            size: 12345,
            duration: nil,
            transcript: nil
        )
        let inserted = NoteMarkdownCodec.insertAttachmentMarkdown(
            in: source,
            noteID: "note-42",
            attachment: imageAttachment,
            afterBlock: 1
        )
        let blocks = NoteMarkdownCodec.parseNoteDocument(inserted)
        #expect(blocks.count == 4)
        #expect(blocks[0].kind == .heading)
        #expect(blocks[1].kind == .paragraph && blocks[1].text == "第一段")
        #expect(blocks[2].kind == .image && blocks[2].href == "xopc-attachment://notes/note-42/img-99")
        #expect(blocks[3].kind == .paragraph && blocks[3].text == "第二段")
    }

    @Test func wrapsInlineMarkdownAndAppliesOrClearsHighlights() {
        let wrapped = NoteMarkdownCodec.wrapInlineMarkdown(
            "Hello world",
            selection: (start: 6, end: 11),
            prefix: "**",
            suffix: "**",
            placeholder: "粗体"
        )
        #expect(wrapped == "Hello **world**")

        let unwrapped = NoteMarkdownCodec.wrapInlineMarkdown(
            wrapped,
            selection: (start: 6, end: 15),
            prefix: "**",
            suffix: "**",
            placeholder: "粗体"
        )
        #expect(unwrapped == "Hello world")

        let highlightedAmber = NoteMarkdownCodec.applyHighlight("重要结论", tone: .amber)
        #expect(highlightedAmber == "==重要结论==")

        let switchedMint = NoteMarkdownCodec.applyHighlight(highlightedAmber, tone: .mint)
        #expect(switchedMint == "=={mint}重要结论==")

        let cleared = NoteMarkdownCodec.applyHighlight(switchedMint, tone: nil)
        #expect(cleared == "重要结论")
    }

    @Test func appliesAiNotePatchOperations() {
        let original = "# 计划\n\n旧内容"
        let operations = [
            NotePatchOperation(
                type: "appendSection",
                from: nil,
                toOffset: nil,
                offset: nil,
                sectionId: nil,
                heading: "下一步",
                markdown: "- [ ] 跟进测试",
                title: nil,
                tags: nil,
                status: nil
            )
        ]
        let patched = NoteMarkdownCodec.applyNotePatch(markdown: original, operations: operations)
        #expect(patched == "# 计划\n\n旧内容\n\n## 下一步\n\n- [ ] 跟进测试")
    }
}
