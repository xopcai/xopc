import SwiftUI

extension BottomTabEditorSheet {
    var relocatedNativeSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(isZh ? "已移入侧栏的原生入口（拖入新增/替换）" : "Native Tabs in Sidebar (Drag to Add/Replace)")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)

            VStack(spacing: 0) {
                ForEach(Array(resolved.relocatedCoreTabs.enumerated()), id: \.element) { idx, nativeTab in
                    relocatedNativeRow(nativeTab)
                    if idx < resolved.relocatedCoreTabs.count - 1 {
                        Divider().padding(.leading, 52)
                    }
                }
            }
            .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(mobileTheme.border, lineWidth: 0.5))
        }
    }

    func relocatedNativeRow(_ nativeTab: ReplaceableMobileTab) -> some View {
        let isFull = resolved.visibleBottomTabs.count >= BottomTabLayoutEditor.maxBottomTabs
        let selectedForReplace = isFull ? selectedTab : nil
        let actionTitle: String = {
            if let sel = selectedForReplace {
                return isZh ? "替换「\(tabTitle(for: sel))」" : "Replace \(tabTitle(for: sel))"
            }
            return !isFull ? (isZh ? "加入底栏" : "Add") : (isZh ? "放回底栏" : "Restore")
        }()
        let subtitle: String = {
            if let sel = selectedForReplace {
                return isZh ? "将替换「\(tabTitle(for: sel))」" : "Replaces \(tabTitle(for: sel))"
            }
            return !isFull
                ? (isZh ? "拖动进入底栏即可新增" : "Drag into bottom bar to add")
                : (isZh ? "拖动进入底栏槽位即可替换" : "Drag onto a slot to replace")
        }()
        let isDraggingThis: Bool = {
            if case let .relocatedNative(tab, _) = dragSource {
                return tab == nativeTab
            }
            return false
        }()

        return HStack(spacing: 10) {
            Image(systemName: "line.3.horizontal")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.tertiary)
                .frame(width: 24, height: 34)
                .contentShape(.rect)
                .highPriorityGesture(relocatedImmediateDragGesture(nativeTab))

            if nativeTab == .notes {
                Image("ChatDockNotes")
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 17, height: 17)
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 28, height: 28)
                    .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: 8))
            } else {
                Image(systemName: nativeSymbol(nativeTab))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 28, height: 28)
                    .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: 8))
            }

            VStack(alignment: .leading, spacing: 2) {
                Text(nativeLabel(nativeTab)).font(.subheadline.weight(.medium)).foregroundStyle(mobileTheme.foreground)
                Text(subtitle).font(.caption2).foregroundStyle(mobileTheme.tertiary)
            }
            Spacer()
            relocatedTabAction(nativeTab, title: actionTitle)
        }
        .padding(.leading, 8).padding(.trailing, 12).padding(.vertical, 10)
        .opacity(isDraggingThis ? 0.4 : 1.0)
        .gesture(relocatedLongPressDragGesture(nativeTab))
    }

    private func relocatedTabAction(_ nativeTab: ReplaceableMobileTab, title: String) -> some View {
        Button(title) {
            let tabs = resolved.visibleBottomTabs
            if tabs.count < BottomTabLayoutEditor.maxBottomTabs,
               let added = BottomTabLayoutEditor.insertRelocatedNativeTabIntoBottomBar(
                   layout: layout,
                   nativeTab: nativeTab,
                   insertIndex: tabs.count,
                   installedExtensionIDs: installedIDs
               )
            {
                selectedTab = nil
                commit(added, summary: isZh ? "已将「\(nativeLabel(nativeTab))」加入底栏" : "Added \(nativeLabel(nativeTab))")
                return
            }
            if let sel = selectedTab,
               let replaced = BottomTabLayoutEditor.dropRelocatedNativeTabIntoBottomBar(
                   layout: layout,
                   nativeTab: nativeTab,
                   targetTab: sel,
                   installedExtensionIDs: installedIDs
               )
            {
                selectedTab = nil
                commit(replaced, summary: isZh ? "已用「\(nativeLabel(nativeTab))」替换「\(tabTitle(for: sel))」" : "Replaced \(tabTitle(for: sel))")
                return
            }
            let next = BottomTabLayoutEditor.restoreRelocatedNativeTab(
                layout: layout,
                nativeTab: nativeTab,
                replaceVisibleNativeTab: selectedTab.flatMap(BottomTabLayoutEditor.replaceableTab)
            )
            selectedTab = nil
            commit(next, summary: isZh ? "已将「\(nativeLabel(nativeTab))」放回底栏" : "Restored \(nativeLabel(nativeTab)) to bottom bar")
        }
        .font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.action)
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(mobileTheme.accentSoft, in: Capsule()).buttonStyle(.plain).disabled(saving || dragSource != nil)
    }

    func relocatedImmediateDragGesture(_ nativeTab: ReplaceableMobileTab) -> some Gesture {
        DragGesture(minimumDistance: 4, coordinateSpace: .named("bottom-tab-editor-root"))
            .onChanged { value in
                guard !saving else { return }
                if let currentSource = dragSource, case let .relocatedNative(tab, _) = currentSource, tab == nativeTab {
                    updateDragHover(at: value.location, source: currentSource)
                } else if dragSource == nil {
                    statusBanner = nil
                    selectedTab = nil
                    let src = EditorDragSource.relocatedNative(tab: nativeTab, label: nativeLabel(nativeTab))
                    dragStartFeedback += 1
                    dragSource = src
                    updateDragHover(at: value.location, source: src)
                }
            }
            .onEnded { value in
                if let currentSource = dragSource, case let .relocatedNative(tab, _) = currentSource, tab == nativeTab {
                    updateDragHover(at: value.location, source: currentSource)
                    finishDrag()
                }
            }
    }

    func relocatedLongPressDragGesture(_ nativeTab: ReplaceableMobileTab) -> some Gesture {
        LongPressGesture(minimumDuration: 0.18)
            .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .named("bottom-tab-editor-root")))
            .onChanged { phase in
                guard !saving, case let .second(true, drag) = phase else { return }
                if dragSource == nil {
                    statusBanner = nil
                    selectedTab = nil
                    dragStartFeedback += 1
                    dragSource = .relocatedNative(tab: nativeTab, label: nativeLabel(nativeTab))
                }
                if let drag, let dragSource {
                    updateDragHover(at: drag.location, source: dragSource)
                }
            }
            .onEnded { phase in
                if case let .second(true, drag) = phase, let dragSource {
                    if let drag {
                        updateDragHover(at: drag.location, source: dragSource)
                    }
                    finishDrag()
                } else if case let .relocatedNative(tab, _) = dragSource, tab == nativeTab {
                    clearDragState()
                }
            }
    }

    var installedSpacesSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(isZh ? "可固定的个人应用（拖入新增/替换）" : "Personal Apps (Drag to Add/Replace)")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)

            if installedSpaces.isEmpty {
                Text(isZh ? "还没有已安装的个人应用，前往「我的应用」获取或用对话创建。" : "No installed personal apps yet.")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.tertiary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(14)
                    .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 16))
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(installedSpaces.enumerated()), id: \.element.id) { idx, space in
                        spaceRow(space)
                        if idx < installedSpaces.count - 1 {
                            Divider().padding(.leading, 54)
                        }
                    }
                }
                .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(mobileTheme.border, lineWidth: 0.5))
            }
        }
    }

    func spaceRow(_ space: SpaceSummary) -> some View {
        let pinEntry = activePinnedEntries.first { $0.extensionId == space.extensionId }
        let isFull = resolved.visibleBottomTabs.count >= BottomTabLayoutEditor.maxBottomTabs
        let isDraggingThis: Bool = {
            if case let .space(draggedSpace, _) = dragSource {
                return draggedSpace.extensionId == space.extensionId
            }
            return false
        }()

        return HStack(spacing: 10) {
            Image(systemName: "line.3.horizontal")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.tertiary)
                .frame(width: 24, height: 34)
                .contentShape(.rect)
                .highPriorityGesture(spaceImmediateDragGesture(space))

            SpaceAppIconView(
                iconUrl: space.iconUrl,
                icon: space.icon,
                title: space.name,
                seed: space.extensionId,
                size: 30,
                cornerRadius: 9
            )

            VStack(alignment: .leading, spacing: 2) {
                Text(space.name).font(.subheadline.weight(.medium)).foregroundStyle(mobileTheme.foreground).lineLimit(1)
                if pinEntry != nil {
                    Text(isZh ? "已固定在底栏" : "Pinned in bottom bar")
                        .font(.caption2).foregroundStyle(mobileTheme.action)
                } else {
                    Text(space.description ?? (space.idea.isEmpty
                            ? (!isFull
                                ? (isZh ? "拖动进入底栏即可新增" : "Drag into bottom bar to add")
                                : (isZh ? "拖动进入底栏槽位即可替换" : "Drag onto a slot to replace"))
                            : space.idea))
                        .font(.caption2).foregroundStyle(mobileTheme.tertiary).lineLimit(1)
                }
            }
            Spacer()
            spaceRowAction(space: space, isPinned: pinEntry != nil)
        }
        .padding(.leading, 8)
        .padding(.trailing, 12)
        .padding(.vertical, 10)
        .opacity(isDraggingThis ? 0.4 : 1.0)
        .gesture(spaceLongPressDragGesture(space))
    }

    func spaceImmediateDragGesture(_ space: SpaceSummary) -> some Gesture {
        DragGesture(minimumDistance: 4, coordinateSpace: .named("bottom-tab-editor-root"))
            .onChanged { value in
                guard !saving else { return }
                if let currentSource = dragSource, case let .space(draggedSpace, _) = currentSource, draggedSpace.extensionId == space.extensionId {
                    updateDragHover(at: value.location, source: currentSource)
                } else if dragSource == nil {
                    statusBanner = nil
                    selectedTab = nil
                    let src = EditorDragSource.space(space: space, label: space.name.isEmpty ? space.extensionId : space.name)
                    dragStartFeedback += 1
                    dragSource = src
                    updateDragHover(at: value.location, source: src)
                }
            }
            .onEnded { value in
                if let currentSource = dragSource, case let .space(draggedSpace, _) = currentSource, draggedSpace.extensionId == space.extensionId {
                    updateDragHover(at: value.location, source: currentSource)
                    finishDrag()
                }
            }
    }

    func spaceLongPressDragGesture(_ space: SpaceSummary) -> some Gesture {
        LongPressGesture(minimumDuration: 0.18)
            .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .named("bottom-tab-editor-root")))
            .onChanged { phase in
                guard !saving, case let .second(true, drag) = phase else { return }
                if dragSource == nil {
                    statusBanner = nil
                    selectedTab = nil
                    dragStartFeedback += 1
                    dragSource = .space(space: space, label: space.name.isEmpty ? space.extensionId : space.name)
                }
                if let drag, let dragSource {
                    updateDragHover(at: drag.location, source: dragSource)
                }
            }
            .onEnded { phase in
                if case let .second(true, drag) = phase, let dragSource {
                    if let drag {
                        updateDragHover(at: drag.location, source: dragSource)
                    }
                    finishDrag()
                } else if case let .space(draggedSpace, _) = dragSource, draggedSpace.extensionId == space.extensionId {
                    clearDragState()
                }
            }
    }

    func floatingDragPill(for source: EditorDragSource) -> some View {
        HStack(spacing: 8) {
            switch source {
            case let .space(space, label):
                SpaceAppIconView(
                    iconUrl: space.iconUrl,
                    icon: space.icon,
                    title: label,
                    seed: space.extensionId,
                    size: 24,
                    cornerRadius: 7
                )
            case let .relocatedNative(tab, _):
                if tab == .notes {
                    Image("ChatDockNotes")
                        .renderingMode(.template)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 16, height: 16)
                        .foregroundStyle(hoverRemoveZone ? mobileTheme.danger : mobileTheme.action)
                } else {
                    Image(systemName: nativeSymbol(tab))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(hoverRemoveZone ? mobileTheme.danger : mobileTheme.action)
                }
            case let .barTab(tab, _, label):
                if case let .pinnedSpace(extID) = tab {
                    let space = space(forExtensionID: extID)
                    SpaceAppIconView(
                        iconUrl: space?.iconUrl,
                        icon: space?.icon,
                        title: label,
                        seed: extID,
                        size: 24,
                        cornerRadius: 7
                    )
                } else if let native = BottomTabLayoutEditor.replaceableTab(for: tab) {
                    if native == .notes {
                        Image("ChatDockNotes")
                            .renderingMode(.template)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 16, height: 16)
                            .foregroundStyle(hoverRemoveZone ? mobileTheme.danger : mobileTheme.action)
                    } else {
                        Image(systemName: nativeSymbol(native))
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(hoverRemoveZone ? mobileTheme.danger : mobileTheme.action)
                    }
                }
            }
            Text(source.label)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(hoverRemoveZone ? mobileTheme.danger : mobileTheme.foreground)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: 180, alignment: .leading)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(hoverRemoveZone ? mobileTheme.dangerSoft : mobileTheme.panel, in: Capsule())
        .overlay(Capsule().stroke(hoverRemoveZone ? mobileTheme.danger : mobileTheme.action, lineWidth: 1.5))
    }

    @ViewBuilder
    func spaceRowAction(space: SpaceSummary, isPinned: Bool) -> some View {
        if isPinned {
            Button(isZh ? "移出" : "Unpin") {
                let next = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(
                    layout: layout,
                    draggedTab: .pinnedSpace(space.extensionId),
                    installedExtensionIDs: installedIDs
                ) ?? BottomTabLayoutEditor.unpinSpace(layout: layout, extensionID: space.extensionId)
                if selectedTab == .pinnedSpace(space.extensionId) {
                    selectedTab = nil
                }
                pendingPinSpaceID = nil
                commit(next, summary: isZh ? "已移出「\(space.name)」" : "Removed \(space.name)")
            }
            .font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.secondary)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(mobileTheme.grouped, in: Capsule()).buttonStyle(.plain).disabled(saving || dragSource != nil)
        } else {
            let selectedNative = selectedTab.flatMap(BottomTabLayoutEditor.replaceableTab)
            let selectedPinnedSlot = selectedPinnedSlotIndex()
            let isFull = resolved.visibleBottomTabs.count >= BottomTabLayoutEditor.maxBottomTabs
            let label: String = {
                if let slot = selectedPinnedSlot {
                    return isZh ? "替换槽位 \(slot + 1)" : "Replace \(slot + 1)"
                }
                if !isFull, activePinnedEntries.count < BottomTabLayoutEditor.maxPinnedSpaces {
                    return isZh ? "加入底栏" : "Add"
                }
                if let native = selectedNative, activePinnedEntries.count < BottomTabLayoutEditor.maxPinnedSpaces {
                    return isZh ? "替换「\(nativeLabel(native))」" : "Replace"
                }
                return isZh ? "固定" : "Pin"
            }()
            Button(label) {
                handlePinTap(space: space, selectedPinnedSlot: selectedPinnedSlot, selectedNative: selectedNative)
            }
            .font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.onAction)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(mobileTheme.action, in: Capsule()).buttonStyle(.plain).disabled(saving || dragSource != nil)
        }
    }

    func selectedPinnedSlotIndex() -> Int? {
        guard case let .pinnedSpace(extID) = selectedTab else { return nil }
        return activePinnedEntries.first(where: { $0.extensionId == extID })?.slot
    }

    func handlePinTap(space: SpaceSummary, selectedPinnedSlot: Int?, selectedNative: ReplaceableMobileTab?) {
        let tabs = resolved.visibleBottomTabs
        if let selectedPinnedSlot {
            let next = BottomTabLayoutEditor.pinSpace(layout: layout, extensionID: space.extensionId, targetSlot: selectedPinnedSlot)
            pendingPinSpaceID = nil
            selectedTab = .pinnedSpace(space.extensionId)
            commit(next, summary: isZh ? "已固定「\(space.name)」到底栏" : "Pinned \(space.name)")
        } else if activePinnedEntries.count >= BottomTabLayoutEditor.maxPinnedSpaces {
            pendingPinSpaceID = space.extensionId
        } else if tabs.count < BottomTabLayoutEditor.maxBottomTabs,
                  let added = BottomTabLayoutEditor.insertSpaceIntoBottomBar(
                      layout: layout,
                      extensionID: space.extensionId,
                      insertIndex: tabs.count,
                      installedExtensionIDs: installedIDs
                  )
        {
            pendingPinSpaceID = nil
            selectedTab = nil
            commit(added, summary: isZh ? "已将「\(space.name)」加入底栏" : "Added \(space.name)")
        } else {
            let next = selectedTab.flatMap {
                BottomTabLayoutEditor.dropSpaceIntoBottomBar(
                    layout: layout,
                    extensionID: space.extensionId,
                    targetTab: $0,
                    installedExtensionIDs: installedIDs
                )
            } ?? BottomTabLayoutEditor.pinSpace(layout: layout, extensionID: space.extensionId, displacedNativeTab: selectedNative)
            pendingPinSpaceID = nil
            selectedTab = nil
            commit(next, summary: isZh ? "已固定「\(space.name)」到底栏" : "Pinned \(space.name)")
        }
    }

    func undoBanner(text: String, previousLayout: SpacesLayout) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(mobileTheme.action)
            Text(text).font(.caption.weight(.medium)).foregroundStyle(mobileTheme.foreground).frame(maxWidth: .infinity, alignment: .leading)
            Button(isZh ? "撤销" : "Undo") {
                undoLayout = nil
                undoMessage = nil
                commit(previousLayout, summary: nil)
            }
            .font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.action).buttonStyle(.plain).disabled(saving)
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(mobileTheme.border, lineWidth: 0.5))
    }

    func feedbackBanner(text: String, isError: Bool) -> some View {
        HStack(spacing: 8) {
            Image(systemName: isError ? "exclamationmark.circle" : "info.circle").foregroundStyle(isError ? mobileTheme.danger : mobileTheme.action)
            Text(text).font(.caption).foregroundStyle(isError ? mobileTheme.danger : mobileTheme.foreground).frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(isError ? mobileTheme.dangerSoft : mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 12))
    }

    func commit(_ nextLayout: SpacesLayout, summary: String?) {
        let previous = layout
        errorMessage = nil
        statusBanner = nil
        saving = true
        Task {
            do {
                try await onApplyLayout(nextLayout)
                if let summary {
                    undoLayout = previous; undoMessage = summary
                }
            } catch { errorMessage = error.localizedDescription }
            saving = false
        }
    }

    func space(forExtensionID extensionID: String) -> SpaceSummary? {
        spaces.first { $0.extensionId == extensionID || $0.id == extensionID }
    }

    func space(for tab: MobileTab) -> SpaceSummary? {
        guard case let .pinnedSpace(spaceID) = tab else { return nil }
        return space(forExtensionID: spaceID)
    }

    func tabTitle(for tab: MobileTab) -> String {
        let agentName = assistant?.displayName.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return switch tab {
        case .ada: agentName.isEmpty ? "Ada" : agentName
        case .conversations: nativeLabel(.conversations)
        case .notes: nativeLabel(.notes)
        case .automations: nativeLabel(.automations)
        case .library: nativeLabel(.library)
        case .more: "More"
        case let .pinnedSpace(spaceID):
            BottomTabLayoutEditor.tabDisplayLabel(space(forExtensionID: spaceID)?.name ?? spaceLabels[spaceID], fallback: spaceID)
        }
    }

    func nativeLabel(_ tab: ReplaceableMobileTab) -> String {
        BottomTabLayoutEditor.nativeLabel(tab, isZh: isZh)
    }

    func nativeSymbol(_ tab: ReplaceableMobileTab) -> String {
        BottomTabLayoutEditor.nativeSymbol(tab)
    }
}
