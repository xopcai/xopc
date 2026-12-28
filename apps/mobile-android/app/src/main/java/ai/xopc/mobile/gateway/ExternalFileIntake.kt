package ai.xopc.mobile.gateway

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.AtomicFile
import androidx.core.content.IntentCompat
import java.io.File
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import org.json.JSONObject

data class ExternalFileBatch(val id: String, val createdAt: Long, val files: List<ChatAttachment>,
  val errors: List<String>, val targetGateway: String? = null, val targetDevice: String? = null,
  val targetConversation: String? = null, val state: String = ExternalFileIntake.STATE_READY)

/** Capture transient URI grants immediately; keep bytes encrypted in the attachment store. */
class ExternalFileIntake private constructor(context: Context) {
  private val app = context.applicationContext
  private val attachments = ChatAttachmentStore(app)
  private val directory = File(app.filesDir, "external-intake").apply { mkdirs() }
  private val mutableBatches = MutableStateFlow<List<ExternalFileBatch>>(emptyList())
  val batches = mutableBatches.asStateFlow()

  @Synchronized
  fun refresh() {
    val pending = directory.listFiles().orEmpty().filter { it.extension == "json" }.mapNotNull { file ->
      runCatching {
        val data = JSONObject(AtomicFile(file).readFully().toString(Charsets.UTF_8))
        val id = UUID.fromString(data.getString("id")).toString()
        val state = data.optString("state", STATE_READY).ifBlank { STATE_READY }
        val storedFiles = attachments.list(STAGING_GATEWAY, id)
        val rawErrors = data.getJSONArray("errors").let { list -> (0 until list.length()).map { list.getString(it) } }
        val normalizedErrors = if (state == STATE_STAGING && rawErrors.isEmpty()) {
          listOf(INTERRUPTED_ERROR)
        } else {
          rawErrors
        }
        ExternalFileBatch(id, data.getLong("createdAt"), storedFiles, normalizedErrors,
          data.optString("gateway").ifBlank { null }, data.optString("device").ifBlank { null },
          data.optString("conversation").ifBlank { null }, state)
      }.getOrNull()
    }
    val now = System.currentTimeMillis()
    val (discarded, valid) = pending.partition { batch ->
      batch.targetConversation == null && (now - batch.createdAt > 86_400_000 ||
        (batch.files.isEmpty() && batch.errors == listOf("File: $UNSUPPORTED_CONTENT_URI")))
    }
    discarded.forEach { batch ->
      attachments.removeConversation(STAGING_GATEWAY, batch.id); manifest(batch.id).delete()
    }
    mutableBatches.value = valid.sortedBy { it.createdAt }
  }

  @Synchronized
  fun capture(intent: Intent) {
    if (intent.action !in setOf(Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE, Intent.ACTION_VIEW)) return
    val uris = linkedSetOf<Uri>()
    if (intent.action == Intent.ACTION_VIEW) {
      intent.data?.takeIf { it.scheme == ContentResolver.SCHEME_CONTENT }?.let(uris::add)
    }
    if (intent.action == Intent.ACTION_SEND) IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let(uris::add)
    if (intent.action == Intent.ACTION_SEND_MULTIPLE) IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let(uris::addAll)
    intent.clipData?.let { clip -> for (index in 0 until clip.itemCount) clip.getItemAt(index).uri?.let(uris::add) }
    val sharedText = if (intent.action == Intent.ACTION_SEND) {
      intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim()?.takeIf(String::isNotEmpty)
        ?: intent.clipData?.let { clip ->
          (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).text?.toString()?.trim()?.takeIf(String::isNotEmpty) }
            .joinToString("\n").takeIf(String::isNotEmpty)
        }
    } else null
    if (uris.isEmpty() && sharedText == null) return
    val id = UUID.randomUUID().toString()
    val errors = mutableListOf<String>()
    val createdAt = System.currentTimeMillis()
    save(ExternalFileBatch(id, createdAt, emptyList(), listOf(INTERRUPTED_ERROR), state = STATE_STAGING))
    if (sharedText != null && uris.isEmpty()) {
      try {
        val subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString()?.trim()
          ?.replace(Regex("[^A-Za-z0-9._\\-\\u4E00-\\u9FFF ]+"), "_")
          ?.take(64)
          ?.ifBlank { null }
        val fileName = (subject ?: "shared-text") + ".txt"
        attachments.addBytes(STAGING_GATEWAY, id, fileName, "text/plain", sharedText.toByteArray(Charsets.UTF_8))
      } catch (error: Exception) {
        errors += "Shared text: ${error.message}"
      }
    }
    uris.forEach { uri ->
      try {
        require(uri.scheme == ContentResolver.SCHEME_CONTENT) { UNSUPPORTED_CONTENT_URI }
        val authority = uri.authority.orEmpty()
        val provider = app.packageManager.resolveContentProvider(authority, 0)
        require(provider != null && provider.applicationInfo.uid != android.os.Process.myUid() &&
          authority != "${app.packageName}.camera-capture") {
          "Internal provider URIs cannot be shared externally"
        }
        app.contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
          val stat = android.system.Os.fstat(afd.parcelFileDescriptor.fileDescriptor)
          require(stat.st_uid != android.os.Process.myUid() && !android.system.OsConstants.S_ISFIFO(stat.st_mode)) {
            "Rejected unsafe file descriptor"
          }
        } ?: throw IllegalArgumentException("ATTACHMENT_UNAVAILABLE")
        attachments.import(STAGING_GATEWAY, id, uri)
      } catch (error: Exception) { errors += "${uri.lastPathSegment?.take(80) ?: "File"}: ${error.message}" }
    }
    save(ExternalFileBatch(id, createdAt, attachments.list(STAGING_GATEWAY, id), errors, state = STATE_READY))
    refresh()
  }

  @Synchronized
  fun bind(batch: ExternalFileBatch, gateway: String, device: String, conversation: String) {
    val saved = mutableBatches.value.firstOrNull { it.id == batch.id } ?: error("INTAKE_NOT_FOUND")
    require(saved.targetGateway == null || saved.targetGateway == gateway && saved.targetDevice == device && saved.targetConversation == conversation) { "INTAKE_TARGET_CHANGED" }
    save(saved.copy(targetGateway = gateway, targetDevice = device, targetConversation = conversation)); refresh()
  }

  @Synchronized
  fun commit(batch: ExternalFileBatch, gateway: String, conversation: String): List<ChatAttachment> {
    try { return attachments.appendIntake(batch.id, gateway, conversation) }
    catch (error: IllegalArgumentException) {
      if (error.message in setOf("ATTACHMENT_LIMIT_10", "ATTACHMENT_TOTAL_LIMIT_40_MB")) {
        save(batch.copy(targetGateway = null, targetDevice = null, targetConversation = null)); refresh()
      }
      throw error
    }
  }

  @Synchronized
  fun dismiss(id: String) {
    // Remove the manifest first: a crash must never expose an already completed batch again.
    manifest(id).delete(); attachments.removeConversation(STAGING_GATEWAY, id); refresh()
  }

  private fun manifest(id: String): AtomicFile = AtomicFile(File(directory, "${UUID.fromString(id)}.json"))
  private fun save(batch: ExternalFileBatch) {
    val file = manifest(batch.id)
    val stream = file.startWrite()
    try {
      stream.write(JSONObject().put("id", batch.id).put("createdAt", batch.createdAt)
        .put("state", batch.state)
        .put("errors", JSONArray(batch.errors)).put("gateway", batch.targetGateway ?: "")
        .put("device", batch.targetDevice ?: "").put("conversation", batch.targetConversation ?: "")
        .toString().toByteArray(Charsets.UTF_8))
      file.finishWrite(stream)
    } catch (error: Exception) { file.failWrite(stream); throw error }
  }

  companion object {
    const val STAGING_GATEWAY = "00000000-0000-4000-8000-000000000001"
    const val STATE_STAGING = "staging"
    const val STATE_READY = "ready"
    private const val INTERRUPTED_ERROR = "File import was interrupted. Share any missing files again."
    private const val UNSUPPORTED_CONTENT_URI = "Only shared content URIs are supported"
    @Volatile private var instance: ExternalFileIntake? = null
    fun get(context: Context): ExternalFileIntake = instance ?: synchronized(this) {
      instance ?: ExternalFileIntake(context).also { instance = it }
    }
  }
}
