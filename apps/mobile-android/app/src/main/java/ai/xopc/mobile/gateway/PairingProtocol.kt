package ai.xopc.mobile.gateway

import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.UUID
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer

data class P2pLinkInvitation(
  val endpointId: String,
  val relayUrl: String,
  val discoveryUrl: String? = null,
  val directAddrs: List<String> = emptyList(),
)

data class PairingInvitation(
  val pairingId: UUID,
  val pairingToken: String,
  val gatewayId: UUID,
  val gatewayPublicKey: ByteArray,
  val origins: List<String>,
  val expiresAtMs: Long,
  val version: Int = 4,
  val p2pLink: P2pLinkInvitation? = null,
) {
  override fun equals(other: Any?): Boolean = other is PairingInvitation &&
    version == other.version &&
    pairingId == other.pairingId && pairingToken == other.pairingToken &&
    gatewayId == other.gatewayId && gatewayPublicKey.contentEquals(other.gatewayPublicKey) &&
    origins == other.origins && p2pLink == other.p2pLink && expiresAtMs == other.expiresAtMs

  override fun hashCode(): Int = pairingId.hashCode() * 31 + gatewayId.hashCode()
}

data class SignedEnvelope(val signedPayload: String, val signature: String)

/** The Gateway's compact v4 link is the only accepted source of pairing secrets and key pins. */
object PairingProtocol {
  private const val PREFIX = "https://link.xopc.ai/c#"
  private val originPattern = Regex("^https://(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\\[[0-9A-Fa-f:]+\\])(?::([0-9]{1,5}))?/?$")

  fun decodeBase64Url(value: String): ByteArray {
    require(value.matches(Regex("[A-Za-z0-9_-]*")) && value.length % 4 != 1) { "INVALID_BASE64" }
    val bytes = try { Base64.getUrlDecoder().decode(value) } catch (_: IllegalArgumentException) {
      throw IllegalArgumentException("INVALID_BASE64")
    }
    require(Base64.getUrlEncoder().withoutPadding().encodeToString(bytes) == value) { "INVALID_BASE64" }
    return bytes
  }

  fun secureOrigin(value: String): String {
    val match = originPattern.matchEntire(value) ?: throw IllegalArgumentException("INVALID_SECURE_ORIGIN")
    val port = match.groupValues[1].takeIf(String::isNotEmpty)?.toIntOrNull()
    require(port == null || port in 1..65535) { "INVALID_SECURE_ORIGIN" }
    return value.removeSuffix("/")
  }

  private val httpsUrlPattern = Regex("^https://(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\\[[0-9A-Fa-f:]+\\])(?::([0-9]{1,5}))?(?:/[^\\s#@]*)?$")

  fun secureHttpsUrl(value: String): String {
    require(!value.contains('@')) { "INVALID_SECURE_URL" }
    val match = httpsUrlPattern.matchEntire(value) ?: throw IllegalArgumentException("INVALID_SECURE_URL")
    val port = match.groupValues[1].takeIf(String::isNotEmpty)?.toIntOrNull()
    require(port == null || port in 1..65535) { "INVALID_SECURE_URL" }
    return value
  }

  fun isPairingLink(value: String): Boolean = value.trim().startsWith(PREFIX)

  fun isCloudDownloadUrl(value: String): Boolean {
    val trimmed = value.trim()
    if (trimmed.startsWith(PREFIX)) return false
    val uri = runCatching { java.net.URI(trimmed) }.getOrNull() ?: return false
    val host = uri.host?.lowercase() ?: return false
    return host == "xopc.ai" || host == "www.xopc.ai"
  }

  fun readInvitation(link: String, nowMs: Long = System.currentTimeMillis()): PairingInvitation {
    val text = link.trim()
    if (isCloudDownloadUrl(text)) throw IllegalArgumentException("CLOUD_DOWNLOAD_QR")
    require(text.startsWith(PREFIX) && text.length <= 16384) { "INVALID_INVITATION" }
    val bytes = decodeBase64Url(text.substring(PREFIX.length))
    require(bytes.size >= 102) { "INVALID_INVITATION" }
    val input = ByteBuffer.wrap(bytes)
    val version = input.get().toInt() and 0xff
    require(version == 4 || version == 5) { "INVALID_INVITATION" }
    val pairingId = readUuid(input)
    val secret = ByteArray(32).also(input::get)
    val gatewayId = readUuid(input)
    val publicKey = ByteArray(32).also(input::get)
    val expiresAtMs = (input.int.toLong() and 0xffffffffL) * 1000L
    require(expiresAtMs > nowMs) { "INVALID_INVITATION" }

    var p2pLink: P2pLinkInvitation? = null
    if (version == 5) {
      require(input.remaining() >= 2) { "INVALID_INVITATION" }
      val flags = input.get().toInt() and 0xff
      require((flags and 0x03.inv()) == 0) { "INVALID_INVITATION" }
      val hasP2p = (flags and 0x01) != 0
      val hasDiscovery = (flags and 0x02) != 0
      if (hasP2p) {
        require(input.remaining() >= 34) { "INVALID_INVITATION" }
        val endpointBytes = ByteArray(32).also(input::get)
        val endpointId = endpointBytes.joinToString("") { "%02x".format(it) }
        val relayUrl = secureHttpsUrl(readAsciiString(input))
        val discoveryUrl = if (hasDiscovery) secureHttpsUrl(readAsciiString(input)) else null
        p2pLink = P2pLinkInvitation(endpointId, relayUrl, discoveryUrl)
      } else {
        require(!hasDiscovery) { "INVALID_INVITATION" }
      }
    }

    require(input.remaining() >= 1) { "INVALID_INVITATION" }
    val count = input.get().toInt() and 0xff
    if (version == 4) {
      require(count in 1..8) { "INVALID_INVITATION" }
    } else {
      require(count in 0..8 && (count > 0 || p2pLink != null)) { "INVALID_INVITATION" }
    }

    val origins = ArrayList<String>(count)
    repeat(count) {
      val origin = secureOrigin(readAsciiString(input))
      require(origin !in origins) { "INVALID_INVITATION" }
      origins += origin
    }
    require(!input.hasRemaining()) { "INVALID_INVITATION" }
    val encodedSecret = Base64.getUrlEncoder().withoutPadding().encodeToString(secret)
    return PairingInvitation(
      pairingId = pairingId,
      pairingToken = "xopc_pair_${pairingId}_$encodedSecret",
      gatewayId = gatewayId,
      gatewayPublicKey = publicKey,
      origins = origins,
      expiresAtMs = expiresAtMs,
      version = version,
      p2pLink = p2pLink,
    )
  }

  private fun readAsciiString(input: ByteBuffer): String {
    require(input.remaining() >= 2) { "INVALID_INVITATION" }
    val length = input.short.toInt() and 0xffff
    require(length > 0 && input.remaining() >= length) { "INVALID_INVITATION" }
    val raw = ByteArray(length).also(input::get)
    require(raw.all { byte -> byte.toInt() in 0x21..0x7e }) { "INVALID_INVITATION" }
    return String(raw, StandardCharsets.US_ASCII)
  }

  /** Signature covers the base64url text, exactly as in the HarmonyOS client. */
  fun verifyEnvelope(publicKey: ByteArray, envelope: SignedEnvelope): ByteArray {
    require(publicKey.size == 32) { "GATEWAY_IDENTITY_MISMATCH" }
    val signatureBytes = decodeBase64Url(envelope.signature)
    require(signatureBytes.size == 64) { "GATEWAY_IDENTITY_MISMATCH" }
    val verifier = Ed25519Signer()
    verifier.init(false, Ed25519PublicKeyParameters(publicKey, 0))
    val signedText = envelope.signedPayload.toByteArray(StandardCharsets.UTF_8)
    verifier.update(signedText, 0, signedText.size)
    require(verifier.verifySignature(signatureBytes)) { "GATEWAY_IDENTITY_MISMATCH" }
    return decodeBase64Url(envelope.signedPayload)
  }

  private fun readUuid(input: ByteBuffer) = UUID(input.long, input.long)
}
