package ai.xopc.mobile.gateway

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import androidx.compose.runtime.Immutable
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import org.json.JSONObject
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

internal enum class AigcCreationKind(val wire: String) {
  Generate("generate"),
  Synthesize("synthesize"),
}

@Immutable
internal data class ComplianceIdentityPolicy(
  val contentProducer: String = "xopc",
  val contentPropagator: String = "xopc-share",
  val reservedCode1: String? = null,
  val reservedCode2: String? = null,
)

@Immutable
internal data class ComplianceMediaPolicy(
  val preferUpstreamWatermark: Boolean = false,
  val preserveUpstreamMetadata: Boolean = false,
  val embedImplicitMetadata: String = "off",
  val explicitPreviewBadge: Boolean = false,
  val explicitDownloadWatermark: Boolean = false,
  val distinguishSynthesisFromGeneration: Boolean = false,
)

@Immutable
internal data class ComplianceSharePolicy(
  val explicitBanner: Boolean = false,
  val propagatorMetadataOnDownload: Boolean = false,
  val unmodifiedExportImplicitMetadata: Boolean = false,
)

@Immutable
internal data class ComplianceChatPolicy(
  val persistentNotice: String = "off",
  val backgroundNotificationTag: Boolean = false,
  val preserveOnCancelled: Boolean = false,
  val distinguishVerbatimQuotes: Boolean = false,
  val minContrastRatio: Double = 4.5,
)

@Immutable
internal data class ComplianceOfficePolicy(
  val fullGenerationBadge: Boolean = false,
  val partialAssistIndicator: Boolean = false,
  val exemptMechanicalActions: Boolean = true,
)

@Immutable
internal data class ComplianceVoicePolicy(
  val screenBadge: Boolean = false,
  val audioOnlyCue: String = "off",
  val audioCueFrequencyHz: Double = 800.0,
  val audioCueUnitMs: Double = 120.0,
  val audioCueRelativeDb: Double = -1.5,
)

@Immutable
internal data class ComplianceInboundPolicy(
  val inspectAigcMetadata: Boolean = false,
  val surfaceProvenanceHint: Boolean = false,
)

@Immutable
internal data class CompliancePolicySnapshot(
  val configuredProfile: String = "auto",
  val profile: String = "off",
  val source: String = "default",
  val locked: Boolean = false,
  val identity: ComplianceIdentityPolicy = ComplianceIdentityPolicy(),
  val media: ComplianceMediaPolicy = ComplianceMediaPolicy(),
  val share: ComplianceSharePolicy = ComplianceSharePolicy(),
  val chat: ComplianceChatPolicy = ComplianceChatPolicy(),
  val office: ComplianceOfficePolicy = ComplianceOfficePolicy(),
  val voice: ComplianceVoicePolicy = ComplianceVoicePolicy(),
  val inbound: ComplianceInboundPolicy = ComplianceInboundPolicy(),
) {
  fun formatMediaLabel(kind: AigcCreationKind, isZh: Boolean): String {
    val isSynthesis = kind == AigcCreationKind.Synthesize && media.distinguishSynthesisFromGeneration
    return if (isZh) {
      if (isSynthesis) "AI 合成" else "AI 生成"
    } else {
      if (isSynthesis) "AI-synthesized" else "AI-generated"
    }
  }
}

@Immutable
internal data class ComplianceProfileOption(
  val id: String,
  val label: String,
  val description: String,
)

@Immutable
internal data class ComplianceConfigState(
  val profile: String = "auto",
  val effective: CompliancePolicySnapshot = CompliancePolicySnapshot(),
  val locked: Boolean = false,
  val source: String = "default",
  val availableProfiles: List<ComplianceProfileOption> = DEFAULT_COMPLIANCE_PROFILES,
  val loaded: Boolean = false,
  val saving: Boolean = false,
  val readOnly: Boolean = false,
  val permissionDetail: String? = null,
  val error: String? = null,
)

internal fun isComplianceForbiddenError(err: Throwable): Boolean {
  if (err is GatewayHttpException && err.status == 403) return true
  val msg = err.message?.lowercase().orEmpty()
  return msg.contains("http 403") || msg.contains("gateway.admin") || msg.contains("forbidden")
}

internal val DEFAULT_COMPLIANCE_PROFILES = listOf(
  ComplianceProfileOption("auto", "Auto", "Off by default for local installs; xopc Cloud deployments auto-select by region (GB 45438 in China, Minimal elsewhere)."),
  ComplianceProfileOption("cn-gb45438", "China GB 45438", "Full explicit labels, implicit GB 45438 metadata, and lockscreen cues."),
  ComplianceProfileOption("minimal", "Minimal", "Subtle chat disclosure and preview badges without noisy notifications."),
  ComplianceProfileOption("off", "Off", "Disable compliance disclosures and implicit metadata embedding."),
)

internal object ComplianceConfigParser {
  fun parseFromConfigResponse(rawJson: String): ComplianceConfigState? {
    val root = runCatching { JSONObject(rawJson) }.getOrNull() ?: return null
    val config = root.optJSONObject("payload")?.optJSONObject("config") ?: root
    val comp = config.optJSONObject("compliance") ?: return null
    return parseComplianceObject(comp)
  }

  fun parseComplianceObject(comp: JSONObject): ComplianceConfigState? {
    val eff = comp.optJSONObject("effective") ?: return null
    val profile = eff.optString("profile", "").ifBlank { return null }

    val idObj = eff.optJSONObject("identity")
    val identity = ComplianceIdentityPolicy(
      contentProducer = idObj?.optString("contentProducer")?.ifBlank { null } ?: "xopc",
      contentPropagator = idObj?.optString("contentPropagator")?.ifBlank { null } ?: "xopc-share",
      reservedCode1 = idObj?.optString("reservedCode1")?.takeIf(String::isNotBlank),
      reservedCode2 = idObj?.optString("reservedCode2")?.takeIf(String::isNotBlank),
    )

    val mediaObj = eff.optJSONObject("media")
    val media = ComplianceMediaPolicy(
      preferUpstreamWatermark = mediaObj?.optBoolean("preferUpstreamWatermark", false) ?: false,
      preserveUpstreamMetadata = mediaObj?.optBoolean("preserveUpstreamMetadata", false) ?: false,
      embedImplicitMetadata = mediaObj?.optString("embedImplicitMetadata")?.ifBlank { null } ?: "off",
      explicitPreviewBadge = mediaObj?.optBoolean("explicitPreviewBadge", false) ?: false,
      explicitDownloadWatermark = mediaObj?.optBoolean("explicitDownloadWatermark", false) ?: false,
      distinguishSynthesisFromGeneration = mediaObj?.optBoolean("distinguishSynthesisFromGeneration", false) ?: false,
    )

    val shareObj = eff.optJSONObject("share")
    val share = ComplianceSharePolicy(
      explicitBanner = shareObj?.optBoolean("explicitBanner", false) ?: false,
      propagatorMetadataOnDownload = shareObj?.optBoolean("propagatorMetadataOnDownload", false) ?: false,
      unmodifiedExportImplicitMetadata = shareObj?.optBoolean("unmodifiedExportImplicitMetadata", false) ?: false,
    )

    val chatObj = eff.optJSONObject("chat")
    val chat = ComplianceChatPolicy(
      persistentNotice = chatObj?.optString("persistentNotice")?.ifBlank { null } ?: "off",
      backgroundNotificationTag = chatObj?.optBoolean("backgroundNotificationTag", false) ?: false,
      preserveOnCancelled = chatObj?.optBoolean("preserveOnCancelled", false) ?: false,
      distinguishVerbatimQuotes = chatObj?.optBoolean("distinguishVerbatimQuotes", false) ?: false,
      minContrastRatio = chatObj?.optDouble("minContrastRatio", 4.5) ?: 4.5,
    )

    val officeObj = eff.optJSONObject("office")
    val office = ComplianceOfficePolicy(
      fullGenerationBadge = officeObj?.optBoolean("fullGenerationBadge", false) ?: false,
      partialAssistIndicator = officeObj?.optBoolean("partialAssistIndicator", false) ?: false,
      exemptMechanicalActions = officeObj?.optBoolean("exemptMechanicalActions", true) ?: true,
    )

    val voiceObj = eff.optJSONObject("voice")
    val voice = ComplianceVoicePolicy(
      screenBadge = voiceObj?.optBoolean("screenBadge", false) ?: false,
      audioOnlyCue = voiceObj?.optString("audioOnlyCue")?.ifBlank { null } ?: "off",
      audioCueFrequencyHz = voiceObj?.optDouble("audioCueFrequencyHz", 800.0) ?: 800.0,
      audioCueUnitMs = voiceObj?.optDouble("audioCueUnitMs", 120.0) ?: 120.0,
      audioCueRelativeDb = voiceObj?.optDouble("audioCueRelativeDb", -1.5) ?: -1.5,
    )

    val inboundObj = eff.optJSONObject("inbound")
    val inbound = ComplianceInboundPolicy(
      inspectAigcMetadata = inboundObj?.optBoolean("inspectAigcMetadata", false) ?: false,
      surfaceProvenanceHint = inboundObj?.optBoolean("surfaceProvenanceHint", false) ?: false,
    )

    val effective = CompliancePolicySnapshot(
      configuredProfile = eff.optString("configuredProfile").ifBlank { comp.optString("profile", "auto") },
      profile = profile,
      source = eff.optString("source").ifBlank { comp.optString("source", "default") },
      locked = eff.optBoolean("locked", comp.optBoolean("locked", false)),
      identity = identity,
      media = media,
      share = share,
      chat = chat,
      office = office,
      voice = voice,
      inbound = inbound,
    )

    val availableArr = comp.optJSONArray("availableProfiles")
    val available = if (availableArr != null && availableArr.length() > 0) {
      buildList {
        for (i in 0 until availableArr.length()) {
          val item = availableArr.optJSONObject(i) ?: continue
          val id = item.optString("id").ifBlank { continue }
          add(
            ComplianceProfileOption(
              id = id,
              label = item.optString("label").ifBlank { id },
              description = item.optString("description"),
            ),
          )
        }
      }.ifEmpty { DEFAULT_COMPLIANCE_PROFILES }
    } else {
      DEFAULT_COMPLIANCE_PROFILES
    }

    return ComplianceConfigState(
      profile = comp.optString("profile").ifBlank { "auto" },
      effective = effective,
      locked = comp.optBoolean("locked", effective.locked),
      source = comp.optString("source").ifBlank { effective.source },
      availableProfiles = available,
      loaded = true,
      saving = false,
      error = null,
    )
  }
}

/** Shared compliance state hydrated from Gateway `GET /api/config` and `config.reload` events. */
internal object ComplianceStore {
  private const val PREFS_NAME = "xopc_compliance_cache"
  private val mutableState = MutableStateFlow(ComplianceConfigState())
  val state: StateFlow<ComplianceConfigState> = mutableState.asStateFlow()

  @Volatile private var activeGatewayId: String? = null

  fun hydrate(context: Context, gatewayId: String?) {
    if (gatewayId.isNullOrBlank()) {
      activeGatewayId = null
      mutableState.value = ComplianceConfigState()
      return
    }
    if (activeGatewayId == gatewayId) return
    activeGatewayId = gatewayId
    val raw = context.applicationContext
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getString("cfg_$gatewayId", null)
    val parsed = raw?.let(ComplianceConfigParser::parseFromConfigResponse)
    mutableState.value = parsed ?: ComplianceConfigState()
  }

  suspend fun refresh(context: Context, session: GatewaySession, gatewayId: String?) {
    if (gatewayId.isNullOrBlank()) return
    hydrate(context, gatewayId)
    val raw = runCatching {
      withContext(Dispatchers.IO) { session.request("/api/config", "GET", "") }
    }.getOrElse { err ->
      if (activeGatewayId == gatewayId) {
        mutableState.value = if (isComplianceForbiddenError(err)) {
          mutableState.value.copy(
            readOnly = true,
            permissionDetail = err.message,
            error = null,
          )
        } else {
          mutableState.value.copy(error = err.message)
        }
      }
      return
    }
    val parsed = ComplianceConfigParser.parseFromConfigResponse(raw) ?: return
    if (activeGatewayId != gatewayId) return
    mutableState.value = parsed.copy(readOnly = false, permissionDetail = null, error = null)
    context.applicationContext
      .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString("cfg_$gatewayId", raw)
      .apply()
  }

  suspend fun updateProfile(context: Context, session: GatewaySession, gatewayId: String?, profile: String) {
    if (gatewayId.isNullOrBlank()) return
    val current = mutableState.value
    if (current.locked || current.readOnly || current.saving) return
    mutableState.value = current.copy(saving = true, error = null)
    val body = JSONObject().put("compliance", JSONObject().put("profile", profile)).toString()
    val patchResult = runCatching {
      withContext(Dispatchers.IO) { session.request("/api/config", "PATCH", body) }
    }
    if (patchResult.isFailure) {
      val err = patchResult.exceptionOrNull()
      mutableState.value = if (err != null && isComplianceForbiddenError(err)) {
        mutableState.value.copy(
          saving = false,
          readOnly = true,
          permissionDetail = err.message,
          error = null,
        )
      } else {
        mutableState.value.copy(saving = false, error = err?.message)
      }
      return
    }
    refresh(context, session, gatewayId)
    mutableState.value = mutableState.value.copy(saving = false)
  }

  fun playAudioCuePreview() {
    val voice = mutableState.value.effective.voice
    AigcMorseCuePlayer.playAsync(
      frequencyHz = voice.audioCueFrequencyHz,
      unitMs = voice.audioCueUnitMs,
      relativeDb = voice.audioCueRelativeDb,
    )
  }

  fun playLockscreenAudioCueIfNeeded(isBackgroundOrLocked: Boolean) {
    if (!isBackgroundOrLocked) return
    val voice = mutableState.value.effective.voice
    if (voice.audioOnlyCue == "off") return
    AigcMorseCuePlayer.playAsync(
      frequencyHz = voice.audioCueFrequencyHz,
      unitMs = voice.audioCueUnitMs,
      relativeDb = voice.audioCueRelativeDb,
    )
  }
}

/** Synthesizes TC260 Intelligent Dialogue §8.2b 800Hz "AI" Morse cue (· —  · ·) as PCM16 and plays via AudioTrack. */
internal object AigcMorseCuePlayer {
  private const val SAMPLE_RATE = 16_000
  private val playing = AtomicBoolean(false)
  private val playingFlow = MutableStateFlow(false)
  val isPlaying: StateFlow<Boolean> = playingFlow.asStateFlow()

  fun synthesizePcm16(
    frequencyHz: Double = 800.0,
    unitMs: Double = 120.0,
    relativeDb: Double = -1.5,
  ): ShortArray {
    val freq = min(1000.0, max(600.0, frequencyHz))
    val unitSec = min(150.0, max(100.0, unitMs)) / 1000.0
    val db = min(0.0, max(-3.0, relativeDb))
    val amplitude = 0.28 * 10.0.pow(db / 20.0)

    val segments = listOf(
      true to 1, false to 1, true to 3,
      false to 3,
      true to 1, false to 1, true to 1,
      false to 1,
    )
    val rampSamples = max(1, (SAMPLE_RATE * 0.01).toInt())
    val totalSamples = segments.sumOf { max(1, (SAMPLE_RATE * unitSec * it.second).toInt()) }
    val out = ShortArray(totalSamples)
    var cursor = 0
    for ((tone, units) in segments) {
      val count = max(1, (SAMPLE_RATE * unitSec * units).toInt())
      for (i in 0 until count) {
        out[cursor++] = if (tone) {
          val phase = 2.0 * PI * freq * i / SAMPLE_RATE
          val fadeIn = if (i < rampSamples) 0.5 * (1.0 - cos(PI * i / rampSamples)) else 1.0
          val fromEnd = count - 1 - i
          val fadeOut = if (fromEnd < rampSamples) 0.5 * (1.0 - cos(PI * fromEnd / rampSamples)) else 1.0
          val v = sin(phase) * amplitude * min(fadeIn, fadeOut)
          (v * 32767.0).toInt().coerceIn(-32767, 32767).toShort()
        } else {
          0
        }
      }
    }
    return out
  }

  fun playAsync(
    frequencyHz: Double = 800.0,
    unitMs: Double = 120.0,
    relativeDb: Double = -1.5,
  ) {
    if (!playing.compareAndSet(false, true)) return
    playingFlow.value = true
    Thread {
      try {
        runCatching {
          val pcm = synthesizePcm16(frequencyHz, unitMs, relativeDb)
          val byteLen = pcm.size * 2
          val track = AudioTrack.Builder()
            .setAudioAttributes(
              AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build(),
            )
            .setAudioFormat(
              AudioFormat.Builder()
                .setSampleRate(SAMPLE_RATE)
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build(),
            )
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(byteLen)
            .build()
          try {
            track.write(pcm, 0, pcm.size)
            track.play()
            val durationMs = (pcm.size * 1000L / SAMPLE_RATE) + 120L
            Thread.sleep(durationMs)
            track.stop()
          } finally {
            track.release()
          }
        }
      } finally {
        playing.set(false)
        playingFlow.value = false
      }
    }.start()
  }
}
