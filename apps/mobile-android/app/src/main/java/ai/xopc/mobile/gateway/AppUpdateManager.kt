package ai.xopc.mobile.gateway

import ai.xopc.mobile.BuildConfig
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.URI
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

data class AppUpdateMetadata(
  val channel: String,
  val packageName: String,
  val versionCode: Long,
  val versionName: String,
  val minSdk: Int,
  val sizeBytes: Long,
  val sha256: String,
  val downloadPath: String,
  val releaseNotesUrl: String,
)

enum class AppUpdateErrorKind {
  CHECK_FAILED,
  DOWNLOAD_FAILED,
  VERIFICATION_FAILED,
  INSTALL_FAILED,
  UNAVAILABLE,
}

sealed interface AppUpdateStatus {
  data object Idle : AppUpdateStatus
  data object Checking : AppUpdateStatus
  data object UpToDate : AppUpdateStatus
  data class Available(val update: AppUpdateMetadata) : AppUpdateStatus
  data class Downloading(
    val update: AppUpdateMetadata,
    val downloadedBytes: Long,
    val totalBytes: Long,
  ) : AppUpdateStatus {
    val percent: Int
      get() = if (totalBytes > 0L) ((downloadedBytes * 100L) / totalBytes).toInt().coerceIn(0, 100) else 0
  }
  data class ReadyToInstall(
    val update: AppUpdateMetadata,
    val apkFile: File,
  ) : AppUpdateStatus
  data class Error(
    val kind: AppUpdateErrorKind,
    val update: AppUpdateMetadata? = null,
  ) : AppUpdateStatus
}

data class AppUpdateUiState(
  val enabled: Boolean = false,
  val status: AppUpdateStatus = AppUpdateStatus.Idle,
  val dismissedVersionCode: Long? = null,
  val manualCheckTriggered: Boolean = false,
  val needsUnknownSourcesPermission: Boolean = false,
) {
  val bannerVisible: Boolean
    get() = enabled && when (val s = status) {
      is AppUpdateStatus.Available -> dismissedVersionCode != s.update.versionCode
      is AppUpdateStatus.Downloading -> true
      is AppUpdateStatus.ReadyToInstall -> dismissedVersionCode != s.update.versionCode
      is AppUpdateStatus.Error -> s.update != null && s.kind != AppUpdateErrorKind.CHECK_FAILED
      else -> false
    }
}

interface AppUpdatePreferenceStore {
  fun lastCheckedAtMs(): Long
  fun writeLastCheckedAtMs(timestampMs: Long)
  fun dismissedVersionCode(): Long?
  fun writeDismissedVersionCode(versionCode: Long?)
}

internal class SharedPrefsAppUpdateStore(context: Context) : AppUpdatePreferenceStore {
  private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  override fun lastCheckedAtMs(): Long = prefs.getLong(KEY_LAST_CHECKED_AT, 0L)

  override fun writeLastCheckedAtMs(timestampMs: Long) {
    prefs.edit().putLong(KEY_LAST_CHECKED_AT, timestampMs).apply()
  }

  override fun dismissedVersionCode(): Long? {
    val raw = prefs.getLong(KEY_DISMISSED_VERSION, -1L)
    return raw.takeIf { it > 0L }
  }

  override fun writeDismissedVersionCode(versionCode: Long?) {
    prefs.edit().apply {
      if (versionCode == null || versionCode <= 0L) remove(KEY_DISMISSED_VERSION)
      else putLong(KEY_DISMISSED_VERSION, versionCode)
    }.apply()
  }

  companion object {
    private const val PREFS_NAME = "xopc_app_update_prefs"
    private const val KEY_LAST_CHECKED_AT = "last_checked_at_ms"
    private const val KEY_DISMISSED_VERSION = "dismissed_version_code"
  }
}

interface AppUpdateInstallerBridge {
  fun canRequestPackageInstalls(): Boolean
  fun openUnknownSourcesSettings(): Boolean
  fun launchPackageInstaller(apkFile: File): Boolean
}

internal class AndroidAppUpdateInstaller(private val context: Context) : AppUpdateInstallerBridge {
  private val appContext = context.applicationContext

  override fun canRequestPackageInstalls(): Boolean =
    runCatching { appContext.packageManager.canRequestPackageInstalls() }.getOrDefault(false)

  override fun openUnknownSourcesSettings(): Boolean = runCatching {
    val intent = Intent(
      Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
      Uri.parse("package:${appContext.packageName}"),
    ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    appContext.startActivity(intent)
    true
  }.getOrDefault(false)

  override fun launchPackageInstaller(apkFile: File): Boolean = runCatching {
    val authority = "${appContext.packageName}.camera-capture"
    val contentUri = FileProvider.getUriForFile(appContext, authority, apkFile)
    val intent = Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(contentUri, APK_MIME_TYPE)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    appContext.startActivity(intent)
    true
  }.getOrDefault(false)

  companion object {
    private const val APK_MIME_TYPE = "application/vnd.android.package-archive"
  }
}

data class AppUpdateConfig(
  val enabled: Boolean,
  val autoCheckEnabled: Boolean,
  val channel: String,
  val apiBaseUrl: String,
  val packageName: String,
  val currentVersionCode: Long,
  val currentSdkInt: Int,
  val cacheDir: File,
  val checkDelayMs: Long = DEFAULT_CHECK_DELAY_MS,
  val checkIntervalMs: Long = DEFAULT_CHECK_INTERVAL_MS,
) {
  companion object {
    const val DEFAULT_CHECK_DELAY_MS: Long = 15_000L
    const val DEFAULT_CHECK_INTERVAL_MS: Long = 4L * 3600L * 1000L

    fun fromContext(context: Context): AppUpdateConfig {
      val appContext = context.applicationContext
      val packageInfo = runCatching {
        @Suppress("DEPRECATION")
        appContext.packageManager.getPackageInfo(appContext.packageName, 0)
      }.getOrNull()
      val versionCode = if (packageInfo != null) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) packageInfo.longVersionCode
        else @Suppress("DEPRECATION") packageInfo.versionCode.toLong()
      } else {
        BuildConfig.VERSION_CODE.toLong()
      }
      return AppUpdateConfig(
        enabled = BuildConfig.SELF_UPDATE_ENABLED,
        autoCheckEnabled = BuildConfig.SELF_UPDATE_ENABLED && !BuildConfig.DEBUG,
        channel = BuildConfig.UPDATE_CHANNEL,
        apiBaseUrl = BuildConfig.UPDATE_API_BASE.trimEnd('/'),
        packageName = appContext.packageName,
        currentVersionCode = versionCode,
        currentSdkInt = Build.VERSION.SDK_INT,
        cacheDir = appContext.cacheDir,
      )
    }
  }
}

private val SHA256_HEX_REGEX = Regex("^[a-f0-9]{64}$")
private const val APP_UPDATES_DIR_NAME = "app-updates"
private const val DOWNLOAD_BUFFER_BYTES = 32 * 1024
private const val PROGRESS_EMIT_INTERVAL_MS = 120L

internal fun parseAppUpdateMetadata(
  rawJson: String,
  expectedChannel: String,
  expectedPackageName: String,
): AppUpdateMetadata? {
  val root = runCatching { JSONObject(rawJson) }.getOrNull() ?: return null
  if (root.optInt("schemaVersion", -1) != 1) return null
  val channel = root.optString("channel", "").trim()
  if (channel != expectedChannel) return null
  val packageName = root.optString("packageName", "").trim()
  if (packageName != expectedPackageName) return null
  val versionCode = root.optLong("versionCode", -1L)
  val versionName = root.optString("versionName", "").trim()
  val minSdk = root.optInt("minSdk", -1)
  val sizeBytes = root.optLong("sizeBytes", -1L)
  val sha256 = root.optString("sha256", "").trim().lowercase()
  val downloadPath = root.optString("downloadPath", "").trim()
  val releaseNotesUrl = root.optString("releaseNotesUrl", "").trim()
  if (versionCode < 1L || versionName.isEmpty() || minSdk < 1 || sizeBytes < 1L) return null
  if (!SHA256_HEX_REGEX.matches(sha256)) return null
  if (!downloadPath.startsWith("/api/download/") || downloadPath.contains("://") || downloadPath.contains("..")) return null
  val validNotesUrl = if (releaseNotesUrl.startsWith("https://")) releaseNotesUrl else ""
  return AppUpdateMetadata(
    channel = channel,
    packageName = packageName,
    versionCode = versionCode,
    versionName = versionName,
    minSdk = minSdk,
    sizeBytes = sizeBytes,
    sha256 = sha256,
    downloadPath = downloadPath,
    releaseNotesUrl = validNotesUrl,
  )
}

internal fun isUpdateEligible(
  update: AppUpdateMetadata,
  currentPackageName: String,
  currentVersionCode: Long,
  currentSdkInt: Int,
): Boolean =
  update.packageName == currentPackageName &&
    update.versionCode > currentVersionCode &&
    currentSdkInt >= update.minSdk

internal fun resolveSafeDownloadUrl(apiBaseUrl: String, downloadPath: String): String? {
  if (!downloadPath.startsWith("/api/download/")) return null
  val base = apiBaseUrl.trimEnd('/')
  val uri = runCatching { URI("$base$downloadPath") }.getOrNull() ?: return null
  val scheme = uri.scheme?.lowercase() ?: return null
  val host = uri.host?.lowercase() ?: return null
  val allowed = scheme == "https" || (scheme == "http" && (host == "127.0.0.1" || host == "localhost"))
  return if (allowed) uri.toString() else null
}

internal fun computeFileSha256Hex(file: File): String {
  val digest = MessageDigest.getInstance("SHA-256")
  val buffer = ByteArray(DOWNLOAD_BUFFER_BYTES)
  FileInputStream(file).use { input ->
    while (true) {
      val read = input.read(buffer)
      if (read <= 0) break
      digest.update(buffer, 0, read)
    }
  }
  return digest.digest().joinToString("") { "%02x".format(it) }
}

internal fun parseContentRangeStart(header: String?): Long? {
  if (header.isNullOrBlank()) return null
  val match = Regex("""^bytes\s+(\d+)-(\d+)/(\d+|\*)$""", RegexOption.IGNORE_CASE).matchEntire(header.trim())
    ?: return null
  return match.groupValues[1].toLongOrNull()
}

class AppUpdateManager internal constructor(
  private val scope: CoroutineScope,
  private val config: AppUpdateConfig,
  private val store: AppUpdatePreferenceStore,
  private val installer: AppUpdateInstallerBridge,
  private val client: OkHttpClient = defaultHttpClient(),
  private val clockMs: () -> Long = System::currentTimeMillis,
  private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
  private val _state = MutableStateFlow(
    AppUpdateUiState(
      enabled = config.enabled,
      dismissedVersionCode = store.dismissedVersionCode(),
    ),
  )
  val state: StateFlow<AppUpdateUiState> = _state.asStateFlow()

  private var startupJob: Job? = null
  private var checkJob: Job? = null
  private var downloadJob: Job? = null
  private var startupScheduled = false

  fun start(localeTag: String) {
    if (!config.enabled) return
    scope.launch(ioDispatcher) {
      cleanupStaleApks(keepVersionCode = null)
    }
    if (!config.autoCheckEnabled || startupScheduled) return
    startupScheduled = true
    startupJob = scope.launch {
      delay(config.checkDelayMs)
      checkForUpdates(manual = false, localeTag = localeTag)
    }
  }

  fun onForeground(localeTag: String) {
    if (!config.enabled) return
    val current = _state.value
    if (current.needsUnknownSourcesPermission && current.status is AppUpdateStatus.ReadyToInstall) {
      if (installer.canRequestPackageInstalls()) {
        _state.update { it.copy(needsUnknownSourcesPermission = false) }
        installReadyApk()
      }
      return
    }
    if (config.autoCheckEnabled) {
      checkForUpdates(manual = false, localeTag = localeTag)
    }
  }

  fun checkForUpdates(manual: Boolean, localeTag: String) {
    if (!config.enabled) return
    val currentStatus = _state.value.status
    if (currentStatus is AppUpdateStatus.Downloading || currentStatus is AppUpdateStatus.Checking) {
      return
    }
    if (!manual && currentStatus is AppUpdateStatus.ReadyToInstall) {
      return
    }
    val now = clockMs()
    if (!manual) {
      val lastChecked = store.lastCheckedAtMs()
      if (lastChecked > 0L && now - lastChecked < config.checkIntervalMs) {
        return
      }
    }

    checkJob?.cancel()
    checkJob = scope.launch {
      if (manual) {
        _state.update {
          it.copy(
            status = AppUpdateStatus.Checking,
            manualCheckTriggered = true,
            needsUnknownSourcesPermission = false,
          )
        }
      }
      val localeParam = if (localeTag.startsWith("zh", ignoreCase = true)) "zh" else "en"
      val result = withContext(ioDispatcher) { fetchUpdateMetadata(localeParam) }
      when (result) {
        is MetadataFetchResult.Success -> {
          store.writeLastCheckedAtMs(clockMs())
          val update = result.metadata
          if (!isUpdateEligible(update, config.packageName, config.currentVersionCode, config.currentSdkInt)) {
            if (manual) {
              _state.update { it.copy(status = AppUpdateStatus.UpToDate) }
            }
            return@launch
          }
          if (manual) {
            store.writeDismissedVersionCode(null)
          }
          val existingApk = withContext(ioDispatcher) { findVerifiedCachedApk(update) }
          _state.update { prev ->
            prev.copy(
              dismissedVersionCode = if (manual) null else prev.dismissedVersionCode,
              status = if (existingApk != null) {
                AppUpdateStatus.ReadyToInstall(update, existingApk)
              } else {
                AppUpdateStatus.Available(update)
              },
            )
          }
        }
        is MetadataFetchResult.Unavailable -> {
          store.writeLastCheckedAtMs(clockMs())
          if (manual) {
            _state.update { it.copy(status = AppUpdateStatus.Error(AppUpdateErrorKind.UNAVAILABLE)) }
          }
        }
        is MetadataFetchResult.Failed -> {
          if (manual) {
            _state.update { it.copy(status = AppUpdateStatus.Error(AppUpdateErrorKind.CHECK_FAILED)) }
          }
        }
      }
    }
  }

  fun startDownload(updateOverride: AppUpdateMetadata? = null) {
    if (!config.enabled) return
    val update = updateOverride ?: when (val s = _state.value.status) {
      is AppUpdateStatus.Available -> s.update
      is AppUpdateStatus.Error -> s.update
      is AppUpdateStatus.ReadyToInstall -> {
        installReadyApk()
        return
      }
      else -> return
    } ?: return

    if (downloadJob?.isActive == true) return
    downloadJob = scope.launch {
      _state.update {
        it.copy(
          needsUnknownSourcesPermission = false,
          status = AppUpdateStatus.Downloading(update, 0L, update.sizeBytes),
        )
      }
      val outcome = withContext(ioDispatcher) { downloadAndVerifyApk(update) }
      when (outcome) {
        is DownloadOutcome.Ready -> {
          _state.update {
            it.copy(
              dismissedVersionCode = null,
              status = AppUpdateStatus.ReadyToInstall(update, outcome.file),
            )
          }
          store.writeDismissedVersionCode(null)
          installReadyApk()
        }
        is DownloadOutcome.VerificationFailed -> {
          _state.update {
            it.copy(status = AppUpdateStatus.Error(AppUpdateErrorKind.VERIFICATION_FAILED, update))
          }
        }
        is DownloadOutcome.NetworkFailed -> {
          _state.update {
            it.copy(status = AppUpdateStatus.Error(AppUpdateErrorKind.DOWNLOAD_FAILED, update))
          }
        }
        is DownloadOutcome.Cancelled -> {
          _state.update {
            it.copy(status = AppUpdateStatus.Available(update))
          }
        }
      }
    }
  }

  fun cancelDownload() {
    val current = _state.value.status
    downloadJob?.cancel()
    downloadJob = null
    if (current is AppUpdateStatus.Downloading) {
      _state.update { it.copy(status = AppUpdateStatus.Available(current.update)) }
    }
  }

  fun installReadyApk() {
    val current = _state.value.status as? AppUpdateStatus.ReadyToInstall ?: return
    if (!current.apkFile.isFile) {
      _state.update { it.copy(status = AppUpdateStatus.Available(current.update)) }
      return
    }
    if (!installer.canRequestPackageInstalls()) {
      _state.update { it.copy(needsUnknownSourcesPermission = true) }
      if (!installer.openUnknownSourcesSettings()) {
        _state.update { it.copy(status = AppUpdateStatus.Error(AppUpdateErrorKind.INSTALL_FAILED, current.update)) }
      }
      return
    }
    _state.update { it.copy(needsUnknownSourcesPermission = false) }
    if (!installer.launchPackageInstaller(current.apkFile)) {
      _state.update { it.copy(status = AppUpdateStatus.Error(AppUpdateErrorKind.INSTALL_FAILED, current.update)) }
    }
  }

  fun dismissBanner() {
    when (val s = _state.value.status) {
      is AppUpdateStatus.Available -> {
        store.writeDismissedVersionCode(s.update.versionCode)
        _state.update { it.copy(dismissedVersionCode = s.update.versionCode) }
      }
      is AppUpdateStatus.ReadyToInstall -> {
        store.writeDismissedVersionCode(s.update.versionCode)
        _state.update { it.copy(dismissedVersionCode = s.update.versionCode, needsUnknownSourcesPermission = false) }
      }
      is AppUpdateStatus.Error -> {
        val fallback = s.update?.let { AppUpdateStatus.Available(it) } ?: AppUpdateStatus.Idle
        if (s.update != null) store.writeDismissedVersionCode(s.update.versionCode)
        _state.update {
          it.copy(
            status = fallback,
            dismissedVersionCode = s.update?.versionCode ?: it.dismissedVersionCode,
            needsUnknownSourcesPermission = false,
          )
        }
      }
      else -> Unit
    }
  }

  fun shutdown() {
    startupJob?.cancel()
    checkJob?.cancel()
    downloadJob?.cancel()
  }

  private sealed interface MetadataFetchResult {
    data class Success(val metadata: AppUpdateMetadata) : MetadataFetchResult
    data object Unavailable : MetadataFetchResult
    data object Failed : MetadataFetchResult
  }

  private fun fetchUpdateMetadata(locale: String): MetadataFetchResult {
    val base = config.apiBaseUrl.trimEnd('/')
    val url = "$base/api/updates/android?channel=${config.channel}&locale=$locale"
    val request = Request.Builder()
      .url(url)
      .header("Accept", "application/json")
      .header("User-Agent", "xopc-android/${config.currentVersionCode}")
      .get()
      .build()
    return try {
      client.newCall(request).execute().use { response ->
        when {
          response.code == 503 || response.code == 404 -> MetadataFetchResult.Unavailable
          !response.isSuccessful -> MetadataFetchResult.Failed
          else -> {
            val body = response.body.string()
            val parsed = parseAppUpdateMetadata(body, config.channel, config.packageName)
            if (parsed != null) MetadataFetchResult.Success(parsed) else MetadataFetchResult.Failed
          }
        }
      }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      MetadataFetchResult.Failed
    }
  }

  private fun updatesDir(): File = File(config.cacheDir, APP_UPDATES_DIR_NAME)

  private fun targetApkFile(update: AppUpdateMetadata): File =
    File(updatesDir(), "xopc-${update.channel}-${update.versionCode}.apk")

  private fun partApkFile(update: AppUpdateMetadata): File =
    File(updatesDir(), "xopc-${update.channel}-${update.versionCode}.apk.part")

  private fun findVerifiedCachedApk(update: AppUpdateMetadata): File? {
    val file = targetApkFile(update)
    if (!file.isFile || file.length() != update.sizeBytes) return null
    val actualSha = runCatching { computeFileSha256Hex(file) }.getOrNull() ?: return null
    return if (actualSha == update.sha256) file else {
      runCatching { file.delete() }
      null
    }
  }

  private fun cleanupStaleApks(keepVersionCode: Long?) {
    val dir = updatesDir()
    if (!dir.isDirectory) return
    val versionRegex = Regex("""^xopc-(?:stable|beta)-(\d+)\.apk(?:\.part)?$""")
    dir.listFiles()?.forEach { file ->
      if (!file.isFile) return@forEach
      val code = versionRegex.matchEntire(file.name)?.groupValues?.getOrNull(1)?.toLongOrNull()
      if (code == null || (code <= config.currentVersionCode && code != keepVersionCode) ||
        (keepVersionCode != null && code != keepVersionCode)
      ) {
        runCatching { file.delete() }
      }
    }
  }

  private sealed interface DownloadOutcome {
    data class Ready(val file: File) : DownloadOutcome
    data object VerificationFailed : DownloadOutcome
    data object NetworkFailed : DownloadOutcome
    data object Cancelled : DownloadOutcome
  }

  private suspend fun downloadAndVerifyApk(update: AppUpdateMetadata): DownloadOutcome {
    val existing = findVerifiedCachedApk(update)
    if (existing != null) return DownloadOutcome.Ready(existing)

    val downloadUrl = resolveSafeDownloadUrl(config.apiBaseUrl, update.downloadPath)
      ?: return DownloadOutcome.NetworkFailed

    val dir = updatesDir()
    if (!dir.exists() && !dir.mkdirs()) return DownloadOutcome.NetworkFailed
    cleanupStaleApks(keepVersionCode = update.versionCode)

    val partFile = partApkFile(update)
    val finalFile = targetApkFile(update)
    MobileCacheManager.registerActiveTempFile(partFile)
    try {
      var attempt = 0
      while (attempt < 2) {
        attempt++
        val resumeOffset = if (partFile.isFile && partFile.length() in 1L until update.sizeBytes) {
          partFile.length()
        } else {
          if (partFile.isFile && partFile.length() >= update.sizeBytes) runCatching { partFile.delete() }
          0L
        }
        val reqBuilder = Request.Builder()
          .url(downloadUrl)
          .header("User-Agent", "xopc-android/${config.currentVersionCode}")
          .get()
        if (resumeOffset > 0L) {
          reqBuilder.header("Range", "bytes=$resumeOffset-")
        }

        val call = client.newCall(reqBuilder.build())
        try {
          call.execute().use { response ->
            if (response.code == 416 && resumeOffset > 0L) {
              runCatching { partFile.delete() }
              return@use
            }
            if (!response.isSuccessful) {
              return DownloadOutcome.NetworkFailed
            }
            val append = response.code == 206 &&
              resumeOffset > 0L &&
              parseContentRangeStart(response.header("Content-Range")) == resumeOffset
            var written = if (append) resumeOffset else 0L
            val totalBytes = update.sizeBytes.coerceAtLeast(
              response.body.contentLength().let { if (it > 0L) written + it else update.sizeBytes },
            )
            emitProgress(update, written, totalBytes)
            val buffer = ByteArray(DOWNLOAD_BUFFER_BYTES)
            var lastEmitAt = clockMs()
            var lastEmitPercent = -1
            FileOutputStream(partFile, append).use { output ->
              response.body.byteStream().use { input ->
                while (true) {
                  if (!kotlinx.coroutines.currentCoroutineContext().isActive) {
                    return DownloadOutcome.Cancelled
                  }
                  val read = input.read(buffer)
                  if (read < 0) break
                  if (read == 0) continue
                  output.write(buffer, 0, read)
                  written += read
                  val now = clockMs()
                  val pct = if (totalBytes > 0L) ((written * 100L) / totalBytes).toInt().coerceIn(0, 100) else 0
                  if (now - lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS || pct != lastEmitPercent) {
                    lastEmitAt = now
                    lastEmitPercent = pct
                    emitProgress(update, written, totalBytes)
                  }
                }
              }
              output.flush()
            }
            emitProgress(update, written, totalBytes)
          }
          // Break retry loop once a response was written.
          if (partFile.isFile && partFile.length() > 0L) break
        } catch (error: CancellationException) {
          call.cancel()
          return DownloadOutcome.Cancelled
        } catch (_: IOException) {
          return DownloadOutcome.NetworkFailed
        }
      }

      if (!partFile.isFile || partFile.length() != update.sizeBytes) {
        runCatching { partFile.delete() }
        return DownloadOutcome.VerificationFailed
      }
      val actualSha = runCatching { computeFileSha256Hex(partFile) }.getOrNull()
      if (actualSha != update.sha256) {
        runCatching { partFile.delete() }
        return DownloadOutcome.VerificationFailed
      }
      if (finalFile.exists()) runCatching { finalFile.delete() }
      if (!partFile.renameTo(finalFile)) {
        runCatching { partFile.copyTo(finalFile, overwrite = true) }
        runCatching { partFile.delete() }
      }
      return if (finalFile.isFile) DownloadOutcome.Ready(finalFile) else DownloadOutcome.VerificationFailed
    } finally {
      MobileCacheManager.unregisterActiveTempFile(partFile)
    }
  }

  private fun emitProgress(update: AppUpdateMetadata, downloadedBytes: Long, totalBytes: Long) {
    _state.update {
      if (it.status is AppUpdateStatus.Downloading) {
        it.copy(status = AppUpdateStatus.Downloading(update, downloadedBytes, totalBytes))
      } else {
        it
      }
    }
  }

  companion object {
    fun create(scope: CoroutineScope, context: Context): AppUpdateManager = AppUpdateManager(
      scope = scope,
      config = AppUpdateConfig.fromContext(context),
      store = SharedPrefsAppUpdateStore(context),
      installer = AndroidAppUpdateInstaller(context),
    )

    private fun defaultHttpClient(): OkHttpClient = OkHttpClient.Builder()
      .connectTimeout(15, TimeUnit.SECONDS)
      .readTimeout(60, TimeUnit.SECONDS)
      .followRedirects(true)
      .followSslRedirects(true)
      .build()
  }
}
