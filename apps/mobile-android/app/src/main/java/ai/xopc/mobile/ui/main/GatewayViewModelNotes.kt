package ai.xopc.mobile.ui.main



import ai.xopc.mobile.gateway.ManagedFile
import ai.xopc.mobile.gateway.ManagedFileSpace
import ai.xopc.mobile.gateway.NoteDetail
import ai.xopc.mobile.gateway.NoteSyncResult
import ai.xopc.mobile.gateway.NoteMetadataPatch
import ai.xopc.mobile.gateway.NoteDraft
import android.app.Application
import android.net.Uri
import android.provider.OpenableColumns
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import java.util.UUID

suspend fun GatewayViewModel.noteFileSpaces(): List<ManagedFileSpace> = withContext(Dispatchers.IO) {
  fileRepository.spaces()
}

suspend fun GatewayViewModel.noteFiles(spaceId: String? = null, path: String = "", search: String = ""):
  List<ManagedFile> = withContext(Dispatchers.IO) { fileRepository.list(spaceId, path, search) }

suspend fun GatewayViewModel.noteFileContent(id: String): ByteArray = withContext(Dispatchers.IO) {
  fileRepository.content(id)
}

fun GatewayViewModel.loadNotes(search: String = mutableState.value.notes.search,
  status: String = mutableState.value.notes.status) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  restoreNoteDraft(gatewayId)
  notesJob?.cancel()
  val revision = ++notesRevision
  val unfiltered = search.isBlank() && status.isEmpty()
  mutableState.update { state ->
    val previous = state.notes.takeIf { it.gatewayId == gatewayId } ?: NotesUiState(gatewayId = gatewayId)
    val sameQuery = previous.search == search.trim() && previous.status == status
    val cached = unfilteredNotes?.takeIf { unfiltered && it.gatewayId == gatewayId }
    state.copy(notes = previous.copy(search = search.trim(), status = status,
      items = if (sameQuery) previous.items else cached?.items.orEmpty(),
      total = if (sameQuery) previous.total else cached?.total ?: 0, hasMore = sameQuery && previous.hasMore,
      loading = true, listError = false, moreError = false))
  }
  notesJob = viewModelScope.launch {
    try {
      val page = runInterruptible(Dispatchers.IO) { noteRepository.list(search, status) }
      if (revision == notesRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(notes = it.notes.copy(items = page.items, total = page.total,
          hasMore = page.hasMore, loading = false))
      }
      if (unfiltered && revision == notesRevision && mutableState.value.profile?.gatewayId == gatewayId) {
        unfilteredNotes = mutableState.value.notes
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == notesRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(notes = it.notes.copy(loading = false, listError = true))
      }
    }
  }
}

internal fun GatewayViewModel.restoreNoteDraft(gatewayId: String) {
  viewModelScope.launch {
    try {
      val drafts = withContext(Dispatchers.IO) {
        noteDraftLock.withLock {
          val pending = noteDraftStore.pending(gatewayId)
          val (blank, valid) = pending.partition { it.isBlankLocalDraft() }
          blank.forEach { noteDraftStore.remove(gatewayId, it.id) }
          valid
        }
      }
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        val active = it.notes.draft?.takeUnless { current -> current.isBlankLocalDraft() }
        val merged = drafts.map { saved ->
          active?.takeIf { current -> current.id == saved.id && current.version > saved.version } ?: saved
        }
        it.copy(notes = it.notes.copy(drafts = if (active != null &&
          active.version != it.notes.draftSyncedVersion && merged.none { saved -> saved.id == active.id })
          listOf(active) + merged else merged))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(notes = it.notes.copy(draftError = true))
      }
    }
  }
}

fun GatewayViewModel.beginNoteDraft() = beginNoteDraft(null)

fun GatewayViewModel.beginProjectNoteDraft(projectId: String) = beginNoteDraft(projectId)

internal fun GatewayViewModel.beginNoteDraft(projectId: String?) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  if (mutableState.value.notes.draftLoading || mutableState.value.notes.draftSaving ||
    mutableState.value.notes.metadataBusy) return
  val previous = mutableState.value.notes.draft
  val previousSynced = mutableState.value.notes.draftSyncedVersion
  noteDraftJob?.cancel()
  noteAutoSaveJob?.cancel()
  noteCloseAfterSave = false
  mutableState.update { it.copy(notes = it.notes.copy(draft = null, draftLoading = true, draftError = false,
    selectedId = null, detail = null, createdNoteId = null,
    draftSyncedVersion = 0)) }
  viewModelScope.launch {
    try {
      val draft = withContext(Dispatchers.IO) { noteDraftLock.withLock {
        if (previous != null) {
          if (previous.isBlankLocalDraft()) noteDraftStore.remove(gatewayId, previous.id)
          else if (previous.version != previousSynced) noteDraftStore.save(gatewayId, previous)
        }
        NoteDraft("local-${UUID.randomUUID()}", "", "", UUID.randomUUID().toString(), 1, projectId = projectId)
      } }
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        val cleanedDrafts = if (previous?.isBlankLocalDraft() == true)
          it.notes.drafts.filterNot { saved -> saved.id == previous.id }
        else it.notes.drafts
        it.copy(notes = it.notes.copy(draft = draft, draftLoading = false,
          draftSavedVersion = 0, draftSyncedVersion = 0,
          drafts = cleanedDrafts))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(notes = it.notes.copy(draft = previous, draftLoading = false, draftError = true))
      }
    }
  }
}

fun GatewayViewModel.discardEmptyNoteDraft() {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val draft = mutableState.value.notes.draft ?: return
  if (!draft.isBlankLocalDraft()) return
  noteDraftJob?.cancel()
  noteAutoSaveJob?.cancel()
  noteCloseAfterSave = false
  mutableState.update { state ->
    val active = state.notes.draft
    if (active?.id != draft.id || !active.isBlankLocalDraft()) state
    else state.copy(notes = state.notes.copy(
      draft = null,
      draftError = false,
      draftLimitReached = false,
      draftSavedVersion = 0,
      draftSyncedVersion = 0,
      drafts = state.notes.drafts.filterNot { saved -> saved.id == draft.id },
    ))
  }
  viewModelScope.launch {
    runCatching {
      withContext(Dispatchers.IO) { noteDraftLock.withLock { noteDraftStore.remove(gatewayId, draft.id) } }
    }
  }
}

fun GatewayViewModel.openNoteDraft(id: String) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val previous = mutableState.value.notes.draft
  val previousSynced = mutableState.value.notes.draftSyncedVersion
  noteDraftJob?.cancel()
  noteAutoSaveJob?.cancel()
  noteCloseAfterSave = false
  mutableState.update { it.copy(notes = it.notes.copy(draft = null, draftLoading = true,
    draftError = false, draftConflict = null)) }
  viewModelScope.launch {
    try {
      val draft = withContext(Dispatchers.IO) { noteDraftLock.withLock {
        if (previous != null) {
          if (previous.isBlankLocalDraft()) noteDraftStore.remove(gatewayId, previous.id)
          else if (previous.version != previousSynced) noteDraftStore.save(gatewayId, previous)
        }
        noteDraftStore.load(gatewayId, id)
      } }
        ?: throw IllegalStateException("NOTE_DRAFT_NOT_FOUND")
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        val cleanedDrafts = if (previous?.isBlankLocalDraft() == true)
          it.notes.drafts.filterNot { saved -> saved.id == previous.id }
        else it.notes.drafts
        it.copy(notes = it.notes.copy(draft = draft, draftLoading = false,
          draftSavedVersion = draft.version, draftSyncedVersion = 0,
          drafts = cleanedDrafts))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(notes = it.notes.copy(draft = previous, draftLoading = false, draftError = true))
      }
    }
  }
}

fun GatewayViewModel.beginEditNote() {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val detail = mutableState.value.notes.detail ?: return
  val revision = detail.remoteVersion ?: return
  if (mutableState.value.notes.draftLoading || mutableState.value.notes.draftSaving ||
    mutableState.value.notes.metadataBusy) return
  val previous = mutableState.value.notes.draft
  val previousSynced = mutableState.value.notes.draftSyncedVersion
  noteDraftJob?.cancel()
  noteAutoSaveJob?.cancel()
  noteCloseAfterSave = false
  mutableState.update { it.copy(notes = it.notes.copy(draft = null, draftLoading = true,
    draftError = false, draftConflict = null)) }
  viewModelScope.launch {
    try {
      val (draft, persisted) = withContext(Dispatchers.IO) { noteDraftLock.withLock {
        if (previous != null) {
          if (previous.isBlankLocalDraft()) noteDraftStore.remove(gatewayId, previous.id)
          else if (previous.version != previousSynced) noteDraftStore.save(gatewayId, previous)
        }
        val existing = noteDraftStore.load(gatewayId, detail.id)
        if (existing != null) {
          val matchesRemote = existing.title == detail.title && existing.markdown == detail.markdown &&
            existing.baseRemoteVersion == revision
          if (matchesRemote) {
            noteDraftStore.remove(gatewayId, detail.id)
            existing to false
          } else {
            existing to true
          }
        } else {
          NoteDraft(detail.id, detail.title, detail.markdown, UUID.randomUUID().toString(), 1, revision) to false
        }
      } }
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        val baseDrafts = it.notes.drafts
          .filterNot { saved -> previous?.isBlankLocalDraft() == true && saved.id == previous.id }
          .filterNot { saved -> saved.id == draft.id }
        it.copy(notes = it.notes.copy(draft = draft, draftLoading = false,
          draftSavedVersion = if (persisted) draft.version else 0,
          draftSyncedVersion = if (draft.title == detail.title && draft.markdown == detail.markdown &&
            draft.baseRemoteVersion == revision) draft.version else 0,
          draftConflict = detail.takeIf { remote -> draft.baseRemoteVersion != revision },
          drafts = if (persisted) listOf(draft) + baseDrafts else baseDrafts))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(notes = it.notes.copy(draft = previous, draftLoading = false, draftError = true))
      }
    }
  }
}

fun GatewayViewModel.changeNoteDraft(title: String, markdown: String) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val current = mutableState.value.notes.draft ?: return
  if (mutableState.value.notes.draftSaving && mutableState.value.notes.draftConflict != null) return
  if (title == current.title && markdown == current.markdown) return
  if (title.length > 1000 || markdown.length > 2_000_000 ||
    markdown.toByteArray(Charsets.UTF_8).size > 4_500_000) {
    mutableState.update { it.copy(notes = it.notes.copy(draftLimitReached = true)) }
    return
  }
  val next = current.copy(title = title, markdown = markdown, version = current.version + 1)
  val blankLocal = next.isBlankLocalDraft()
  mutableState.update { it.copy(notes = it.notes.copy(draft = next, draftError = false,
    draftLimitReached = false,
    draftSavedVersion = if (blankLocal) 0 else it.notes.draftSavedVersion,
    drafts = if (blankLocal) {
      it.notes.drafts.filterNot { saved -> saved.id == next.id }
    } else if (it.notes.drafts.any { saved -> saved.id == next.id }) {
      it.notes.drafts.map { saved -> if (saved.id == next.id) next else saved }
    } else {
      listOf(next) + it.notes.drafts
    })) }
  noteAutoSaveJob?.cancel()
  noteDraftJob?.cancel()
  noteDraftJob = viewModelScope.launch {
    try {
      withContext(Dispatchers.IO) { noteDraftLock.withLock {
        val latest = mutableState.value.notes.draft?.takeIf { it.id == next.id } ?: return@withLock
        if (latest.isBlankLocalDraft()) {
          noteDraftStore.remove(gatewayId, latest.id)
          if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
            val active = it.notes.draft
            if (active?.id == latest.id && active.version == latest.version)
              it.copy(notes = it.notes.copy(draftSavedVersion = 0,
                drafts = it.notes.drafts.filterNot { saved -> saved.id == latest.id })) else it
          }
        } else {
          noteDraftStore.save(gatewayId, latest)
          if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
            val active = it.notes.draft
            if (active?.id == latest.id && active.version == latest.version)
              it.copy(notes = it.notes.copy(draftSavedVersion = latest.version)) else it
          }
        }
      } }
      if (!blankLocal && mutableState.value.notes.draft?.id == next.id &&
        mutableState.value.notes.draft?.version == next.version) scheduleNoteAutoSave(gatewayId, next)
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(notes = it.notes.copy(draftError = true))
      }
    }
  }
}

fun GatewayViewModel.appendNoteTimestamp(noteId: String, token: String) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val notes = mutableState.value.notes
  val activeDraft = notes.draft?.takeIf { it.id == noteId }
  if (activeDraft != null) {
    val nextMarkdown = if (activeDraft.markdown.isBlank()) token
      else "${activeDraft.markdown.trimEnd()}\n$token"
    changeNoteDraft(activeDraft.title, nextMarkdown)
    return
  }
  viewModelScope.launch {
    noteTimestampLock.withLock {
      if (mutableState.value.profile?.gatewayId != gatewayId) return@withLock
      // Re-check if a draft became active while waiting for the lock.
      val lockedDraft = mutableState.value.notes.draft?.takeIf { it.id == noteId }
      if (lockedDraft != null) {
        val nextMarkdown = if (lockedDraft.markdown.isBlank()) token
          else "${lockedDraft.markdown.trimEnd()}\n$token"
        changeNoteDraft(lockedDraft.title, nextMarkdown)
        return@withLock
      }
      var previousDetail: ai.xopc.mobile.gateway.NoteDetail? = null
      try {
        var detail = mutableState.value.notes.detail?.takeIf { it.id == noteId && it.remoteVersion != null }
          ?: runInterruptible(Dispatchers.IO) { noteRepository.detail(noteId) }
        var attempts = 0
        while (attempts < 2) {
          attempts++
          val revision = detail.remoteVersion ?: return@withLock
          previousDetail = detail
          val updatedMarkdown = if (detail.markdown.isBlank()) token
            else "${detail.markdown.trimEnd()}\n\n$token"
          val optimistic = detail.copy(markdown = updatedMarkdown)
          if (mutableState.value.notes.selectedId == detail.id) {
            mutableState.update { state ->
              state.copy(notes = state.notes.copy(detail = optimistic, detailError = false))
            }
          }
          val draft = NoteDraft(
            id = detail.id,
            title = detail.title,
            markdown = updatedMarkdown,
            mutationId = UUID.randomUUID().toString(),
            version = 1,
            baseRemoteVersion = revision,
          )
          val result = runInterruptible(Dispatchers.IO) { noteRepository.sync(draft) }
          if (mutableState.value.profile?.gatewayId != gatewayId) return@withLock
          if (result.conflict) {
            detail = result.note
            continue
          }
          mutableState.update { state ->
            if (state.notes.selectedId != detail.id) state
            else state.copy(notes = state.notes.copy(detail = result.note, detailError = false))
          }
          loadNotes()
          return@withLock
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { state ->
            if (state.notes.selectedId != noteId) state
            else state.copy(notes = state.notes.copy(detail = previousDetail ?: state.notes.detail, detailError = true))
          }
        }
      }
    }
  }
}

fun GatewayViewModel.updateNoteItemMetadata(noteId: String, patch: NoteMetadataPatch) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  viewModelScope.launch {
    try {
      val detail = runInterruptible(Dispatchers.IO) { noteRepository.detail(noteId) }
      val updated = runInterruptible(Dispatchers.IO) { noteRepository.updateMetadata(detail, patch) }
      if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
      mutableState.update { state ->
        val notes = state.notes
        val removedFromFilteredList = notes.status.isNotEmpty() && updated.status != notes.status
        val nextItems = if (removedFromFilteredList) {
          notes.items.filterNot { it.id == noteId }
        } else {
          notes.items.map { item ->
            if (item.id == noteId) item.copy(
              title = updated.title,
              status = updated.status,
              pinned = updated.pinned,
              tags = updated.tags,
              updatedAt = updated.updatedAt,
            ) else item
          }
        }
        state.copy(notes = notes.copy(
          detail = if (notes.selectedId == noteId) updated else notes.detail,
          items = nextItems,
          total = if (removedFromFilteredList) {
            (notes.total - notes.items.count { it.id == noteId }).coerceAtLeast(0)
          } else notes.total,
        ))
      }
      loadNotes()
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      // List stays intact on transient error.
    }
  }
}

fun GatewayViewModel.deleteNoteItem(noteId: String) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  viewModelScope.launch {
    try {
      val detail = runInterruptible(Dispatchers.IO) { noteRepository.detail(noteId) }
      runInterruptible(Dispatchers.IO) { noteRepository.delete(detail, UUID.randomUUID().toString()) }
      withContext(Dispatchers.IO) { noteDraftLock.withLock { noteDraftStore.remove(gatewayId, noteId) } }
      if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
      mutableState.update { state ->
        val notes = state.notes
        val selected = notes.selectedId == noteId
        val sameDraft = notes.draft?.id == noteId
        state.copy(notes = notes.copy(
          items = notes.items.filterNot { it.id == noteId },
          total = (notes.total - notes.items.count { it.id == noteId }).coerceAtLeast(0),
          selectedId = if (selected) null else notes.selectedId,
          detail = if (selected) null else notes.detail,
          draft = if (sameDraft) null else notes.draft,
          draftSavedVersion = if (sameDraft) 0 else notes.draftSavedVersion,
          draftSyncedVersion = if (sameDraft) 0 else notes.draftSyncedVersion,
          drafts = notes.drafts.filterNot { it.id == noteId },
        ))
      }
      loadNotes()
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      // Keep item visible if delete failed.
    }
  }
}

suspend fun GatewayViewModel.openNoteConversation(id: String, prompt: String? = null): String {
  draftWriteJob?.join()
  val gatewayId = mutableState.value.profile?.gatewayId
  if (mutableState.value.notes.draftSaving) {
    withTimeoutOrNull(10_000) { state.first { !it.notes.draftSaving } }
  }
  val notes = mutableState.value.notes
  if (notes.draft?.id == id && notes.draftConflict != null) {
    throw IllegalStateException("NOTE_CONFLICT")
  }
  val pendingDraft = notes.draft?.takeIf { it.id == id }
  var targetId = id
  if (pendingDraft != null) {
    if (pendingDraft.id.startsWith("local-") && pendingDraft.isBlankLocalDraft()) {
      throw IllegalStateException("EMPTY_NOTE")
    }
    if (pendingDraft.version != notes.draftSyncedVersion) {
      noteAutoSaveJob?.cancel()
      noteDraftJob?.cancelAndJoin()
      if (gatewayId != null && mutableState.value.profile?.gatewayId == gatewayId) {
        mutableState.update { it.copy(notes = it.notes.copy(draftSaving = true, draftError = false)) }
      }
      try {
        val syncResult = runInterruptible(Dispatchers.IO) {
          if (pendingDraft.id.startsWith("local-")) NoteSyncResult(noteRepository.create(pendingDraft), false)
          else noteRepository.sync(pendingDraft)
        }
        if (syncResult.conflict) {
          if (gatewayId != null && mutableState.value.profile?.gatewayId == gatewayId) {
            mutableState.update { it.copy(notes = it.notes.copy(draftSaving = false, draftConflict = syncResult.note)) }
          }
          throw IllegalStateException("NOTE_CONFLICT")
        }
        targetId = syncResult.note.id
        var keptNewerDraft: NoteDraft? = null
        if (gatewayId != null) {
          withContext(Dispatchers.IO) {
            noteDraftLock.withLock {
              val latest = mutableState.value.notes.draft?.takeIf { it.id == pendingDraft.id }
              if (latest != null && latest.version > pendingDraft.version) {
                val rebased = latest.copy(
                  id = targetId,
                  baseRemoteVersion = syncResult.note.remoteVersion ?: latest.baseRemoteVersion,
                )
                if (pendingDraft.id != targetId) noteDraftStore.remove(gatewayId, pendingDraft.id)
                noteDraftStore.save(gatewayId, rebased)
                keptNewerDraft = rebased
              } else {
                noteDraftStore.remove(gatewayId, pendingDraft.id)
              }
            }
          }
        }
        if (gatewayId != null && mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { current ->
            val cur = current.notes
            val remainingDrafts = cur.drafts.filterNot { it.id == pendingDraft.id || it.id == targetId }
            current.copy(notes = cur.copy(
              selectedId = targetId,
              detail = syncResult.note,
              draft = keptNewerDraft,
              draftSaving = false,
              draftSavedVersion = keptNewerDraft?.version ?: 0,
              draftSyncedVersion = 0,
              drafts = keptNewerDraft?.let { listOf(it) + remainingDrafts } ?: remainingDrafts,
            ))
          }
          loadNotes()
        }
      } catch (cancelled: CancellationException) {
        if (gatewayId != null && mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { it.copy(notes = it.notes.copy(draftSaving = false)) }
        }
        throw cancelled
      } catch (error: Exception) {
        if (gatewayId != null && mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { it.copy(notes = it.notes.copy(draftSaving = false, draftError = it.notes.draftConflict == null)) }
        }
        throw error
      }
    } else {
      var cleared = false
      if (gatewayId != null) {
        withContext(Dispatchers.IO) {
          noteDraftLock.withLock {
            val latest = mutableState.value.notes.draft?.takeIf { it.id == pendingDraft.id }
            if (latest == null || latest.version == pendingDraft.version) {
              noteDraftStore.remove(gatewayId, pendingDraft.id)
              cleared = true
            }
          }
        }
      }
      if (cleared && gatewayId != null && mutableState.value.profile?.gatewayId == gatewayId) {
        mutableState.update { current ->
          val cur = current.notes
          if (cur.draft?.id == pendingDraft.id && cur.draft.version == pendingDraft.version) {
            current.copy(notes = cur.copy(
              draft = null,
              draftSavedVersion = 0,
              draftSyncedVersion = 0,
              drafts = cur.drafts.filterNot { it.id == pendingDraft.id },
            ))
          } else current
        }
      }
    }
  }
  val conversationId = runInterruptible(Dispatchers.IO) {
    noteRepository.openConversation(targetId).also { cid ->
      if (!prompt.isNullOrBlank()) {
        conversations.saveComposerDraft(cid, prompt)
      }
    }
  }
  selectConversation(conversationId)
  return conversationId
}

internal fun GatewayViewModel.readProductFile(uri: Uri, optimizeImages: Boolean = false): Triple<String, String, ByteArray> {
  require(uri.scheme == "content") { "INVALID_ATTACHMENT_URI" }
  val resolver = getApplication<Application>().contentResolver
  val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
    ?.use { if (it.moveToFirst()) it.getString(0) else null }
    ?.substringAfterLast('/')?.substringAfterLast('\\')?.take(255)?.ifBlank { null }
    ?: "attachment"
  val mimeType = resolver.getType(uri)?.takeIf {
    it.matches(Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+"))
  } ?: "application/octet-stream"
  val canOptimize = optimizeImages && ai.xopc.mobile.gateway.ImageUploadOptimizer.isOptimizableRasterImage(mimeType, name)
  val maxReadBytes = if (canOptimize) ai.xopc.mobile.gateway.ImageUploadOptimizer.MAX_SOURCE_BYTES else 32 * 1024 * 1024
  val output = java.io.ByteArrayOutputStream()
  resolver.openInputStream(uri)?.use { input ->
    val buffer = ByteArray(8192)
    while (true) {
      val count = input.read(buffer)
      if (count < 0) break
      require(output.size() + count <= maxReadBytes) { "UPLOAD_LIMIT_32_MB" }
      output.write(buffer, 0, count)
    }
  } ?: throw IllegalStateException("ATTACHMENT_UNAVAILABLE")
  val rawBytes = output.toByteArray()
  if (canOptimize) {
    val prepared = ai.xopc.mobile.gateway.ImageUploadOptimizer.optimizeUriForQuality(
      resolver = resolver,
      uri = uri,
      name = name,
      mimeType = mimeType,
      rawBytes = rawBytes,
      hardMaxBytes = 32 * 1024 * 1024,
    )
    require(prepared.bytes.size <= 32 * 1024 * 1024) { "UPLOAD_LIMIT_32_MB" }
    return Triple(prepared.name, prepared.mimeType, prepared.bytes)
  }
  return Triple(name, mimeType, rawBytes)
}

@Volatile private var noteInsertAfterBlockIndex: Int = -1

fun GatewayViewModel.setNoteInsertAfterBlockIndex(index: Int) {
  noteInsertAfterBlockIndex = index
}

fun GatewayViewModel.toggleNoteTask(taskIndex: Int, checked: Boolean) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val notes = mutableState.value.notes
  val detail = notes.detail?.takeIf { it.id == notes.selectedId } ?: return
  val revision = detail.remoteVersion ?: return
  if (notes.draftSaving || notes.metadataBusy || notes.deleteBusy) return
  val updated = toggleMarkdownTaskAtIndex(detail.markdown, taskIndex, checked)
  if (updated == detail.markdown) return
  val optimistic = detail.copy(markdown = updated)
  val draft = NoteDraft(
    id = detail.id,
    title = detail.title,
    markdown = updated,
    mutationId = UUID.randomUUID().toString(),
    version = (notes.draft?.takeIf { it.id == detail.id }?.version ?: 0) + 1,
    baseRemoteVersion = revision,
  )
  mutableState.update { state ->
    state.copy(notes = state.notes.copy(detail = optimistic, detailError = false))
  }
  viewModelScope.launch {
    try {
      val result = runInterruptible(Dispatchers.IO) { noteRepository.sync(draft) }
      if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
      mutableState.update { state ->
        if (state.notes.selectedId != detail.id) state
        else state.copy(notes = state.notes.copy(detail = result.note, detailError = false))
      }
      loadNotes()
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        mutableState.update { state ->
          if (state.notes.selectedId != detail.id) state
          else state.copy(notes = state.notes.copy(detail = detail, detailError = true))
        }
      }
    }
  }
}

suspend fun GatewayViewModel.attachNoteFile(uri: Uri) {
  val (name, mime, bytes) = runInterruptible(Dispatchers.IO) { readProductFile(uri, optimizeImages = true) }
  attachNoteBytes(name, mime, bytes)
}

internal suspend fun GatewayViewModel.uploadSpaceFile(gatewayId: String, spaceId: String, directory: String,
  uri: Uri, replacementName: String?): ManagedFile = runInterruptible(Dispatchers.IO) {
  val (name, mime, bytes) = readProductFile(uri, optimizeImages = false)
  val uploadName = replacementName?.trim() ?: name.trim().map {
    if (it.isISOControl() || it in "/\\\"") '_' else it
  }.joinToString("").takeIf { it.isNotBlank() && it != "." && it != ".." } ?: "attachment"
  session.withActiveGateway(gatewayId) { fileRepository.upload(spaceId, directory, uploadName, mime, bytes) }
}

suspend fun GatewayViewModel.attachNoteVoice(bytes: ByteArray, durationSeconds: Int) {
  require(durationSeconds in 1..600 && bytes.size in 1..(20 * 1024 * 1024)) {
    "INVALID_VOICE_ATTACHMENT"
  }
  attachNoteBytes("voice.m4a", "audio/mp4", bytes, durationSeconds)
}

internal suspend fun GatewayViewModel.attachNoteBytes(name: String, mimeType: String, bytes: ByteArray,
  durationSeconds: Int? = null) {
  val initial = mutableState.value.notes
  val localDraft = initial.draft?.takeIf { it.id.startsWith("local-") }
  if (localDraft != null) {
    require(localDraft.title.isNotBlank() || localDraft.markdown.isNotBlank()) {
      "EMPTY_NOTE"
    }
    if (!initial.draftSaving) submitNoteDraft()
    withTimeoutOrNull(30_000) { state.first { current ->
      val notes = current.notes
      notes.draftError || (notes.draft?.id != localDraft.id &&
        notes.draft?.baseRemoteVersion?.let { it > 0 } == true &&
        notes.detail?.id == notes.draft.id && !notes.draftSaving)
    } } ?: throw IllegalStateException("NOTE_SAVE_PENDING")
    require(!mutableState.value.notes.draftError) { "NOTE_SAVE_FAILED" }
  }
  val notes = mutableState.value.notes
  val note = notes.detail?.takeIf { it.id == notes.selectedId }
    ?: throw IllegalStateException("NOTE_UNAVAILABLE")
  require(notes.draft?.id == note.id && note.remoteVersion != null) { "SAVE_NOTE_FIRST" }
  if (notes.draft.version != notes.draftSyncedVersion && !notes.draftSaving) submitNoteDraft()
  withTimeoutOrNull(30_000) { state.first { current ->
    val draft = current.notes.draft
    current.notes.selectedId == note.id && draft?.id == note.id &&
      draft.version == current.notes.draftSyncedVersion && !current.notes.draftSaving
  } } ?: throw IllegalStateException("NOTE_SAVE_PENDING")
  val attachment = runInterruptible(Dispatchers.IO) {
    noteRepository.addMedia(note.id, name, mimeType, bytes,
      UUID.randomUUID().toString(), durationSeconds)
  }
  val latest = mutableState.value.notes
  if (latest.selectedId != note.id || latest.draft?.id != note.id) return
  mutableState.update { current -> current.copy(notes = current.notes.copy(
    detail = current.notes.detail?.takeIf { it.id == note.id }?.let {
      it.copy(attachments = it.attachments + attachment)
    } ?: current.notes.detail)) }
  val escaped = attachment.fileName.replace("\\", "\\\\")
    .replace("[", "\\[").replace("]", "\\]")
  val target = "xopc-attachment://notes/${note.id}/${attachment.id}"
  val markdown = if (attachment.type == "image") "![$escaped]($target)"
    else "[$escaped]($target)"
  val updatedMarkdown = insertAttachmentMarkdownAtBlock(
    latest.draft.markdown,
    markdown,
    noteInsertAfterBlockIndex,
  )
  changeNoteDraft(latest.draft.title, updatedMarkdown)
}

suspend fun GatewayViewModel.noteAttachmentBytes(noteId: String, attachmentId: String): ByteArray =
  runInterruptible(Dispatchers.IO) { noteRepository.mediaBytes(noteId, attachmentId) }


internal fun GatewayViewModel.scheduleNoteAutoSave(gatewayId: String, draft: NoteDraft) {
  noteAutoSaveJob?.cancel()
  noteAutoSaveJob = viewModelScope.launch {
    delay(650)
    val current = mutableState.value.notes
    val active = current.draft
    if (mutableState.value.profile?.gatewayId == gatewayId && active?.id == draft.id &&
      active.version == draft.version && current.draftConflict == null &&
      !current.draftSaving) submitNoteDraft()
  }
}

fun GatewayViewModel.saveNoteDraft() {
  if (mutableState.value.profile == null || mutableState.value.notes.draft == null) return
  noteCloseAfterSave = true
  submitNoteDraft()
}

internal fun GatewayViewModel.submitNoteDraft() {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val notes = mutableState.value.notes
  val draft = notes.draft ?: return
  if (notes.draftSaving || notes.draftConflict != null) return
  if (draft.version == notes.draftSyncedVersion ||
    (draft.baseRemoteVersion > 0 && notes.detail?.let { remote ->
      remote.id == draft.id && remote.remoteVersion == draft.baseRemoteVersion &&
        remote.title == draft.title && remote.markdown == draft.markdown
    } == true)) {
    if (!noteCloseAfterSave) return
    mutableState.update { it.copy(notes = it.notes.copy(draftSaving = true, draftError = false)) }
    viewModelScope.launch {
      try {
        withContext(Dispatchers.IO) { noteDraftLock.withLock {
          val latest = mutableState.value.notes.draft
          if (latest?.id == draft.id && latest.version > draft.version)
            noteDraftStore.save(gatewayId, latest)
          else noteDraftStore.remove(gatewayId, draft.id)
        } }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update { state ->
          val active = state.notes.draft
          if (active?.id == draft.id && active.version > draft.version)
            state.copy(notes = state.notes.copy(draftSaving = false))
          else state.copy(notes = state.notes.copy(draft = null, draftSaving = false,
            draftSavedVersion = 0, draftSyncedVersion = 0, createdNoteId = draft.id,
            drafts = state.notes.drafts.filterNot { saved -> saved.id == draft.id }))
        }
        val latest = mutableState.value.notes.draft
        if (latest?.id == draft.id && latest.version > draft.version)
          scheduleNoteAutoSave(gatewayId, latest)
        else noteCloseAfterSave = false
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(draftError = true))
        }
      }
    }
    return
  }
  if (draft.id.startsWith("local-") && draft.title.isBlank() && draft.markdown.isBlank()) return
  noteAutoSaveJob?.cancel()
  mutableState.update { it.copy(notes = it.notes.copy(draftSaving = true, draftError = false)) }
  viewModelScope.launch {
    try {
      noteDraftJob?.cancelAndJoin()
      withContext(Dispatchers.IO) { noteDraftLock.withLock {
        val latest = mutableState.value.notes.draft?.takeIf { it.id == draft.id &&
          it.version >= draft.version } ?: draft
        noteDraftStore.save(gatewayId, latest)
      } }
      val result = runInterruptible(Dispatchers.IO) {
        if (draft.id.startsWith("local-")) NoteSyncResult(noteRepository.create(draft), false)
        else noteRepository.sync(draft)
      }
      if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
      if (result.conflict) {
        mutableState.update {
          it.copy(notes = it.notes.copy(draftSaving = false, draftConflict = result.note))
        }
        noteCloseAfterSave = false
        return@launch
      }
      val nextMutationId = UUID.randomUUID().toString()
      val closeRequested = noteCloseAfterSave
      mutableState.update { state ->
        state.copy(notes = applyNoteSave(state.notes, draft, result.note,
          nextMutationId, closeRequested))
      }
      val persistedVersion = withContext(Dispatchers.IO) { noteDraftLock.withLock {
        val latest = mutableState.value.notes
        val remaining = latest.draft?.takeIf { it.id == result.note.id &&
          it.version > latest.draftSyncedVersion }
        noteDraftStore.replaceAfterSave(gatewayId, draft.id, remaining)
        remaining?.version
      } }
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(notes = it.notes.copy(draftSaving = false,
          draftSavedVersion = if (persistedVersion != null &&
            it.notes.draft?.version == persistedVersion) persistedVersion
            else it.notes.draftSavedVersion))
      }
      val latest = mutableState.value.notes.draft
      if (latest != null && latest.version > mutableState.value.notes.draftSyncedVersion) {
        scheduleNoteAutoSave(gatewayId, latest)
      } else {
        noteCloseAfterSave = false
      }
      loadNotes()
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(notes = it.notes.copy(draftSaving = false, draftError = true))
      }
      noteCloseAfterSave = false
    }
  }
}

fun GatewayViewModel.resolveNoteConflict(useLocal: Boolean) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val notes = mutableState.value.notes
  val draft = notes.draft ?: return
  val remote = notes.draftConflict ?: return
  val revision = remote.remoteVersion ?: return
  if (draft.id != remote.id || notes.draftSaving) return
  mutableState.update { it.copy(notes = it.notes.copy(draftSaving = true, draftError = false)) }
  viewModelScope.launch {
    try {
      if (useLocal) {
        val rebased = draft.copy(baseRemoteVersion = revision, version = draft.version + 1)
        withContext(Dispatchers.IO) { noteDraftLock.withLock { noteDraftStore.save(gatewayId, rebased) } }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(draft = rebased, draftSaving = false, draftConflict = null,
            draftSavedVersion = rebased.version,
            drafts = it.notes.drafts.map { saved -> if (saved.id == rebased.id) rebased else saved }))
        }
        noteCloseAfterSave = false
        submitNoteDraft()
      } else {
        withContext(Dispatchers.IO) { noteDraftLock.withLock { noteDraftStore.remove(gatewayId, draft.id) } }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(draft = null, draftSaving = false, draftConflict = null,
            draftSavedVersion = 0, draftSyncedVersion = 0, detail = remote,
            createdNoteId = remote.id,
            drafts = it.notes.drafts.filterNot { saved -> saved.id == draft.id }))
        }
        noteCloseAfterSave = false
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(notes = it.notes.copy(draftSaving = false, draftError = true))
      }
    }
  }
}

fun GatewayViewModel.noteCreationNavigationHandled(id: String) {
  mutableState.update { state ->
    if (state.notes.createdNoteId == id) state.copy(notes = state.notes.copy(createdNoteId = null))
    else state
  }
}

fun GatewayViewModel.loadMoreNotes() {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val notes = current.notes
  if (notes.gatewayId != gatewayId || notes.loading || notes.loadingMore || !notes.hasMore) return
  notesJob?.cancel()
  val revision = ++notesRevision
  mutableState.update { it.copy(notes = it.notes.copy(loadingMore = true, moreError = false)) }
  notesJob = viewModelScope.launch {
    try {
      val page = runInterruptible(Dispatchers.IO) {
        noteRepository.list(notes.search, notes.status, notes.items.size)
      }
      if (revision == notesRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        val existing = it.notes.items
        it.copy(notes = it.notes.copy(items = existing + page.items.filter { next ->
          existing.none { old -> old.id == next.id }
        }, total = page.total, hasMore = page.hasMore, loadingMore = false))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == notesRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(notes = it.notes.copy(loadingMore = false, moreError = true))
      }
    }
  }
}

internal fun beginOpenNoteState(
  current: NotesUiState,
  gatewayId: String,
  id: String,
): NotesUiState {
  val previous = current.takeIf { it.gatewayId == gatewayId } ?: NotesUiState(gatewayId = gatewayId)
  return previous.copy(
    selectedId = id,
    detail = null,
    detailLoading = true,
    detailError = false,
    metadataError = false,
    history = emptyList(),
    historyLoading = false,
    historyError = false,
    snapshot = null,
    snapshotLoading = false,
    snapshotError = false,
    restoreBusy = false,
    restoreError = false,
    restoredSnapshotId = null,
    deleteError = false,
    deletedNoteId = null,
    share = null,
    shareError = false,
  )
}

internal fun applyOpenNoteResult(
  state: ConnectionUiState,
  gatewayId: String,
  id: String,
  revision: Int,
  currentRevision: Int,
  detail: NoteDetail,
): ConnectionUiState {
  if (revision != currentRevision ||
    state.profile?.gatewayId != gatewayId ||
    state.notes.gatewayId != gatewayId ||
    state.notes.selectedId != id) return state
  return state.copy(notes = state.notes.copy(
    detail = detail,
    detailLoading = false,
    detailError = false,
  ))
}

internal fun applyOpenNoteFailure(
  state: ConnectionUiState,
  gatewayId: String,
  id: String,
  revision: Int,
  currentRevision: Int,
): ConnectionUiState {
  if (revision != currentRevision ||
    state.profile?.gatewayId != gatewayId ||
    state.notes.gatewayId != gatewayId ||
    state.notes.selectedId != id) return state
  return state.copy(notes = state.notes.copy(
    detailLoading = false,
    detailError = true,
  ))
}

fun GatewayViewModel.openNote(id: String) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  noteDetailJob?.cancel()
  noteHistoryJob?.cancel()
  noteSnapshotJob?.cancel()
  noteRestoreJob?.cancel()
  val revision = ++noteDetailRevision
  mutableState.update { state ->
    state.copy(notes = beginOpenNoteState(state.notes, gatewayId, id))
  }
  noteDetailJob = viewModelScope.launch {
    try {
      val detail = runInterruptible(Dispatchers.IO) { noteRepository.detail(id) }
      mutableState.update { state ->
        applyOpenNoteResult(state, gatewayId, id, revision, noteDetailRevision, detail)
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      mutableState.update { state ->
        applyOpenNoteFailure(state, gatewayId, id, revision, noteDetailRevision)
      }
    }
  }
}

fun GatewayViewModel.loadNoteHistory() {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val id = mutableState.value.notes.detail?.id?.takeIf { it == mutableState.value.notes.selectedId }
    ?: return
  noteHistoryJob?.cancel()
  noteSnapshotJob?.cancel()
  mutableState.update { it.copy(notes = it.notes.copy(historyLoading = true,
    historyError = false, snapshot = null, snapshotLoading = false, snapshotError = false)) }
  noteHistoryJob = viewModelScope.launch {
    try {
      val entries = runInterruptible(Dispatchers.IO) { noteRepository.history(id) }
      if (mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.notes.selectedId == id) mutableState.update {
        it.copy(notes = it.notes.copy(history = entries, historyLoading = false))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.notes.selectedId == id) mutableState.update {
        it.copy(notes = it.notes.copy(historyLoading = false, historyError = true))
      }
    }
  }
}

fun GatewayViewModel.loadNoteSnapshot(timestamp: Long) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val notes = mutableState.value.notes
  val id = notes.detail?.id?.takeIf { it == notes.selectedId } ?: return
  if (notes.history.none { it.timestamp == timestamp }) return
  noteSnapshotJob?.cancel()
  mutableState.update { it.copy(notes = it.notes.copy(snapshot = null,
    snapshotLoading = true, snapshotError = false)) }
  noteSnapshotJob = viewModelScope.launch {
    try {
      val snapshot = runInterruptible(Dispatchers.IO) { noteRepository.snapshot(id, timestamp) }
      if (mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.notes.selectedId == id) mutableState.update {
        it.copy(notes = it.notes.copy(snapshot = snapshot, snapshotLoading = false))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.notes.selectedId == id) mutableState.update {
        it.copy(notes = it.notes.copy(snapshotLoading = false, snapshotError = true))
      }
    }
  }
}

fun GatewayViewModel.restoreNoteSnapshotToDraft() {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val notes = mutableState.value.notes
  val detail = notes.detail?.takeIf { it.id == notes.selectedId } ?: return
  val snapshot = notes.snapshot?.takeIf { it.noteId == detail.id } ?: return
  if (detail.remoteVersion == null) return
  if (notes.restoreBusy || notes.draftSaving || notes.metadataBusy) return
  noteDraftJob?.cancel()
  noteAutoSaveJob?.cancel()
  noteCloseAfterSave = false
  mutableState.update { it.copy(notes = it.notes.copy(restoreBusy = true, restoreError = false)) }
  noteRestoreJob = viewModelScope.launch {
    try {
      val restored = withContext(Dispatchers.IO) { noteDraftLock.withLock {
        val previous = noteDraftStore.load(gatewayId, detail.id)
        restoredNoteDraft(detail, snapshot, previous, UUID.randomUUID().toString()).also {
          if (it.needsSync) noteDraftStore.save(gatewayId, it.draft)
          else noteDraftStore.remove(gatewayId, detail.id)
        }
      } }
      if (mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.notes.selectedId == detail.id) {
        mutableState.update { state -> state.copy(notes = state.notes.copy(
          draft = restored.draft, draftSavedVersion = restored.draft.version,
          draftSyncedVersion = if (restored.needsSync) 0 else restored.draft.version,
          draftConflict = null, draftError = false, draftLoading = false,
          drafts = (if (restored.needsSync) listOf(restored.draft) else emptyList()) +
            state.notes.drafts.filterNot { it.id == restored.draft.id },
          restoreBusy = false, restoredSnapshotId = detail.id)) }
        if (restored.needsSync) scheduleNoteAutoSave(gatewayId, restored.draft)
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(notes = it.notes.copy(restoreBusy = false, restoreError = true))
      }
    }
  }
}

fun GatewayViewModel.noteSnapshotRestorationHandled(id: String) {
  mutableState.update { state -> if (state.notes.restoredSnapshotId == id)
    state.copy(notes = state.notes.copy(restoredSnapshotId = null)) else state }
}

fun GatewayViewModel.updateNoteMetadata(patch: NoteMetadataPatch) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val current = mutableState.value.notes
  val note = current.detail?.takeIf { it.id == current.selectedId } ?: return
  if (current.metadataBusy || current.draftSaving ||
    current.draft?.takeIf { it.id == note.id && it.version != current.draftSyncedVersion } != null) return
  mutableState.update { it.copy(notes = it.notes.copy(metadataBusy = true, metadataError = false)) }
  viewModelScope.launch {
    try {
      val updated = runInterruptible(Dispatchers.IO) { noteRepository.updateMetadata(note, patch) }
      if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
      withContext(Dispatchers.IO) { noteDraftLock.withLock {
        val notes = mutableState.value.notes
        val clean = notes.draft?.takeIf { it.id == note.id && it.version == notes.draftSyncedVersion }
        if (clean != null) noteDraftStore.remove(gatewayId, note.id)
      } }
      mutableState.update { state ->
        val notes = state.notes
        state.copy(notes = notes.copy(
          detail = if (notes.selectedId == note.id) updated else notes.detail,
          draft = notes.draft?.let { active ->
            if (active.id == note.id && active.version == notes.draftSyncedVersion)
              active.copy(baseRemoteVersion = updated.remoteVersion ?: active.baseRemoteVersion) else active
          },
          items = notes.items.map { item -> if (item.id == note.id) item.copy(
            title = updated.title, status = updated.status, pinned = updated.pinned,
            tags = updated.tags, updatedAt = updated.updatedAt) else item },
          metadataBusy = false))
      }
      loadNotes()
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        val latest = try { runInterruptible(Dispatchers.IO) { noteRepository.detail(note.id) } }
          catch (_: Exception) { null }
        mutableState.update { state -> state.copy(notes = state.notes.copy(
          detail = if (state.notes.selectedId == note.id) latest ?: state.notes.detail else state.notes.detail,
          metadataBusy = false, metadataError = true)) }
      }
    }
  }
}

fun GatewayViewModel.deleteNote() {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val current = mutableState.value.notes
  val note = current.detail?.takeIf { it.id == current.selectedId } ?: return
  val revision = note.remoteVersion ?: return
  if (current.deleteBusy || current.metadataBusy || current.draftSaving ||
    current.restoreBusy || current.draft?.takeIf {
      it.id == note.id && it.version != current.draftSyncedVersion
    } != null) {
    mutableState.update { it.copy(notes = it.notes.copy(deleteError = true)) }
    return
  }
  val command = pendingNoteDeletion?.takeIf { it.gatewayId == gatewayId &&
    it.id == note.id && it.revision == revision }
    ?: PendingNoteDeletion(gatewayId, note.id, revision, UUID.randomUUID().toString())
  pendingNoteDeletion = command
  mutableState.update { it.copy(notes = it.notes.copy(deleteBusy = true, deleteError = false)) }
  viewModelScope.launch {
    try {
      runInterruptible(Dispatchers.IO) { noteRepository.delete(note, command.mutationId) }
      withContext(Dispatchers.IO) { noteDraftLock.withLock { noteDraftStore.remove(gatewayId, note.id) } }
      pendingNoteDeletion = null
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        if (mutableState.value.notes.selectedId == note.id) {
          ++noteDetailRevision
          noteDetailJob?.cancel()
          noteHistoryJob?.cancel()
          noteSnapshotJob?.cancel()
        }
        mutableState.update { state ->
          val notes = state.notes
          val selected = notes.selectedId == note.id
          val sameDraft = notes.draft?.id == note.id
          state.copy(notes = notes.copy(
            items = notes.items.filterNot { it.id == note.id },
            total = (notes.total - notes.items.count { it.id == note.id }).coerceAtLeast(0),
            selectedId = if (selected) null else notes.selectedId,
            detail = if (selected) null else notes.detail,
            draft = if (sameDraft) null else notes.draft,
            drafts = notes.drafts.filterNot { it.id == note.id },
            draftSavedVersion = if (sameDraft) 0 else notes.draftSavedVersion,
            draftSyncedVersion = if (sameDraft) 0 else notes.draftSyncedVersion,
            history = if (selected) emptyList() else notes.history,
            snapshot = if (selected) null else notes.snapshot,
            deleteBusy = false, deleteError = false,
            deletedNoteId = if (selected) note.id else notes.deletedNoteId))
        }
        loadNotes()
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        val latest = try { runInterruptible(Dispatchers.IO) { noteRepository.detail(note.id) } }
          catch (error: CancellationException) { throw error }
          catch (_: Exception) { null }
        if (latest != null && latest.remoteVersion != revision) pendingNoteDeletion = null
        mutableState.update { state -> state.copy(notes = state.notes.copy(
          detail = if (state.notes.selectedId == note.id) latest ?: state.notes.detail else state.notes.detail,
          deleteBusy = false, deleteError = true)) }
        loadNotes()
      }
    }
  }
}

fun GatewayViewModel.noteDeletionHandled(id: String) {
  mutableState.update { state -> if (state.notes.deletedNoteId == id)
    state.copy(notes = state.notes.copy(deletedNoteId = null)) else state }
}

fun GatewayViewModel.shareNote() {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val notes = mutableState.value.notes
  val note = notes.detail?.takeIf { it.id == notes.selectedId } ?: return
  if (notes.shareBusy || notes.metadataBusy || notes.deleteBusy || notes.draftSaving ||
    notes.draft?.takeIf { it.id == note.id && it.version != notes.draftSyncedVersion } != null) {
    mutableState.update { it.copy(notes = it.notes.copy(shareError = true)) }
    return
  }
  mutableState.update { it.copy(notes = it.notes.copy(shareBusy = true, shareError = false, share = null)) }
  viewModelScope.launch {
    try {
      val result = runInterruptible(Dispatchers.IO) { noteRepository.share(note) }
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update { state ->
        state.copy(notes = state.notes.copy(shareBusy = false,
          share = if (state.notes.selectedId == note.id) result else null))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        val latest = try { runInterruptible(Dispatchers.IO) { noteRepository.detail(note.id) } }
          catch (error: CancellationException) { throw error }
          catch (_: Exception) { null }
        mutableState.update { state -> state.copy(notes = state.notes.copy(
          detail = if (state.notes.selectedId == note.id) latest ?: state.notes.detail else state.notes.detail,
          shareBusy = false, shareError = state.notes.selectedId == note.id)) }
      }
    }
  }
}

fun GatewayViewModel.dismissNoteShare() {
  mutableState.update { it.copy(notes = it.notes.copy(share = null, shareError = false)) }
}

