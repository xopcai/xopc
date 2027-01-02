package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.AutomationRunEvent
import ai.xopc.mobile.gateway.AutomationRunSummary
import ai.xopc.mobile.gateway.AutomationSummary
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.gateway.ShareItem
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.flow.update

private const val MAX_CACHED_AUTOMATION_SNAPSHOTS = 24

internal data class AutomationDetailSnapshot(
  val detail: AutomationSummary? = null,
  val runs: List<AutomationRunSummary> = emptyList(),
  val runsLoaded: Boolean = false,
  val conversationId: String? = null,
  val conversationReadOnly: Boolean = false,
  val runEventsByRunId: Map<String, List<AutomationRunEvent>> = emptyMap(),
)

internal fun beginOpenAutomationConversationState(
  previous: AutomationUiState,
  automationId: String?,
  runId: String?,
  cached: AutomationDetailSnapshot?,
): AutomationUiState {
  val sameAutomation = automationId != null && previous.selectedId == automationId
  val seedDetail = cached?.detail
    ?: previous.detail?.takeIf { sameAutomation && it.id == automationId }
    ?: automationId?.let { id -> previous.items.firstOrNull { it.id == id } }
  val hasCachedRuns = cached?.runsLoaded == true || (sameAutomation && previous.runs.isNotEmpty())
  val seedRuns = when {
    cached?.runsLoaded == true -> cached.runs
    sameAutomation -> previous.runs
    else -> emptyList()
  }
  val seedConversationId = cached?.conversationId
    ?: if (sameAutomation) previous.conversationId else null
  val seedReadOnly = when {
    cached != null -> cached.conversationReadOnly
    sameAutomation -> previous.conversationReadOnly
    else -> false
  }
  val hasCachedConversation = seedConversationId != null || seedReadOnly
  val seedRunEvents = when {
    cached != null && cached.runEventsByRunId.isNotEmpty() -> cached.runEventsByRunId
    sameAutomation -> previous.runEventsByRunId
    else -> emptyMap()
  }
  return previous.copy(
    selectedId = automationId
      ?: previous.selectedId.takeIf { runId != null && previous.focusedRunId == runId },
    detail = seedDetail,
    detailLoading = seedDetail == null,
    detailError = false,
    runs = seedRuns,
    runsLoading = !hasCachedRuns,
    runsError = false,
    conversationId = seedConversationId,
    conversationLoading = !hasCachedConversation,
    conversationError = false,
    conversationReadOnly = seedReadOnly,
    focusedRunId = runId,
    runEventsByRunId = seedRunEvents,
    loadingEventRunIds = emptySet(),
    failedEventRunIds = emptySet(),
    actionError = false,
    editError = false,
    deleteError = false,
    deletedId = null,
    runActionError = false,
  )
}

internal fun GatewayViewModel.updateCachedAutomationSnapshot(
  gatewayId: String,
  automationId: String,
  transform: (AutomationDetailSnapshot) -> AutomationDetailSnapshot,
) {
  val key = gatewayId to automationId
  val existing = cachedAutomationSnapshots.remove(key) ?: AutomationDetailSnapshot()
  cachedAutomationSnapshots[key] = transform(existing)
  while (cachedAutomationSnapshots.size > MAX_CACHED_AUTOMATION_SNAPSHOTS) {
    cachedAutomationSnapshots.remove(cachedAutomationSnapshots.keys.first())
  }
}

fun GatewayViewModel.loadShares() {
  val profile = mutableState.value.profile ?: return
  val gatewayId = profile.gatewayId
  if (mutableState.value.shares.busyId != null) return
  sharesJob?.cancel()
  val revision = ++sharesRevision
  mutableState.update { state ->
    val previous = state.shares.takeIf { it.gatewayId == gatewayId }
      ?: ShareCenterUiState(gatewayId = gatewayId, isCloud = profile.isCloud)
    state.copy(shares = previous.copy(loading = true, error = false, isCloud = profile.isCloud))
  }
  sharesJob = viewModelScope.launch {
    try {
      val result = runInterruptible(Dispatchers.IO) { shareRepository.listWithStatus() }
      if (sharesRevision == revision && mutableState.value.profile?.gatewayId == gatewayId)
        mutableState.update {
          it.copy(shares = it.shares.copy(
            items = result.items,
            loading = false,
            hostedConnected = result.hostedConnected,
            isCloud = profile.isCloud,
          ))
        }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (sharesRevision == revision && mutableState.value.profile?.gatewayId == gatewayId)
        mutableState.update { it.copy(shares = it.shares.copy(loading = false, error = true)) }
    }
  }
}

fun GatewayViewModel.closeShareCenter() {
  if (mutableState.value.shares.busyId != null) return
  sharesRevision++
  sharesJob?.cancel()
  mutableState.update { it.copy(shares = it.shares.copy(loading = false)) }
}

fun GatewayViewModel.revokeShare(id: String) = mutateShare(id) { item ->
  shareRepository.revoke(item)
  item.copy(revoked = true)
}

fun GatewayViewModel.extendShare(id: String, days: Int) = mutateShare(id) { item ->
  val result = shareRepository.extend(item, days)
  item.copy(expiresAt = result.expiresAt, url = result.url, expired = false)
}

internal fun GatewayViewModel.mutateShare(id: String, mutation: (ShareItem) -> ShareItem) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val shares = mutableState.value.shares
  val item = shares.items.firstOrNull { it.id == id } ?: return
  if (shares.gatewayId != gatewayId || shares.busyId != null || !item.active) return
  sharesJob?.cancel()
  val revision = ++sharesRevision
  mutableState.update { it.copy(shares = it.shares.copy(busyId = id, loading = false, error = false)) }
  viewModelScope.launch {
    var confirmed: ShareItem? = null
    try {
      val updated = runInterruptible(Dispatchers.IO) { mutation(item) }
      confirmed = updated
      if (revision == sharesRevision && mutableState.value.profile?.gatewayId == gatewayId)
        mutableState.update { state -> state.copy(shares = state.shares.copy(
          items = state.shares.items.map { if (it.id == id) updated else it })) }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) { /* Re-read before reporting an uncertain write as failed. */ }
    try {
      val latest = runInterruptible(Dispatchers.IO) { shareRepository.listWithStatus() }
      if (revision == sharesRevision && mutableState.value.profile?.gatewayId == gatewayId)
        mutableState.update { state -> state.copy(shares = state.shares.copy(
          items = latest.items, hostedConnected = latest.hostedConnected, error = confirmed == null)) }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == sharesRevision && mutableState.value.profile?.gatewayId == gatewayId)
        mutableState.update { it.copy(shares = it.shares.copy(error = true)) }
    } finally {
      if (revision == sharesRevision && mutableState.value.profile?.gatewayId == gatewayId)
        mutableState.update { it.copy(shares = it.shares.copy(busyId = null)) }
    }
  }
}

private fun ConnectionUiState.withAutomationState(
  gatewayId: String,
  transform: (AutomationUiState) -> AutomationUiState,
): ConnectionUiState {
  val scopedProgress = progress.takeIf { it.gatewayId == gatewayId } ?: ProgressUiState(gatewayId = gatewayId)
  return copy(progress = scopedProgress.copy(automations = transform(scopedProgress.automations)))
}

fun GatewayViewModel.loadAutomations() {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  automationListJob?.cancel()
  val revision = ++automationListRevision
  mutableState.update { state ->
    state.withAutomationState(gatewayId) { it.copy(listLoading = true, listError = false) }
  }
  automationListJob = viewModelScope.launch {
    try {
      val items = runInterruptible(Dispatchers.IO) { automationRepository.list() }
      if (revision == automationListRevision && mutableState.value.profile?.gatewayId == gatewayId) {
        items.forEach { item ->
          val key = gatewayId to item.id
          if (key in cachedAutomationSnapshots) {
            updateCachedAutomationSnapshot(gatewayId, item.id) { it.copy(detail = item) }
          }
        }
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { it.copy(items = items, listLoaded = true) }
        }
        automationIdeas.invalidate(reloadIfLoaded = true)
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == automationListRevision && mutableState.value.profile?.gatewayId == gatewayId) {
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { it.copy(listError = true) }
        }
      }
    } finally {
      if (revision == automationListRevision && mutableState.value.profile?.gatewayId == gatewayId) {
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { it.copy(listLoading = false) }
        }
      }
    }
  }
}

fun GatewayViewModel.closeAutomationConversation() {
  val gatewayId = mutableState.value.profile?.gatewayId
  automationJob?.cancel()
  automationJob = null
  automationRevision++
  if (gatewayId != null) {
    mutableState.update { state ->
      state.withAutomationState(gatewayId) { auto ->
        auto.copy(
          detailLoading = false,
          runsLoading = false,
          conversationLoading = false,
          deletedId = null,
          actionError = false,
          runActionError = false,
          editError = false,
          deleteError = false,
        )
      }
    }
  }
}

fun GatewayViewModel.openAutomationConversation(
  automationId: String?,
  runId: String? = null,
  prompt: String? = null,
) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val trimmedAutomationId = automationId?.trim()?.takeIf(String::isNotBlank)
  val trimmedRunId = runId?.trim()?.takeIf(String::isNotBlank)
  if (trimmedAutomationId == null && trimmedRunId == null) return
  automationJob?.cancel()
  val revision = ++automationRevision
  val cached = trimmedAutomationId?.let { cachedAutomationSnapshots[gatewayId to it] }
  var seededConversationId: String? = null
  var seededReadOnly = false
  mutableState.update { state ->
    state.withAutomationState(gatewayId) { previous ->
      val next = beginOpenAutomationConversationState(
        previous = previous,
        automationId = trimmedAutomationId,
        runId = trimmedRunId,
        cached = cached,
      )
      seededConversationId = next.conversationId
      seededReadOnly = next.conversationReadOnly
      next
    }
  }
  // Bind a cached configuration chat synchronously before the route pushes so warm opens
  // enter AssistantScreen on frame 0 without flashing the read-only screen or skeleton.
  val immediateCid = seededConversationId
  if (immediateCid != null && !seededReadOnly) {
    val alreadyBound = mutableState.value.selectedConversationId == immediateCid &&
      mutableState.value.automationConfigurationChat
    if (!alreadyBound || !prompt.isNullOrBlank()) {
      selectConversationScoped(
        id = immediateCid,
        taskId = null,
        remember = false,
        fallbackToAssistant = false,
        automationConfiguration = true,
        initialDraft = prompt.orEmpty(),
      )
    }
  }
  automationJob = viewModelScope.launch {
    try {
      var seedRun: AutomationRunSummary? = null
      val resolvedId = if (trimmedAutomationId != null) {
        trimmedAutomationId
      } else {
        val fetchedRun = runInterruptible(Dispatchers.IO) { automationRepository.run(trimmedRunId!!) }
        if (revision != automationRevision || mutableState.value.profile?.gatewayId != gatewayId) return@launch
        seedRun = fetchedRun
        val runCached = cachedAutomationSnapshots[gatewayId to fetchedRun.automationId]
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { auto ->
            val cachedRuns = runCached?.runs?.takeIf { runCached.runsLoaded }.orEmpty()
            val seededRuns = if (cachedRuns.any { it.id == fetchedRun.id }) cachedRuns else cachedRuns + fetchedRun
            auto.copy(
              selectedId = fetchedRun.automationId,
              detail = runCached?.detail ?: auto.detail ?: auto.items.firstOrNull { it.id == fetchedRun.automationId },
              runs = seededRuns,
              runsLoading = runCached?.runsLoaded != true,
              conversationId = runCached?.conversationId ?: auto.conversationId,
              conversationReadOnly = runCached?.conversationReadOnly ?: auto.conversationReadOnly,
              conversationLoading = runCached?.conversationId == null && runCached?.conversationReadOnly != true,
            )
          }
        }
        val runCachedCid = runCached?.conversationId
        if (runCachedCid != null && !runCached.conversationReadOnly) {
          val alreadyBound = mutableState.value.selectedConversationId == runCachedCid &&
            mutableState.value.automationConfigurationChat
          if (!alreadyBound || !prompt.isNullOrBlank()) {
            selectConversationScoped(
              id = runCachedCid,
              taskId = null,
              remember = false,
              fallbackToAssistant = false,
              automationConfiguration = true,
              initialDraft = prompt.orEmpty(),
            )
          }
        }
        fetchedRun.automationId
      }
      // Fetch detail, runs, and configuration conversation concurrently so cold opens settle
      // in ~1 RTT instead of 3 sequential round-trips.
      coroutineScope {
        val detailDeferred = async {
          try {
            Result.success(runInterruptible(Dispatchers.IO) { automationRepository.detail(resolvedId) })
          } catch (error: CancellationException) {
            throw error
          } catch (error: Exception) {
            Result.failure(error)
          }
        }
        val runsDeferred = async {
          try {
            Result.success(runInterruptible(Dispatchers.IO) { automationRepository.runs(resolvedId) })
          } catch (error: CancellationException) {
            throw error
          } catch (error: Exception) {
            Result.failure(error)
          }
        }
        val conversationJob = launch {
          try {
            val cid = runInterruptible(Dispatchers.IO) {
              session.withActiveGateway(gatewayId) {
                automationRepository.openConfiguration(automationId = resolvedId, runId = trimmedRunId)
              }
            }
            if (revision != automationRevision || mutableState.value.profile?.gatewayId != gatewayId) return@launch
            updateCachedAutomationSnapshot(gatewayId, resolvedId) {
              it.copy(conversationId = cid, conversationReadOnly = false)
            }
            mutableState.update { state ->
              state.withAutomationState(gatewayId) { auto ->
                auto.copy(
                  conversationId = cid,
                  conversationLoading = false,
                  conversationError = false,
                  conversationReadOnly = false,
                )
              }
            }
            val alreadyBound = mutableState.value.selectedConversationId == cid &&
              mutableState.value.automationConfigurationChat
            if (!alreadyBound || !prompt.isNullOrBlank()) {
              selectConversationScoped(
                id = cid,
                taskId = null,
                remember = false,
                fallbackToAssistant = false,
                automationConfiguration = true,
                initialDraft = prompt.orEmpty(),
              )
            }
          } catch (error: CancellationException) { throw error }
          catch (error: GatewayHttpException) {
            if (revision != automationRevision || mutableState.value.profile?.gatewayId != gatewayId) return@launch
            if (error.status == 403) {
              updateCachedAutomationSnapshot(gatewayId, resolvedId) {
                it.copy(conversationId = null, conversationReadOnly = true)
              }
              mutableState.update { state ->
                state.withAutomationState(gatewayId) { auto ->
                  auto.copy(
                    conversationId = null,
                    conversationLoading = false,
                    conversationError = false,
                    conversationReadOnly = true,
                  )
                }
              }
            } else {
              mutableState.update { state ->
                state.withAutomationState(gatewayId) { auto ->
                  auto.copy(
                    conversationId = null,
                    conversationLoading = false,
                    conversationError = true,
                    conversationReadOnly = false,
                  )
                }
              }
            }
          } catch (_: Exception) {
            if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) {
              mutableState.update { state ->
                state.withAutomationState(gatewayId) { auto ->
                  auto.copy(
                    conversationId = null,
                    conversationLoading = false,
                    conversationError = true,
                    conversationReadOnly = false,
                  )
                }
              }
            }
          }
        }
        val detailResult = detailDeferred.await()
        val runsResult = runsDeferred.await()
        if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) {
          val fetchedDetail = detailResult.getOrNull()
          val fetchedRuns = runsResult.getOrNull()
          var finalRunsForCache: List<AutomationRunSummary>? = null
          mutableState.update { state ->
            state.withAutomationState(gatewayId) { auto ->
              val nextRuns = if (fetchedRuns != null) {
                val mergedRuns = if (seedRun != null && fetchedRuns.none { it.id == seedRun.id }) {
                  fetchedRuns + seedRun
                } else {
                  fetchedRuns
                }
                val preservedActive = auto.runs.filter { existing ->
                  existing.automationId == resolvedId &&
                    mergedRuns.none { it.id == existing.id } &&
                    isAutomationRunActive(existing.status)
                }
                (preservedActive + mergedRuns).also { finalRunsForCache = it }
              } else {
                auto.runs
              }
              auto.copy(
                selectedId = resolvedId,
                detail = fetchedDetail ?: auto.detail,
                detailLoading = false,
                detailError = detailResult.isFailure && fetchedDetail == null && auto.detail == null,
                runs = nextRuns,
                runsLoading = false,
                runsError = runsResult.isFailure,
              )
            }
          }
          if (fetchedDetail != null || finalRunsForCache != null) {
            updateCachedAutomationSnapshot(gatewayId, resolvedId) { snap ->
              snap.copy(
                detail = fetchedDetail ?: snap.detail,
                runs = finalRunsForCache ?: snap.runs,
                runsLoaded = snap.runsLoaded || finalRunsForCache != null,
              )
            }
          }
        }
        conversationJob.join()
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) {
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { auto ->
            auto.copy(
              detailError = true,
              detailLoading = false,
              runsLoading = false,
              conversationLoading = false,
            )
          }
        }
      }
    } finally {
      if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) {
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { it.copy(detailLoading = false, runsLoading = false) }
        }
      }
    }
  }
}

fun GatewayViewModel.loadRunEvents(runId: String) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val current = mutableState.value.progress.automations
  if (runId in current.loadingEventRunIds) return
  val revision = automationRevision
  mutableState.update { state ->
    state.withAutomationState(gatewayId) { auto ->
      auto.copy(
        loadingEventRunIds = auto.loadingEventRunIds + runId,
        failedEventRunIds = auto.failedEventRunIds - runId,
      )
    }
  }
  viewModelScope.launch {
    try {
      val events = runInterruptible(Dispatchers.IO) { automationRepository.events(runId) }
      if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) {
        val selectedId = mutableState.value.progress.automations.selectedId
        if (selectedId != null) {
          updateCachedAutomationSnapshot(gatewayId, selectedId) { snap ->
            snap.copy(runEventsByRunId = snap.runEventsByRunId + (runId to events))
          }
        }
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { auto ->
            auto.copy(
              runEventsByRunId = auto.runEventsByRunId + (runId to events),
              loadingEventRunIds = auto.loadingEventRunIds - runId,
              failedEventRunIds = auto.failedEventRunIds - runId,
            )
          }
        }
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) {
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { auto ->
            auto.copy(
              loadingEventRunIds = auto.loadingEventRunIds - runId,
              failedEventRunIds = auto.failedEventRunIds + runId,
            )
          }
        }
      }
    }
  }
}

fun GatewayViewModel.refreshSelectedAutomationAndRuns(refreshList: Boolean = false) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val id = mutableState.value.progress.automations.selectedId ?: return
  val revision = automationRevision
  viewModelScope.launch {
    try {
      val (detail, runs) = coroutineScope {
        val detailDeferred = async { runInterruptible(Dispatchers.IO) { automationRepository.detail(id) } }
        val runsDeferred = async { runInterruptible(Dispatchers.IO) { automationRepository.runs(id) } }
        detailDeferred.await() to runsDeferred.await()
      }
      if (revision == automationRevision &&
        mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.progress.automations.selectedId == id) {
        var cachedRuns: List<AutomationRunSummary> = runs
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { auto ->
            val focusedRun = auto.focusedRunId?.let { rid ->
              auto.runs.firstOrNull { it.id == rid }
            }
            val mergedRuns = if (focusedRun != null && runs.none { it.id == focusedRun.id }) {
              runs + focusedRun
            } else {
              runs
            }
            cachedRuns = mergedRuns
            auto.copy(
              detail = detail,
              detailError = false,
              runs = mergedRuns,
              runsLoading = false,
              runsError = false,
              items = auto.items.map { entry -> if (entry.id == id) detail else entry },
            )
          }
        }
        updateCachedAutomationSnapshot(gatewayId, id) { snap ->
          snap.copy(detail = detail, runs = cachedRuns, runsLoaded = true)
        }
      }
      if (refreshList && mutableState.value.profile?.gatewayId == gatewayId) {
        loadAutomations()
      }
    } catch (error: CancellationException) { throw error }
    catch (error: GatewayHttpException) {
      if (error.status == 404 &&
        revision == automationRevision &&
        mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.progress.automations.selectedId == id) {
        cachedAutomationSnapshots.remove(gatewayId to id)
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { auto ->
            auto.copy(
              deletedId = id,
              items = auto.items.filterNot { entry -> entry.id == id },
            )
          }
        }
        loadAutomations()
      }
    }
    catch (_: Exception) { /* Silent background refresh; preserve existing timeline. */ }
  }
}

fun GatewayViewModel.sendAutomationRepairPrompt(prompt: String): Boolean {
  val current = mutableState.value
  val cid = current.progress.automations.conversationId ?: return false
  if (current.selectedConversationId != cid) return false
  val trimmed = prompt.trim()
  if (trimmed.isEmpty()) return false
  val sent = sendContent(
    id = cid,
    content = trimmed,
    refsOverride = emptyList(),
    attachmentsOverride = emptyList(),
    preserveDraft = true,
    replyToOverride = null,
    useReplyToOverride = true,
  )
  if (!sent) {
    mutableState.update { if (it.selectedConversationId == cid) it.copy(draftText = trimmed) else it }
  }
  return sent
}

fun GatewayViewModel.actOnAutomationRun(id: String, action: String) {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val automations = current.progress.automations
  val run = automations.runs.firstOrNull { it.id == id } ?: return
  if (automations.runActionBusy) return
  mutableState.update { state ->
    state.withAutomationState(gatewayId) { it.copy(runActionBusy = true, runActionError = false) }
  }
  viewModelScope.launch {
    var failed = false
    var createdRun: ai.xopc.mobile.gateway.AutomationRunSummary? = null
    try {
      runInterruptible(Dispatchers.IO) {
        when (action) {
          "cancel" -> automationRepository.cancelRun(run)
          "rerun" -> createdRun = automationRepository.rerun(run)
          else -> throw IllegalArgumentException("INVALID_AUTOMATION_RUN_ACTION")
        }
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) { failed = true }
    finally {
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        cachedAutomationSnapshots.remove(gatewayId to id)
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { auto ->
            val nextRuns = if (createdRun != null && auto.selectedId == run.automationId &&
              auto.runs.none { it.id == createdRun!!.id }) {
              listOf(createdRun!!) + auto.runs
            } else auto.runs
            auto.copy(runActionBusy = false, runActionError = failed, runs = nextRuns)
          }
        }
        refreshSelectedAutomationAndRuns()
        loadAutomations()
      }
    }
  }
}

fun GatewayViewModel.actOnAutomation(id: String, action: String) {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val automations = current.progress.automations
  val item = (automations.detail?.takeIf { it.id == id && automations.selectedId == id }
    ?: automations.items.firstOrNull { it.id == id }) ?: return
  if (automations.actionBusy || automations.deleteBusy) return
  mutableState.update { state ->
    state.withAutomationState(gatewayId) { it.copy(actionBusy = true, actionError = false) }
  }
  viewModelScope.launch {
    var failed = false
    var createdRun: ai.xopc.mobile.gateway.AutomationRunSummary? = null
    var updatedItem: ai.xopc.mobile.gateway.AutomationSummary? = null
    try {
      runInterruptible(Dispatchers.IO) {
        when (action) {
          "run" -> createdRun = automationRepository.runNow(item)
          "pause" -> updatedItem = automationRepository.setEnabled(item, false)
          "resume" -> updatedItem = automationRepository.setEnabled(item, true)
          else -> throw IllegalArgumentException("INVALID_AUTOMATION_ACTION")
        }
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) { failed = true }
    finally {
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        cachedAutomationSnapshots.remove(gatewayId to id)
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { auto ->
            val nextRuns = if (createdRun != null && auto.selectedId == id &&
              auto.runs.none { it.id == createdRun!!.id }) {
              listOf(createdRun!!) + auto.runs
            } else auto.runs
            val nextDetail = if (updatedItem != null && auto.selectedId == id) updatedItem else auto.detail
            val nextItems = if (updatedItem != null) {
              auto.items.map { entry -> if (entry.id == id) updatedItem!! else entry }
            } else auto.items
            auto.copy(
              actionBusy = false,
              actionError = failed,
              detail = nextDetail,
              items = nextItems,
              runs = nextRuns,
            )
          }
        }
        if (mutableState.value.progress.automations.selectedId == id) refreshSelectedAutomationAndRuns()
        loadAutomations()
      }
    }
  }
}

suspend fun GatewayViewModel.requestAutomationConfiguration(projectId: String?): String {
  val gatewayId = mutableState.value.profile?.gatewayId ?: error("NO_GATEWAY")
  return runInterruptible(Dispatchers.IO) {
    session.withActiveGateway(gatewayId) {
      automationRepository.openConfiguration(projectId = projectId)
    }
  }
}

fun GatewayViewModel.showAutomationConfiguration(id: String, prompt: String) =
  selectConversationScoped(id, null, remember = false, fallbackToAssistant = false,
    automationConfiguration = true, initialDraft = prompt)

fun GatewayViewModel.updateAutomation(id: String, name: String, instruction: String, cron: String, key: String) {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val item = current.progress.automations.detail?.takeIf {
    it.id == id && current.progress.automations.selectedId == id
  } ?: return
  if (current.progress.automations.editBusy) return
  mutableState.update { state ->
    state.withAutomationState(gatewayId) { it.copy(editBusy = true, editError = false) }
  }
  viewModelScope.launch {
    var saved: ai.xopc.mobile.gateway.AutomationSummary? = null
    try {
      saved = runInterruptible(Dispatchers.IO) {
        automationRepository.update(item, name, instruction, cron, key)
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      // Refresh below so 409 revision conflicts pick up the latest updatedAtMs.
    } finally {
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        val updated = saved
        if (updated != null) {
          updateCachedAutomationSnapshot(gatewayId, id) { it.copy(detail = updated) }
          mutableState.update { state ->
            state.withAutomationState(gatewayId) { auto ->
              val stillSelected = auto.selectedId == id
              auto.copy(
                editBusy = false,
                editError = false,
                detail = if (stillSelected) updated else auto.detail,
                items = auto.items.map { entry -> if (entry.id == id) updated else entry },
                editedRevision = if (stillSelected) auto.editedRevision + 1 else auto.editedRevision,
              )
            }
          }
          loadAutomations()
        } else {
          mutableState.update { state ->
            state.withAutomationState(gatewayId) { auto ->
              val stillSelected = auto.selectedId == id
              auto.copy(
                editBusy = false,
                editError = if (stillSelected) true else auto.editError,
              )
            }
          }
          if (mutableState.value.progress.automations.selectedId == id) {
            refreshSelectedAutomationAndRuns()
          }
          loadAutomations()
        }
      }
    }
  }
}

fun GatewayViewModel.deleteAutomation(id: String, key: String) {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val automations = current.progress.automations
  val item = (automations.detail?.takeIf { it.id == id && automations.selectedId == id }
    ?: automations.items.firstOrNull { it.id == id }) ?: return
  if (automations.deleteBusy || automations.actionBusy) return
  mutableState.update { state ->
    state.withAutomationState(gatewayId) { it.copy(deleteBusy = true, deleteError = false, deletedId = null) }
  }
  viewModelScope.launch {
    try {
      runInterruptible(Dispatchers.IO) { automationRepository.delete(item, key) }
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        cachedAutomationSnapshots.remove(gatewayId to id)
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { auto ->
            auto.copy(
              deleteBusy = false,
              deletedId = id,
              items = auto.items.filterNot { entry -> entry.id == id },
            )
          }
        }
        loadAutomations()
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        cachedAutomationSnapshots.remove(gatewayId to id)
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { it.copy(deleteBusy = false, deleteError = true) }
        }
        if (mutableState.value.progress.automations.selectedId == id) {
          refreshSelectedAutomationAndRuns()
        }
        loadAutomations()
      }
    }
  }
}

