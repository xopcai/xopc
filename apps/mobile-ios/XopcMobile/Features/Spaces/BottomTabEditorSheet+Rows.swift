import SwiftUI

extension BottomTabEditorSheet {
    var relocatedNativeSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(isZh ? "系统入口" : "Core Tabs")
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 4)

            VStack(spacing: 0) {
                ForEach(Array(resolved.relocatedCoreTabs.enumerated()), id: \.element) { idx, nativeTab in
                    relocatedNativeRow(nativeTab)
                    if idx < resolved.relocatedCoreTabs.count - 1 {
                        Divider().padding(.leading, 56)
                    }
                }
            }
            .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 18))
        }
    }

    func relocatedNativeRow(_ nativeTab: ReplaceableMobileTab) -> some View {
        let isFull = resolved.visibleBottomTabs.count >= BottomTabLayoutEditor.maxBottomTabs
        let actionTitle = isFull ? (isZh ? "替换" : "Replace") : (isZh ? "添加" : "Add")
        let isDraggingThis: Bool = {
            if case let .relocatedNative(tab, _) = dragSource {
                return tab == nativeTab
            }
            return false
        }()

        return HStack(spacing: 10) {
            sixDotGrip
                .frame(width: 22, height: 34)
                .contentShape(.rect)
                .highPriorityGesture(relocatedImmediateDragGesture(nativeTab))

            nativeTabGlyph(nativeTab, iconSize: 17, font: .subheadline.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
                .frame(width: 32, height: 32)
                .background(mobileTheme.canvas, in: RoundedRectangle(cornerRadius: 10))

            Text(nativeLabel(nativeTab))
                .font(.subheadline.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)

            Spacer()

            relocatedTabAction(nativeTab, title: actionTitle)
        }
        .padding(.leading, 8)
        .padding(.trailing, 12)
        .padding(.vertical, 10)
        .opacity(isDraggingThis ? 0.4 : 1.0)
        .gesture(relocatedLongPressDragGesture(nativeTab))
    }

    @ViewBuilder
    func nativeTabGlyph(_ tab: ReplaceableMobileTab, iconSize: CGFloat, font: Font) -> some View {
        if tab == .notes {
            Image("ChatDockNotes")
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: iconSize, height: iconSize)
        } else {
            Image(systemName: nativeSymbol(tab))
                .font(font)
        }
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
                commit(added, summary: isZh ? "已添加「\(nativeLabel(nativeTab))」" : "Added \(nativeLabel(nativeTab))")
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
                commit(replaced, summary: isZh ? "已替换为「\(nativeLabel(nativeTab))」" : "Replaced with \(nativeLabel(nativeTab))")
                return
            }
            let next = BottomTabLayoutEditor.restoreRelocatedNativeTab(
                layout: layout,
                nativeTab: nativeTab,
                replaceVisibleNativeTab: selectedTab.flatMap(BottomTabLayoutEditor.replaceableTab)
            )
            selectedTab = nil
            commit(next, summary: isZh ? "已添加「\(nativeLabel(nativeTab))」" : "Added \(nativeLabel(nativeTab))")
        }
        .font(.caption.weight(.semibold))
        .foregroundStyle(mobileTheme.action)
        .padding(.horizontal, 13)
        .padding(.vertical, 6)
        .background(mobileTheme.accentSoft, in: Capsule())
        .buttonStyle(.plain)
        .disabled(saving || dragSource != nil)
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
            HStack {
                Text(isZh ? "个人应用" : "Personal Apps")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                Spacer()
                Text("\(activePinnedEntries.count)/\(BottomTabLayoutEditor.maxPinnedSpaces)")
                    .font(.system(size: 11, weight: .medium).monospacedDigit())
                    .foregroundStyle(mobileTheme.tertiary)
            }
            .padding(.horizontal, 4)

            if installedSpaces.isEmpty {
                Text(isZh ? "暂无个人应用" : "No personal apps yet")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.tertiary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 16)
                    .padding(.horizontal, 14)
                    .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 16))
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(installedSpaces.enumerated()), id: \.element.id) { idx, space in
                        spaceRow(space)
                        if idx < installedSpaces.count - 1 {
                            Divider().padding(.leading, 58)
                        }
                    }
                }
                .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 18))
            }
        }
    }

    func spaceRow(_ space: SpaceSummary) -> some View {
        let pinEntry = activePinnedEntries.first { $0.extensionId == space.extensionId }
        let isDraggingThis: Bool = {
            if case let .space(draggedSpace, _) = dragSource {
                return draggedSpace.extensionId == space.extensionId
            }
            return false
        }()

        return HStack(spacing: 10) {
            sixDotGrip
                .frame(width: 22, height: 34)
                .contentShape(.rect)
                .highPriorityGesture(spaceImmediateDragGesture(space))

            SpaceAppIconView(
                iconUrl: space.iconUrl,
                icon: space.icon,
                title: space.name,
                seed: space.extensionId,
                size: 34,
                cornerRadius: 10
            )

            HStack(spacing: 6) {
                Text(space.name)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)

                if pinEntry != nil {
                    Text(isZh ? "底栏中" : "Pinned")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(mobileTheme.action)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(mobileTheme.accentSoft.opacity(0.75), in: Capsule())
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

    var sixDotGrip: some View {
        VStack(spacing: 3) {
            ForEach(0 ..< 3, id: \.self) { _ in
                HStack(spacing: 3) {
                    Circle().fill(mobileTheme.tertiary.opacity(0.55)).frame(width: 2.5, height: 2.5)
                    Circle().fill(mobileTheme.tertiary.opacity(0.55)).frame(width: 2.5, height: 2.5)
                }
            }
        }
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

    @ViewBuilder
    func spaceRowAction(space: SpaceSummary, isPinned: Bool) -> some View {
        if isPinned {
            Button(isZh ? "移出" : "Remove") {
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
            .font(.caption.weight(.medium))
            .foregroundStyle(mobileTheme.secondary)
            .padding(.horizontal, 13)
            .padding(.vertical, 6)
            .background(mobileTheme.canvas, in: Capsule())
            .buttonStyle(.plain)
            .disabled(saving || dragSource != nil)
        } else {
            let selectedNative = selectedTab.flatMap(BottomTabLayoutEditor.replaceableTab)
            let selectedPinnedSlot = selectedPinnedSlotIndex()
            let isFull = resolved.visibleBottomTabs.count >= BottomTabLayoutEditor.maxBottomTabs
            let shouldReplace = selectedPinnedSlot != nil || isFull || activePinnedEntries.count >= BottomTabLayoutEditor.maxPinnedSpaces
            let label = shouldReplace ? (isZh ? "替换" : "Replace") : (isZh ? "添加" : "Add")

            Button(label) {
                handlePinTap(space: space, selectedPinnedSlot: selectedPinnedSlot, selectedNative: selectedNative)
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(mobileTheme.action)
            .padding(.horizontal, 13)
            .padding(.vertical, 6)
            .background(mobileTheme.accentSoft, in: Capsule())
            .buttonStyle(.plain)
            .disabled(saving || dragSource != nil)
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
            commit(next, summary: isZh ? "已替换为「\(space.name)」" : "Replaced with \(space.name)")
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
            commit(added, summary: isZh ? "已添加「\(space.name)」" : "Added \(space.name)")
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
            commit(next, summary: isZh ? "已固定「\(space.name)」" : "Pinned \(space.name)")
        }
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
