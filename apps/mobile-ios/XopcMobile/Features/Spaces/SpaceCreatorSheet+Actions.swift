import PhotosUI
import SwiftUI
import UIKit

extension SpaceCreatorSheet {
    func bootstrapInitialMode() {
        switch initialMode {
        case let .freeCompose(initialIdea, autoSubmit):
            ideaText = initialIdea
            phase = .compose
            if autoSubmit, !initialIdea.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Task { await submitFreeCompose(skipStoreMatch: false) }
            }
        case let .recipe(preset):
            var initial: [String: Set<String>] = [:]
            for group in preset.groups {
                initial[group.id] = Set(group.defaultSelected)
            }
            recipeSelections = initial
            phase = .recipe(preset)
        case let .remix(item):
            remixTargetPackage = item
            phase = .compose
        case let .resumeJob(job):
            buildTracker.watchingJobID = job.jobId
            if job.stage == .blueprintRequired {
                hydrateBlueprint(job)
                phase = .blueprint(job)
            } else {
                phase = .building(job)
            }
        }
    }

    func hydrateBlueprint(_ job: MobileAppBuildJob) {
        blueprintName = job.blueprint?.name ?? job.previewMeta.name
        blueprintIcon = job.blueprint?.icon ?? job.previewMeta.icon ?? "✨"
        blueprintFeatures = job.blueprint?.features ?? []
    }

    func transitionPhase(_ next: ScreenPhase) {
        withAnimation(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion)) {
            phase = next
        }
    }

    func submitFreeCompose(skipStoreMatch: Bool) async {
        let trimmed = ideaText.trimmingCharacters(in: .whitespacesAndNewlines)
        let effectiveIdea = trimmed.isEmpty ? "参考这张图片做一个适合手机使用的微应用" : trimmed
        submitting = true
        errorMessage = nil
        defer { submitting = false }

        do {
            let response = try await GatewayClient(configuration: configuration).mobileCreateApp(
                idea: effectiveIdea,
                referenceImage: referenceImage,
                remixFromPackage: remixTargetPackage?.name,
                skipStoreMatch: skipStoreMatch,
                locale: locale.identifier
            )
            await handleCreateResponse(response)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func submitRecipe(_ preset: SpaceCreatorRecipePreset) async {
        submitting = true
        errorMessage = nil
        defer { submitting = false }

        let selectionsPayload = recipeSelections.mapValues { Array($0).sorted() }
        let summaryParts = preset.groups.compactMap { group -> String? in
            let picked = selectionsPayload[group.id] ?? []
            return picked.isEmpty ? nil : "\(group.title)：\(picked.joined(separator: "、"))"
        }
        var fullIdea = "\(preset.baseIdea)。\(summaryParts.joined(separator: "；"))"
        let extra = recipeExtraNote.trimmingCharacters(in: .whitespacesAndNewlines)
        if !extra.isEmpty {
            fullIdea += "。补充：\(extra)"
        }

        do {
            let response = try await GatewayClient(configuration: configuration).mobileCreateApp(
                idea: fullIdea,
                name: preset.title,
                icon: preset.icon,
                recipeID: preset.id,
                recipeTitle: preset.title,
                recipeSelections: selectionsPayload,
                skipStoreMatch: true,
                locale: locale.identifier
            )
            await handleCreateResponse(response)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func installMatchedStoreApp(_ item: StoreAppItem, withCustomIdea: Bool) async {
        submitting = true
        errorMessage = nil
        defer { submitting = false }

        do {
            if !withCustomIdea {
                let installed = try await GatewayClient(configuration: configuration).installStoreApp(packageName: item.name)
                await onRefreshSpaces()
                successFeedback &+= 1
                onDismiss()
                onOpenApp(installed.extensionId)
                return
            }
            let response = try await GatewayClient(configuration: configuration).mobileCreateApp(
                idea: ideaText.trimmingCharacters(in: .whitespacesAndNewlines),
                remixFromPackage: item.name,
                skipStoreMatch: true,
                locale: locale.identifier
            )
            await handleCreateResponse(response)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func confirmBlueprint(_ job: MobileAppBuildJob) async {
        submitting = true
        errorMessage = nil
        defer { submitting = false }

        do {
            let enabledIds = blueprintFeatures.filter(\.enabled).map(\.id)
            let updated = try await GatewayClient(configuration: configuration).confirmMobileBlueprint(
                appID: job.appId,
                name: blueprintName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : blueprintName,
                icon: blueprintIcon,
                enabledFeatureIds: enabledIds,
                extraNote: blueprintExtraNote.trimmingCharacters(in: .whitespacesAndNewlines)
            )
            buildTracker.watchingJobID = updated.jobId
            buildTracker.upsertLocalJob(updated, configuration: configuration)
            transitionPhase(.building(updated))
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func approvePermissionsAndOpen(_ job: MobileAppBuildJob) async {
        submitting = true
        errorMessage = nil
        defer { submitting = false }

        do {
            let published = try await GatewayClient(configuration: configuration).confirmMobilePublish(appID: job.appId)
            buildTracker.upsertLocalJob(published, configuration: configuration)
            await onRefreshSpaces()
            successFeedback &+= 1
            buildTracker.watchingJobID = nil
            onDismiss()
            onOpenApp(published.extensionId)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func retrySimplified(_ job: MobileAppBuildJob) async {
        ideaText = "\(job.previewMeta.name)：\(job.previewMeta.summary ?? "")，请先做简洁单页版本"
        _ = try? await GatewayClient(configuration: configuration).cancelMobileBuildJob(appID: job.appId)
        buildTracker.removeJob(appID: job.appId)
        await submitFreeCompose(skipStoreMatch: true)
    }

    func cancelJob(_ job: MobileAppBuildJob) async {
        _ = try? await GatewayClient(configuration: configuration).cancelMobileBuildJob(appID: job.appId)
        buildTracker.removeJob(appID: job.appId)
        buildTracker.watchingJobID = nil
        await onRefreshSpaces()
        onDismiss()
    }

    private func handleCreateResponse(_ response: MobileAppCreateResponse) async {
        switch response.status {
        case "store_match":
            if let match = response.storeMatch {
                transitionPhase(.storeMatch(match))
            }
        case "blueprint_required":
            if let job = response.job {
                buildTracker.watchingJobID = job.jobId
                buildTracker.upsertLocalJob(job, configuration: configuration)
                hydrateBlueprint(job)
                transitionPhase(.blueprint(job))
            }
        case "ready":
            if let job = response.job {
                await onRefreshSpaces()
                successFeedback &+= 1
                onDismiss()
                onOpenApp(job.extensionId)
            }
        default:
            if let job = response.job {
                buildTracker.watchingJobID = job.jobId
                buildTracker.upsertLocalJob(job, configuration: configuration)
                transitionPhase(.building(job))
            }
        }
    }

    // MARK: - Voice & Photo Helpers

    func startVoiceCapture() {
        guard !holdingVoice, !transcribingVoice else { return }
        holdingVoice = true
        cancellingVoice = false
        errorMessage = nil
        selectionFeedback &+= 1
        voiceTask?.cancel()
        voiceTask = Task {
            await voiceRecorder.start()
            if holdingVoice, let err = voiceRecorder.errorMessage {
                errorMessage = err
            }
        }
    }

    func finishVoiceCapture(cancelled: Bool) {
        guard holdingVoice else { return }
        holdingVoice = false
        cancellingVoice = false
        voiceTask?.cancel()
        guard !cancelled, voiceRecorder.isRecording else {
            voiceRecorder.cancel()
            return
        }
        let audio = voiceRecorder.finishRecording()
        voiceRecorder.cancel()
        guard let audio, audio.duration >= 0.35 else { return }
        transcribingVoice = true
        voiceTask = Task {
            defer { transcribingVoice = false }
            do {
                let text = try await GatewayClient(configuration: configuration)
                    .transcribeVoice(audio, language: locale.language.languageCode?.identifier)
                let cleaned = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleaned.isEmpty {
                    ideaText = ideaText.isEmpty ? cleaned : "\(ideaText) \(cleaned)"
                }
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }

    func loadPickedPhoto(_ item: PhotosPickerItem) async {
        guard let raw = try? await item.loadTransferable(type: Data.self),
              let uiImage = UIImage(data: raw)
        else { return }
        let compressed = resizeAndCompressJPEG(uiImage, maxDimension: 1024, quality: 0.72)
        referencePreviewImage = uiImage
        referenceImage = MobileAppImagePayload(
            mimeType: "image/jpeg",
            base64: compressed.base64EncodedString(),
            fileName: "reference.jpg"
        )
    }
}

func resizeAndCompressJPEG(_ image: UIImage, maxDimension: CGFloat, quality: CGFloat) -> Data {
    let size = image.size
    let scale = min(1, maxDimension / max(size.width, size.height, 1))
    let targetSize = CGSize(width: floor(size.width * scale), height: floor(size.height * scale))
    let renderer = UIGraphicsImageRenderer(size: targetSize)
    let rendered = renderer.image { _ in
        image.draw(in: CGRect(origin: .zero, size: targetSize))
    }
    return rendered.jpegData(compressionQuality: quality) ?? Data()
}
