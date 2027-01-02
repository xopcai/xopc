package ai.xopc.mobile.gateway

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.ConnectException
import java.net.UnknownHostException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.SSLException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

const val DEFAULT_CLOUD_ORIGIN = "https://app.xopc.ai"
const val CLOUD_CLIENT_KIND = "android"
const val CLOUD_CONSOLE_BILLING_URL = "https://console.xopc.ai/models/billing"
const val CLOUD_MOBILE_OAUTH_REDIRECT_URI = "xopc://auth/callback"
internal const val CLOUD_MICRO_PER_CREDIT = 10_000L

data class CloudSocialAuthRequest(
  val provider: String,
  val authorizeUrl: String,
  val state: String,
  val codeVerifier: String,
  val codeChallenge: String,
  val redirectUri: String,
)

data class CloudAuthProviders(
  val emailOtp: Boolean = true,
  val passkey: Boolean = false,
  val providers: List<String> = listOf("google", "github"),
  val accessMode: String? = null,
)

object CloudSocialAuthInbox {
  private val pendingCallback = MutableStateFlow<String?>(null)
  val callbackUri: StateFlow<String?> = pendingCallback.asStateFlow()

  fun deliver(uri: String) {
    if (uri.isNotBlank()) pendingCallback.value = uri
  }

  fun consume(): String? {
    val current = pendingCallback.value
    pendingCallback.value = null
    return current
  }
}

data class CloudTokens(
  val accessToken: String,
  val refreshToken: String,
  val accessTokenExpiresAt: Long,
  val refreshTokenExpiresAt: Long,
  val userId: String? = null,
  val email: String? = null,
  val displayName: String? = null,
  val bootstrap: CloudBootstrap? = null,
)

data class CloudCompanionProject(
  val id: String,
  val label: String,
  val tier: String,
  val gitBranch: String? = null,
  val allowCodingAgent: Boolean = false,
)

data class CloudCompanionDevice(
  val deviceId: String,
  val kind: String,
  val displayName: String,
  val platform: String,
  val paused: Boolean,
  val screenLocked: Boolean = false,
  val unattendedMode: String = "locked_block",
  val activeToolLabel: String? = null,
  val chromeConnected: Boolean = false,
  val projects: List<CloudCompanionProject> = emptyList(),
  val codingAgents: List<String> = emptyList(),
)

data class CloudBootstrap(
  val userId: String? = null,
  val email: String? = null,
  val displayName: String? = null,
  val creditsBalance: Long? = null,
  val grantedCredits: Long? = null,
  val purchasedCredits: Long? = null,
  val availableCreditMicro: Long? = null,
  val grantedCreditMicro: Long? = null,
  val purchasedCreditMicro: Long? = null,
  val minWakeCreditMicro: Long? = null,
  val cellState: String? = null,
  val cellReady: Boolean = false,
  val accessAllowed: Boolean = true,
  val accessStatus: String? = null,
  val waitlistStatus: String? = null,
  val accessReason: String? = null,
)

data class CloudRuntimeSnapshot(
  val isWaking: Boolean = false,
  val wakeStartedAtMs: Long? = null,
  val insufficientCredits: Boolean = false,
  val inviteRequired: Boolean = false,
  val accessRevoked: Boolean = false,
  val waitlistStatus: String = "none",
  val accessReason: String? = null,
  val lastError: String? = null,
  val bootstrap: CloudBootstrap? = null,
)

object CloudRuntimeStatus {
  private val mutableState = MutableStateFlow(CloudRuntimeSnapshot())
  private val activeWakeCount = AtomicInteger(0)
  val state: StateFlow<CloudRuntimeSnapshot> = mutableState.asStateFlow()

  fun beginWake(nowMs: Long = System.currentTimeMillis()) {
    activeWakeCount.incrementAndGet()
    mutableState.update { current ->
      current.copy(
        isWaking = true,
        wakeStartedAtMs = current.wakeStartedAtMs ?: nowMs,
      )
    }
  }

  fun endWake(succeeded: Boolean) {
    if (succeeded) {
      activeWakeCount.set(0)
      clearWaking()
      return
    }
    val remaining = activeWakeCount.updateAndGet { (it - 1).coerceAtLeast(0) }
    if (remaining == 0) {
      clearWaking()
    }
  }

  fun markWaking(nowMs: Long = System.currentTimeMillis()) {
    mutableState.update { current ->
      current.copy(
        isWaking = true,
        wakeStartedAtMs = current.wakeStartedAtMs ?: nowMs,
      )
    }
  }

  fun clearWaking() {
    activeWakeCount.set(0)
    mutableState.update { current ->
      if (!current.isWaking && current.wakeStartedAtMs == null) current
      else current.copy(isWaking = false, wakeStartedAtMs = null)
    }
  }

  fun markInsufficientCredits() {
    activeWakeCount.set(0)
    mutableState.update { current ->
      current.copy(isWaking = false, wakeStartedAtMs = null, insufficientCredits = true)
    }
  }

  fun clearInsufficientCredits() {
    mutableState.update { current ->
      if (!current.insufficientCredits) current else current.copy(insufficientCredits = false)
    }
  }

  /**
   * Clear transient waking and credit-banner flags when leaving a Cloud workspace for a local
   * computer, while preserving stored Cloud account bootstrap metadata for the Account screen.
   */
  fun clearTransientSessionState() {
    activeWakeCount.set(0)
    mutableState.update { current ->
      if (!current.isWaking && current.wakeStartedAtMs == null && !current.insufficientCredits) {
        current
      } else {
        current.copy(isWaking = false, wakeStartedAtMs = null, insufficientCredits = false)
      }
    }
  }

  fun markInviteRequired(revoked: Boolean = false, reason: String? = null) {
    activeWakeCount.set(0)
    mutableState.update { current ->
      current.copy(
        isWaking = false,
        wakeStartedAtMs = null,
        inviteRequired = true,
        accessRevoked = revoked,
        accessReason = reason ?: current.accessReason,
      )
    }
  }

  fun clearInviteRequired() {
    mutableState.update { current ->
      if (!current.inviteRequired && !current.accessRevoked) current
      else current.copy(inviteRequired = false, accessRevoked = false, accessReason = null)
    }
  }

  fun updateBootstrap(bootstrap: CloudBootstrap) {
    val hasEnoughCredits = when {
      bootstrap.availableCreditMicro != null ->
        bootstrap.availableCreditMicro >= maxOf(1L, bootstrap.minWakeCreditMicro ?: 0L)
      else -> (bootstrap.creditsBalance ?: 1L) > 0L
    }
    mutableState.update { current ->
      current.copy(
        bootstrap = bootstrap,
        inviteRequired = !bootstrap.accessAllowed,
        accessRevoked = bootstrap.accessStatus == "revoked",
        waitlistStatus = bootstrap.waitlistStatus ?: current.waitlistStatus,
        accessReason = bootstrap.accessReason,
        insufficientCredits = if (hasEnoughCredits) false else current.insufficientCredits,
      )
    }
  }

  fun reset() {
    activeWakeCount.set(0)
    mutableState.value = CloudRuntimeSnapshot()
  }
}

class CloudAuthException(
  val status: Int,
  val code: String? = null,
  message: String,
) : Exception(message)

data class CloudHttpResponse(
  val status: Int,
  val body: String,
)

fun interface CloudHttpTransport {
  fun execute(
    origin: String,
    path: String,
    method: String,
    body: String?,
    headers: Map<String, String>,
  ): CloudHttpResponse
}

fun cloudProfileGatewayId(origin: String = DEFAULT_CLOUD_ORIGIN): String {
  val normalized = PairingProtocol.secureOrigin(origin).trimEnd('/')
  return UUID.nameUUIDFromBytes("xopc-cloud:$normalized".toByteArray(Charsets.UTF_8)).toString()
}

internal fun isCloudWakingResponse(
  status: Int,
  code: String?,
  body: String?,
  retryAfterMs: Long? = null,
): Boolean {
  if (status != 503) return false
  val normalizedCode = code?.lowercase().orEmpty()
  if (normalizedCode in setOf("instance_waking", "cell_waking", "cell_quiescing", "service_waking")) return true
  val lower = body?.lowercase().orEmpty()
  if (lower.contains("instance_waking") || lower.contains("cell_quiescing") || lower.contains("cell_waking") || lower.contains("waking")) {
    return true
  }
  return retryAfterMs != null && normalizedCode.isEmpty()
}

internal fun isInsufficientCreditsResponse(status: Int, code: String?, body: String?): Boolean {
  if (status != 402) return false
  val normalizedCode = code?.lowercase().orEmpty()
  if (normalizedCode.isEmpty() || normalizedCode == "insufficient_credits") return true
  return body?.lowercase()?.contains("insufficient_credits") == true
}

internal fun isCloudInviteRequiredResponse(status: Int, code: String?, body: String?): Boolean {
  if (status != 403) return false
  val normalizedCode = code?.lowercase().orEmpty()
  if (normalizedCode == "invite_required" || normalizedCode == "access_revoked") return true
  val lower = body?.lowercase().orEmpty()
  return lower.contains("invite_required") || lower.contains("access_revoked")
}

class CloudAuthClient(
  private val transport: CloudHttpTransport = DefaultCloudHttpTransport,
  private val clockMs: () -> Long = System::currentTimeMillis,
) {
  private fun execute(
    origin: String,
    path: String,
    method: String,
    body: String?,
    extraHeaders: Map<String, String> = emptyMap(),
  ): CloudHttpResponse =
    transport.execute(origin, path, method, body, XopcClientMetadata.headers() + extraHeaders)

  fun fetchAuthProviders(origin: String = DEFAULT_CLOUD_ORIGIN): CloudAuthProviders? {
    return runCatching {
      val res = execute(
        PairingProtocol.secureOrigin(origin),
        "/api/cloud/auth/providers",
        "GET",
        null,
      )
      if (res.status !in 200..299) return@runCatching null
      val json = JSONObject(res.body)
      val arr = json.optJSONArray("providers")
      val providers = buildList {
        if (arr != null) {
          for (i in 0 until arr.length()) {
            arr.optString(i)?.trim()?.lowercase()?.takeIf(String::isNotEmpty)?.let(::add)
          }
        }
      }
      CloudAuthProviders(
        emailOtp = json.optBoolean("emailOtp", true),
        passkey = json.optBoolean("passkey", false),
        providers = providers,
        accessMode = json.optString("accessMode").takeIf(String::isNotBlank),
      )
    }.getOrNull()
  }

  /**
   * Builds a browser-initiated OAuth start URL on `xopc-cloud-edge` with PKCE (S256) and CSRF state.
   * The browser/Custom Tab must open this URL directly so Better Auth's `__Secure-xopc.state`
   * cookie is stored in the browser cookie jar instead of being discarded by OkHttp.
   */
  fun createSocialSignInRequest(
    origin: String = DEFAULT_CLOUD_ORIGIN,
    provider: String,
    redirectUri: String = CLOUD_MOBILE_OAUTH_REDIRECT_URI,
    state: String? = null,
    codeVerifier: String? = null,
  ): CloudSocialAuthRequest {
    val cleanOrigin = PairingProtocol.secureOrigin(origin).trimEnd('/')
    val cleanProvider = provider.trim().lowercase()
    val resolvedState = state?.takeIf(String::isNotBlank) ?: randomBase64Url(24)
    val resolvedVerifier = codeVerifier?.takeIf(String::isNotBlank) ?: randomBase64Url(32)
    val challenge = pkceChallenge(resolvedVerifier)
    val enc = { value: String -> java.net.URLEncoder.encode(value, "UTF-8") }
    val authorizeUrl = "$cleanOrigin/api/cloud/mobile/auth/social/start" +
      "?provider=${enc(cleanProvider)}" +
      "&clientKind=${enc(CLOUD_CLIENT_KIND)}" +
      "&redirectUri=${enc(redirectUri)}" +
      "&state=${enc(resolvedState)}" +
      "&codeChallenge=${enc(challenge)}" +
      "&codeChallengeMethod=S256"
    return CloudSocialAuthRequest(
      provider = cleanProvider,
      authorizeUrl = authorizeUrl,
      state = resolvedState,
      codeVerifier = resolvedVerifier,
      codeChallenge = challenge,
      redirectUri = redirectUri,
    )
  }

  fun completeSocialSignIn(
    origin: String = DEFAULT_CLOUD_ORIGIN,
    provider: String,
    callbackUri: String,
    expectedState: String? = null,
    codeVerifier: String? = null,
    redirectUri: String? = null,
    deviceName: String? = null,
  ): CloudTokens {
    val cleanOrigin = PairingProtocol.secureOrigin(origin)
    val query = parseUriQuery(callbackUri)
    val err = query["error_description"] ?: query["error"]
    if (!err.isNullOrBlank()) {
      throw CloudAuthException(400, "OAUTH_ERROR", err)
    }
    if (expectedState.isNullOrBlank()) {
      throw CloudAuthException(400, "STATE_MISMATCH", "Missing expected OAuth state")
    }
    val returnedState = query["state"]
    if (returnedState != expectedState) {
      throw CloudAuthException(400, "STATE_MISMATCH", "OAuth state mismatch")
    }
    val code = query["code"]
    if (!code.isNullOrBlank()) {
      val body = JSONObject()
        .put("provider", provider.lowercase())
        .put("code", code)
        .put("clientKind", CLOUD_CLIENT_KIND)
        .apply {
          codeVerifier?.trim()?.takeIf(String::isNotEmpty)?.let { put("codeVerifier", it) }
          redirectUri?.trim()?.takeIf(String::isNotEmpty)?.let { put("redirectUri", it) }
          deviceName?.trim()?.takeIf(String::isNotEmpty)?.let { put("deviceName", it.take(80)) }
        }
        .toString()
      val res = execute(
        cleanOrigin,
        "/api/cloud/mobile/auth/oauth-exchange",
        "POST",
        body,
      )
      if (res.status !in 200..299) throw parseCloudError(res)
      return parseTokens(JSONObject(res.body))
    }
    throw CloudAuthException(400, "INVALID_CALLBACK", "Invalid OAuth callback")
  }

  companion object {
    private val secureRandom = SecureRandom()

    fun pkceChallenge(codeVerifier: String): String {
      val digest = MessageDigest.getInstance("SHA-256").digest(codeVerifier.toByteArray(Charsets.US_ASCII))
      return Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
    }

    private fun randomBase64Url(byteCount: Int): String {
      val bytes = ByteArray(byteCount)
      secureRandom.nextBytes(bytes)
      return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }
  }

  private fun parseUriQuery(uri: String): Map<String, String> {
    val queryPart = uri.substringAfter('?', "").substringBefore('#')
    if (queryPart.isEmpty()) return emptyMap()
    val out = LinkedHashMap<String, String>()
    for (pair in queryPart.split('&')) {
      if (pair.isEmpty()) continue
      val eq = pair.indexOf('=')
      val rawKey = if (eq >= 0) pair.substring(0, eq) else pair
      val rawVal = if (eq >= 0) pair.substring(eq + 1) else ""
      val key = java.net.URLDecoder.decode(rawKey, "UTF-8")
      val value = java.net.URLDecoder.decode(rawVal, "UTF-8")
      if (key.isNotEmpty()) out[key] = value
    }
    return out
  }

  fun sendEmailOtp(origin: String = DEFAULT_CLOUD_ORIGIN, email: String) {
    val cleanEmail = email.trim().lowercase()
    require(cleanEmail.contains("@") && cleanEmail.length <= 254) { "INVALID_EMAIL" }
    val payload = JSONObject()
      .put("email", cleanEmail)
      .put("type", "sign-in")
      .toString()
    val res = execute(
      PairingProtocol.secureOrigin(origin),
      "/api/auth/email-otp/send-verification-otp",
      "POST",
      payload,
    )
    if (res.status !in 200..299) throw parseCloudError(res)
  }

  fun signInWithEmailOtp(
    origin: String = DEFAULT_CLOUD_ORIGIN,
    email: String,
    otp: String,
    deviceName: String? = null,
  ): CloudTokens {
    val cleanEmail = email.trim().lowercase()
    val cleanOtp = otp.trim()
    require(cleanEmail.contains("@") && cleanOtp.length in 4..12) { "INVALID_OTP" }
    val body = JSONObject()
      .put("email", cleanEmail)
      .put("otp", cleanOtp)
      .put("clientKind", CLOUD_CLIENT_KIND)
    deviceName?.trim()?.takeIf(String::isNotEmpty)?.let { body.put("deviceName", it.take(80)) }
    val res = execute(
      PairingProtocol.secureOrigin(origin),
      "/api/cloud/mobile/auth/email-otp",
      "POST",
      body.toString(),
    )
    if (res.status !in 200..299) throw parseCloudError(res)
    return parseTokens(JSONObject(res.body), fallbackEmail = cleanEmail)
  }

  fun refresh(origin: String = DEFAULT_CLOUD_ORIGIN, refreshToken: String): CloudTokens {
    require(refreshToken.isNotBlank()) { "MISSING_REFRESH_TOKEN" }
    val body = JSONObject().put("refreshToken", refreshToken).toString()
    val res = execute(
      PairingProtocol.secureOrigin(origin),
      "/api/cloud/mobile/auth/refresh",
      "POST",
      body,
    )
    if (res.status !in 200..299) throw parseCloudError(res)
    return parseTokens(JSONObject(res.body), fallbackRefreshToken = refreshToken)
  }

  fun logout(origin: String = DEFAULT_CLOUD_ORIGIN, accessToken: String?, refreshToken: String?) {
    val headers = buildMap {
      if (!accessToken.isNullOrBlank()) put("Authorization", "Bearer $accessToken")
    }
    val body = JSONObject().apply {
      if (!refreshToken.isNullOrBlank()) put("refreshToken", refreshToken)
    }.toString()
    runCatching {
      execute(
        PairingProtocol.secureOrigin(origin),
        "/api/cloud/mobile/auth/logout",
        "POST",
        body,
        headers,
      )
    }
  }

  fun bootstrap(origin: String = DEFAULT_CLOUD_ORIGIN, accessToken: String): CloudBootstrap {
    val res = execute(
      PairingProtocol.secureOrigin(origin),
      "/api/cloud/bootstrap",
      "GET",
      null,
      mapOf("Authorization" to "Bearer $accessToken"),
    )
    if (res.status !in 200..299) throw parseCloudError(res)
    return parseBootstrap(JSONObject(res.body))
  }

  private fun parseBootstrap(json: JSONObject): CloudBootstrap {
    val user = json.optJSONObject("user")
    val credits = json.optJSONObject("credits")
    val cell = json.optJSONObject("cell")
    val availableMicro = parseCreditMicro(credits, "availableCreditMicro")
    val grantedMicro = parseCreditMicro(credits, "grantedCreditMicro")
    val purchasedMicro = parseCreditMicro(credits, "purchasedCreditMicro")
    val minWakeMicro = parseCreditMicro(credits, "minWakeCreditMicro")
    val balance = when {
      availableMicro != null -> maxOf(0L, availableMicro) / CLOUD_MICRO_PER_CREDIT
      credits?.has("balance") == true && !credits.isNull("balance") -> credits.optLong("balance")
      credits?.has("available") == true && !credits.isNull("available") -> credits.optLong("available")
      json.has("creditsBalance") && !json.isNull("creditsBalance") -> json.optLong("creditsBalance")
      else -> null
    }
    val grantedCredits = when {
      grantedMicro != null -> maxOf(0L, grantedMicro) / CLOUD_MICRO_PER_CREDIT
      credits?.has("granted") == true && !credits.isNull("granted") -> credits.optLong("granted")
      else -> null
    }
    val purchasedCredits = when {
      purchasedMicro != null -> maxOf(0L, purchasedMicro) / CLOUD_MICRO_PER_CREDIT
      credits?.has("purchased") == true && !credits.isNull("purchased") -> credits.optLong("purchased")
      else -> null
    }
    val cellState = cell?.optString("state")?.takeIf(String::isNotBlank)
      ?: cell?.optString("status")?.takeIf(String::isNotBlank)
      ?: cell?.optString("lifecycle")?.takeIf(String::isNotBlank)
    val cellReady = cell?.optBoolean("ready", false) == true || cellState == "running" || cellState == "online"
    val access = json.optJSONObject("access")
    val accessAllowed = if (access != null && access.has("allowed")) access.optBoolean("allowed", true) else true
    return CloudBootstrap(
      userId = user?.optString("id")?.takeIf(String::isNotBlank),
      email = user?.optString("email")?.takeIf(String::isNotBlank),
      displayName = user?.optString("name")?.takeIf(String::isNotBlank),
      creditsBalance = balance,
      grantedCredits = grantedCredits,
      purchasedCredits = purchasedCredits,
      availableCreditMicro = availableMicro,
      grantedCreditMicro = grantedMicro,
      purchasedCreditMicro = purchasedMicro,
      minWakeCreditMicro = minWakeMicro,
      cellState = cellState,
      cellReady = cellReady,
      accessAllowed = accessAllowed,
      accessStatus = access?.optString("status")?.takeIf(String::isNotBlank),
      waitlistStatus = access?.optString("waitlistStatus")?.takeIf(String::isNotBlank),
      accessReason = access?.optString("reason")?.takeIf(String::isNotBlank),
    )
  }

  private fun parseCreditMicro(json: JSONObject?, key: String): Long? {
    if (json == null || !json.has(key) || json.isNull(key)) return null
    val raw = json.opt(key) ?: return null
    return when (raw) {
      is Number -> raw.toLong()
      is String -> raw.trim().toLongOrNull()
      else -> null
    }
  }

  fun redeemInviteCode(origin: String = DEFAULT_CLOUD_ORIGIN, accessToken: String, code: String) {
    val cleaned = code.trim()
    require(cleaned.isNotEmpty()) { "INVALID_INVITE_CODE" }
    val body = JSONObject().put("code", cleaned).toString()
    val res = execute(
      PairingProtocol.secureOrigin(origin),
      "/api/cloud/access/redeem",
      "POST",
      body,
      mapOf("Authorization" to "Bearer $accessToken"),
    )
    if (res.status !in 200..299) throw parseCloudError(res)
  }

  fun joinWaitlist(origin: String = DEFAULT_CLOUD_ORIGIN, accessToken: String, note: String? = null) {
    val body = JSONObject().apply {
      note?.trim()?.takeIf(String::isNotEmpty)?.let { put("note", it.take(500)) }
    }.toString()
    val res = execute(
      PairingProtocol.secureOrigin(origin),
      "/api/cloud/access/waitlist",
      "POST",
      body,
      mapOf("Authorization" to "Bearer $accessToken"),
    )
    if (res.status !in 200..299) throw parseCloudError(res)
  }

  fun prewarm(origin: String = DEFAULT_CLOUD_ORIGIN, accessToken: String) {
    runCatching {
      execute(
        PairingProtocol.secureOrigin(origin),
        "/api/cloud/prewarm?wait=false",
        "POST",
        "{}",
        mapOf("Authorization" to "Bearer $accessToken"),
      )
    }
  }

  fun deleteAccount(origin: String = DEFAULT_CLOUD_ORIGIN, accessToken: String) {
    val body = JSONObject().put("confirm", "DELETE").toString()
    val res = execute(
      PairingProtocol.secureOrigin(origin),
      "/api/cloud/account/delete",
      "POST",
      body,
      mapOf("Authorization" to "Bearer $accessToken"),
    )
    if (res.status !in 200..299) throw parseCloudError(res)
  }

  fun fetchCompanionDevices(origin: String = DEFAULT_CLOUD_ORIGIN, accessToken: String): List<CloudCompanionDevice> {
    val res = execute(
      PairingProtocol.secureOrigin(origin),
      "/api/cloud/companion/devices",
      "GET",
      null,
      mapOf("Authorization" to "Bearer $accessToken"),
    )
    if (res.status !in 200..299) throw parseCloudError(res)
    val online = JSONObject(res.body).optJSONArray("online") ?: return emptyList()
    val out = mutableListOf<CloudCompanionDevice>()
    for (i in 0 until online.length()) {
      val item = online.optJSONObject(i) ?: continue
      val deviceId = item.optString("deviceId").takeIf(String::isNotBlank) ?: continue
      val projectsJson = item.optJSONArray("projects")
      val projects = buildList {
        if (projectsJson != null) {
          for (j in 0 until projectsJson.length()) {
            val p = projectsJson.optJSONObject(j) ?: continue
            val pid = p.optString("id").takeIf(String::isNotBlank) ?: continue
            val label = p.optString("label").takeIf(String::isNotBlank) ?: continue
            add(
              CloudCompanionProject(
                id = pid,
                label = label,
                tier = p.optString("tier", "read_only"),
                gitBranch = p.optString("gitBranch").takeIf(String::isNotBlank),
                allowCodingAgent = p.optBoolean("allowCodingAgent", false),
              ),
            )
          }
        }
      }
      val agentsJson = item.optJSONArray("codingAgents")
      val codingAgents = buildList {
        if (agentsJson != null) {
          for (k in 0 until agentsJson.length()) {
            agentsJson.optString(k).takeIf(String::isNotBlank)?.let(::add)
          }
        }
      }
      out.add(
        CloudCompanionDevice(
          deviceId = deviceId,
          kind = item.optString("kind", "desktop"),
          displayName = item.optString("displayName", "xopc Desktop"),
          platform = item.optString("platform", "desktop"),
          paused = item.optBoolean("paused", false),
          screenLocked = item.optBoolean("screenLocked", false),
          unattendedMode = item.optString("unattendedMode", "locked_block"),
          activeToolLabel = item.optString("activeToolLabel").takeIf(String::isNotBlank),
          chromeConnected = item.optBoolean("chromeConnected", false),
          projects = projects,
          codingAgents = codingAgents,
        ),
      )
    }
    return out
  }

  fun setCompanionPaused(
    origin: String = DEFAULT_CLOUD_ORIGIN,
    accessToken: String,
    deviceId: String,
    paused: Boolean,
  ) {
    val encodedId = java.net.URLEncoder.encode(deviceId, "UTF-8").replace("+", "%20")
    val body = JSONObject().put("paused", paused).toString()
    val res = execute(
      PairingProtocol.secureOrigin(origin),
      "/api/cloud/companion/devices/$encodedId/pause",
      "POST",
      body,
      mapOf("Authorization" to "Bearer $accessToken"),
    )
    if (res.status !in 200..299) throw parseCloudError(res)
  }

  private fun parseTokens(
    json: JSONObject,
    fallbackEmail: String? = null,
    fallbackRefreshToken: String? = null,
  ): CloudTokens {
    val now = clockMs()
    val access = json.optString("accessToken").takeIf(String::isNotBlank)
      ?: throw CloudAuthException(502, "INVALID_RESPONSE", "Missing accessToken")
    val refresh = json.optString("refreshToken").takeIf(String::isNotBlank)
      ?: fallbackRefreshToken
      ?: throw CloudAuthException(502, "INVALID_RESPONSE", "Missing refreshToken")
    val accessExp = when {
      json.has("accessTokenExpiresAt") && !json.isNull("accessTokenExpiresAt") ->
        normalizeEpochMs(json.optLong("accessTokenExpiresAt"))
      json.has("expiresIn") && !json.isNull("expiresIn") ->
        now + json.optLong("expiresIn", 3600L) * 1_000L
      else -> now + 3_600_000L
    }
    val refreshExp = when {
      json.has("refreshTokenExpiresAt") && !json.isNull("refreshTokenExpiresAt") ->
        normalizeEpochMs(json.optLong("refreshTokenExpiresAt"))
      json.has("refreshExpiresAt") && !json.isNull("refreshExpiresAt") ->
        normalizeEpochMs(json.optLong("refreshExpiresAt"))
      json.has("refreshExpiresIn") && !json.isNull("refreshExpiresIn") ->
        now + json.optLong("refreshExpiresIn", 2_592_000L) * 1_000L
      else -> now + 30L * 24L * 3_600_000L
    }
    val user = json.optJSONObject("user")
    val embeddedBootstrap = json.optJSONObject("bootstrap")?.let(::parseBootstrap)
    return CloudTokens(
      accessToken = access,
      refreshToken = refresh,
      accessTokenExpiresAt = accessExp,
      refreshTokenExpiresAt = refreshExp,
      userId = user?.optString("id")?.takeIf(String::isNotBlank),
      email = user?.optString("email")?.takeIf(String::isNotBlank) ?: fallbackEmail,
      displayName = user?.optString("name")?.takeIf(String::isNotBlank),
      bootstrap = embeddedBootstrap,
    )
  }

  private fun normalizeEpochMs(raw: Long): Long =
    if (raw in 1L..99_999_999_999L) raw * 1_000L else raw

  private fun parseCloudError(res: CloudHttpResponse): CloudAuthException {
    val json = runCatching { JSONObject(res.body) }.getOrNull()
    val errorObj = json?.optJSONObject("error")
    val code = errorObj?.optString("code")?.takeIf(String::isNotBlank)
      ?: json?.optString("code")?.takeIf(String::isNotBlank)
      ?: (json?.opt("error") as? String)?.takeIf(String::isNotBlank)
    val message = errorObj?.optString("message")?.takeIf(String::isNotBlank)
      ?: json?.optString("message")?.takeIf(String::isNotBlank)
      ?: code
      ?: "Cloud request failed (${res.status})"
    return CloudAuthException(res.status, code, message)
  }
}

internal object DefaultCloudHttpTransport : CloudHttpTransport {
  private const val MAX_RESPONSE_BYTES = 1024 * 1024
  private const val JSON_MEDIA_TYPE = "application/json; charset=utf-8"
  private val httpClient by lazy { GatewayHttpClients.withTimeouts(10_000, 20_000) }

  private fun canRetryIOException(method: String, path: String, error: IOException): Boolean {
    if (method == "GET" || path.startsWith("/api/cloud/prewarm")) return true
    if (path == "/api/cloud/mobile/auth/refresh") {
      // Only retry token refresh on pre-send failures so a rotated one-shot refresh token is never replayed.
      return error is ConnectException || error is UnknownHostException || error is SSLException
    }
    return false
  }

  private fun canRetryStatus(method: String, path: String, status: Int): Boolean {
    if (status !in setOf(502, 503, 504)) return false
    return method == "GET" || path.startsWith("/api/cloud/prewarm") || path == "/api/cloud/mobile/auth/refresh"
  }

  override fun execute(
    origin: String,
    path: String,
    method: String,
    body: String?,
    headers: Map<String, String>,
  ): CloudHttpResponse {
    var attempt = 0
    while (true) {
      try {
        val response = executeOnce(origin, path, method, body, headers)
        if (attempt == 0 && canRetryStatus(method, path, response.status) && !Thread.currentThread().isInterrupted) {
          attempt++
          Thread.sleep(250L)
          continue
        }
        return response
      } catch (error: IOException) {
        if (attempt == 0 && canRetryIOException(method, path, error) && !Thread.currentThread().isInterrupted) {
          attempt++
          Thread.sleep(250L)
          continue
        }
        throw error
      }
    }
  }

  private fun executeOnce(
    origin: String,
    path: String,
    method: String,
    body: String?,
    headers: Map<String, String>,
  ): CloudHttpResponse {
    val builder = Request.Builder()
      .url(origin.trimEnd('/') + path)
      .header("Accept", "application/json")
    headers.forEach { (k, v) -> builder.header(k, v) }
    val requestBody = if (body != null && method != "GET" && method != "HEAD") {
      builder.header("Content-Type", JSON_MEDIA_TYPE)
      body.toByteArray(Charsets.UTF_8).toRequestBody(JSON_MEDIA_TYPE.toMediaType())
    } else null
    builder.method(method, requestBody)
    return httpClient.newCall(builder.build()).execute().use { res ->
      val text = res.body.byteStream().use { readBounded(it) }
      CloudHttpResponse(res.code, text)
    }
  }

  private fun readBounded(input: InputStream): String {
    val out = ByteArrayOutputStream()
    val buf = ByteArray(4096)
    while (true) {
      val n = input.read(buf)
      if (n < 0) break
      require(out.size() + n <= MAX_RESPONSE_BYTES) { "RESPONSE_TOO_LARGE" }
      out.write(buf, 0, n)
    }
    return out.toString("UTF-8")
  }
}
