import Foundation
import SwiftUI

struct OutboxDeliveryKey: Equatable {
    let configuration: GatewayConfiguration
    let conversationID: String?
    let ready: Bool
}

extension AssistantView {
    func send(voice: MessageAttachment? = nil, overrideText: String? = nil) {
        guard voice != nil || !importingChatPhotos,
              let conversation, let scope = composerDraftScope,
              scope == ComposerDraftStore.scope(configuration, conversationID: conversation.id) else { return }
        guard canSendOnChatConnection || (queueConversation != nil && voice == nil) else {
            if let voice {
                restoreDraft(SavedComposerDraft(), scope: scope, voice: voice)
            }
            return
        }
        let activeReply = overrideText == nil ? replyTo : nil
        let input = SavedComposerDraft(
            text: overrideText ?? (voice == nil ? draft : ""),
            attachments: voice.map { [$0] } ?? (overrideText == nil ? attachments : []),
            references: voice == nil && overrideText == nil ? references : [],
            replyTo: activeReply
        )
        let destination = queueConversation
        let account = queueAccount
        do { try outbox.load(account) } catch {
            attachmentError = error.localizedDescription
            return
        }
        let payload = SavedComposerDraft(
            text: input.text.trimmingCharacters(in: .whitespacesAndNewlines),
            attachments: input.attachments,
            references: input.references,
            replyTo: input.replyTo
        )
        func queue(_ id: String, attempted: Bool) -> Bool {
            guard let destination, !payload.text.hasPrefix("/"),
                  !payload.text.isEmpty || !payload.attachments.isEmpty || !payload.references.isEmpty else { return false }
            do {
                try outbox.enqueue(.init(id: id, conversation: destination, draft: payload, attempted: attempted), account: account)
                return true
            } catch {
                attachmentError = error.localizedDescription
                return false
            }
        }
        if !canSendOnChatConnection || !queuedHere.isEmpty {
            guard voice == nil, overrideText == nil, queue(UUID().uuidString.lowercased(), attempted: false) else { return }
            draft = ""
            attachments = []
            references = []
            replyTo = nil
            saveComposerDraft()
            return
        }
        let onInterrupted: ((String) -> Bool)? = voice == nil && overrideText == nil ? { queue($0, attempted: true) } : nil
        sendImmediately(input, to: conversation, scope: scope, voice: voice, onInterrupted: onInterrupted)
    }

    private func sendImmediately(
        _ input: SavedComposerDraft,
        to conversation: ConversationSelection,
        scope: String,
        voice: MessageAttachment?,
        onInterrupted: ((String) -> Bool)?
    ) {
        let activeStarterCard = starterDeck.focusedCard ?? starterDeck.focusedContextCard
        let candidate = state.acceptedSuggestion
        let impression = voice == nil && candidate?.gateway.configuration == configuration &&
            candidate?.suggestion.conversationId == conversation.id &&
            candidate?.suggestion.transcriptId == state.historyTranscriptID(for: conversation) ? candidate : nil
        if let activeStarterCard {
            starterDeck.markSent(card: activeStarterCard, configuration: configuration)
        }
        if voice == nil {
            state.acceptedSuggestion = nil
            if onInterrupted != nil {
                draft = ""
                attachments = []
                references = []
                replyTo = nil
            }
        } else if input.replyTo != nil {
            replyTo = nil
        }
        attachmentError = nil
        Task {
            let gateway = GatewayClient(configuration: configuration)
            let materialized = await state.send(
                input.text,
                attachments: input.attachments,
                references: input.references,
                replyTo: input.replyTo,
                to: conversation,
                using: gateway,
                onMaterialized: onConversationUpdated,
                onInterrupted: onInterrupted,
                onEnqueued: { _ in followLatestAfterSend() }
            )
            if materialized != nil {
                reportSuggestedSend(impression, text: input.text)
            } else {
                restoreSuggestionAfterFailure(impression, scope: scope)
                restoreDraft(input, scope: scope, voice: voice)
            }
        }
    }

    func deliverOutbox() async {
        let client = GatewayClient(configuration: configuration)
        let account = queueAccount
        var backoff = 1
        while !Task.isCancelled, outbox.next(account) != nil {
            do {
                if let accepted = try await outbox.deliverNext(account, send: client.deliverQueuedInput) {
                    backoff = 1
                    if let conversation, accepted.id == conversation.id, state.isCurrentConversation(accepted.id) {
                        if conversation.isDraft {
                            onConversationUpdated(accepted)
                        }
                        // Removing the final item cancels the SwiftUI delivery task.
                        Task { await state.synchronizeAfterConnection(accepted, using: client) }
                    }
                    continue
                }
            } catch is CancellationError { return }
            catch { backoff = min(15, backoff * 2) }
            do { try await Task.sleep(for: .seconds(backoff)) } catch { return }
        }
    }

    func queuedNotice(_ head: QueuedChatInput) -> some View {
        HStack {
            Text(head.failed ? AppLocalization.resolve("未发送，请检查会话") :
                String(format: AppLocalization.resolve("待发送（%d）"), queuedHere.count))
            Text(head.draft.text.isEmpty ? head.draft.attachments.first?.name ?? "" : head.draft.text)
                .lineLimit(1)
            Spacer()
            if head.failed {
                Button("放回草稿") {
                    guard let scope = composerDraftScope,
                          scope == ComposerDraftStore.scope(configuration, conversationID: head.conversation.id) else { return }
                    do {
                        var restored = head.draft
                        restored.intakeReceipts = intakeReceipts
                        try ComposerDraftStore().save(restored, scope: scope)
                        try outbox.remove(head.id, account: queueAccount)
                        draft = head.draft.text
                        attachments = head.draft.attachments
                        references = head.draft.references
                        replyTo = head.draft.replyTo
                    } catch { attachmentError = error.localizedDescription }
                }
                .disabled(!draft.isEmpty || !attachments.isEmpty || !references.isEmpty || replyTo != nil)
            }
        }
        .font(.caption)
        .padding(.horizontal, 16)
    }

    private func restoreSuggestionAfterFailure(_ impression: AssistantState.SuggestionImpression?, scope: String) {
        if let impression, composerDraftScope == scope, draft.isEmpty {
            state.acceptedSuggestion = impression
        }
    }

    private func reportSuggestedSend(_ impression: AssistantState.SuggestionImpression?, text: String) {
        guard let impression else { return }
        let edited = text.trimmingCharacters(in: .whitespacesAndNewlines) != impression.suggestion.prompt
        Task {
            await impression.acceptance?.value
            await impression.gateway.reportNextTurnSuggestion(impression.suggestion, impressionID: impression.id,
                                                              event: "submitted", edited: edited)
        }
    }

    private func restoreVoiceDraft(_ voice: MessageAttachment, replyTo selectedReplyTo: ComposerReplyDraft?, scope: String) {
        do {
            if composerDraftScope == scope {
                try AttachmentPolicy.validateChat(size: voice.size, current: attachments)
                attachments.append(voice)
                if replyTo == nil {
                    replyTo = selectedReplyTo
                }
                saveComposerDraft()
            } else {
                let store = ComposerDraftStore()
                var saved = try store.read(scope)
                try AttachmentPolicy.validateChat(size: voice.size, current: saved.attachments)
                saved.attachments.append(voice)
                if saved.replyTo == nil {
                    saved.replyTo = selectedReplyTo
                }
                try store.save(saved, scope: scope)
            }
        } catch {
            attachmentError = error.localizedDescription
        }
    }

    private func mergeSavedDraft(_ input: SavedComposerDraft, into saved: inout SavedComposerDraft) {
        if saved.text.isEmpty {
            saved.text = input.text
        }
        if saved.attachments.isEmpty {
            saved.attachments = input.attachments
        }
        if saved.references.isEmpty {
            saved.references = input.references
        }
        if saved.replyTo == nil {
            saved.replyTo = input.replyTo
        }
    }

    private func restoreDraft(_ input: SavedComposerDraft, scope: String, voice: MessageAttachment?) {
        if let voice {
            restoreVoiceDraft(voice, replyTo: input.replyTo, scope: scope)
            return
        }
        guard composerDraftScope == scope else {
            let store = ComposerDraftStore()
            do {
                var saved = try store.read(scope)
                mergeSavedDraft(input, into: &saved)
                try store.save(saved, scope: scope)
            } catch {
                attachmentError = error.localizedDescription
            }
            return
        }
        if draft.isEmpty {
            draft = input.text
        }
        if attachments.isEmpty {
            attachments = input.attachments
        }
        if references.isEmpty {
            references = input.references
        }
        if replyTo == nil {
            replyTo = input.replyTo
        }
        saveComposerDraft()
    }
}
