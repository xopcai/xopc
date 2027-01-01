package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.gateway.ShareItem
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.flow.update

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
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { it.copy(items = items, listLoaded = true) }
        }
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
  mutableState.update { state ->
    state.withAutomationState(gatewayId) { previous ->
      val sameAutomation = trimmedAutomationId != null && previous.selectedId == trimmedAutomationId
      val seedDetail = previous.detail?.takeIf { sameAutomation && it.id == trimmedAutomationId }
        ?: trimmedAutomationId?.let { id -> previous.items.firstOrNull { it.id == id } }
      previous.copy(
        selectedId = trimmedAutomationId
          ?: previous.selectedId.takeIf { trimmedRunId != null && previous.focusedRunId == trimmedRunId },
        detail = seedDetail,
        detailLoading = true,
        detailError = false,
        runs = if (sameAutomation) previous.runs else emptyList(),
        runsError = false,
        conversationId = if (sameAutomation) previous.conversationId else null,
        conversationLoading = true,
        conversationError = false,
        conversationReadOnly = false,
        focusedRunId = trimmedRunId,
        runEventsByRunId = if (sameAutomation) previous.runEventsByRunId else emptyMap(),
        loadingEventRunIds = emptySet(),
        failedEventRunIds = emptySet(),
        actionError = false,
        editError = false,
        deleteError = false,
        deletedId = null,
        runActionError = false,
      )
    }
  }
  automationJob = viewModelScope.launch {
    try {
      var seedRun: ai.xopc.mobile.gateway.AutomationRunSummary? = null
      val resolvedId = if (trimmedAutomationId != null) {
        trimmedAutomationId
      } else {
        val fetchedRun = runInterruptible(Dispatchers.IO) { automationRepository.run(trimmedRunId!!) }
        if (revision != automationRevision || mutableState.value.profile?.gatewayId != gatewayId) return@launch
        seedRun = fetchedRun
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { auto ->
            auto.copy(
              selectedId = fetchedRun.automationId,
              runs = listOf(fetchedRun),
            )
          }
        }
        fetchedRun.automationId
      }
      val detail = runInterruptible(Dispatchers.IO) { automationRepository.detail(resolvedId) }
      if (revision != automationRevision || mutableState.value.profile?.gatewayId != gatewayId) return@launch
      mutableState.update { state ->
        state.withAutomationState(gatewayId) { auto ->
          auto.copy(
            selectedId = resolvedId,
            detail = detail,
            detailLoading = false,
            detailError = false,
          )
        }
      }
      try {
        val fetchedRuns = runInterruptible(Dispatchers.IO) { automationRepository.runs(resolvedId) }
        val mergedRuns = if (seedRun != null && fetchedRuns.none { it.id == seedRun.id }) {
          fetchedRuns + seedRun
        } else {
          fetchedRuns
        }
        if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { state ->
            state.withAutomationState(gatewayId) { auto ->
              val preservedActive = auto.runs.filter { existing ->
                existing.automationId == resolvedId &&
                  mergedRuns.none { it.id == existing.id } &&
                  isAutomationRunActive(existing.status)
              }
              auto.copy(
                runs = preservedActive + mergedRuns,
                runsError = false,
              )
            }
          }
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { state ->
            state.withAutomationState(gatewayId) { it.copy(runsError = true) }
          }
        }
      }
      try {
        val cid = runInterruptible(Dispatchers.IO) {
          session.withActiveGateway(gatewayId) {
            automationRepository.openConfiguration(automationId = resolvedId, runId = trimmedRunId)
          }
        }
        if (revision != automationRevision || mutableState.value.profile?.gatewayId != gatewayId) return@launch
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
        selectConversationScoped(
          id = cid,
          taskId = null,
          remember = false,
          fallbackToAssistant = false,
          automationConfiguration = true,
          initialDraft = prompt.orEmpty(),
        )
      } catch (error: CancellationException) { throw error }
      catch (error: GatewayHttpException) {
        if (revision != automationRevision || mutableState.value.profile?.gatewayId != gatewayId) return@launch
        if (error.status == 403) {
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
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) {
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { auto ->
            auto.copy(
              detailError = true,
              detailLoading = false,
              conversationLoading = false,
            )
          }
        }
      }
    } finally {
      if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) {
        mutableState.update { state ->
          state.withAutomationState(gatewayId) { it.copy(detailLoading = false) }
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
      val detail = runInterruptible(Dispatchers.IO) { automationRepository.detail(id) }
      val runs = runInterruptible(Dispatchers.IO) { automationRepository.runs(id) }
      if (revision == automationRevision &&
        mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.progress.automations.selectedId == id) {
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
            auto.copy(
              detail = detail,
              detailError = false,
              runs = mergedRuns,
              runsError = false,
              items = auto.items.map { entry -> if (entry.id == id) detail else entry },
            )
          }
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

