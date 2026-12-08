package ai.xopc.mobile.gateway

data class PairingProofBody(
  val gatewayId: String,
  val requestId: String,
  val pairingToken: String,
  val timestamp: Long,
  val nonce: String,
  val device: DevicePublicKey? = null,
  val displayName: String = "Android",
  val idempotencyKey: String? = null,
  val initialRefreshToken: String? = null,
  val p2pEndpointId: String? = null,
)

/** Domain-separated strings must match the Gateway's recursively sorted JSON exactly. */
object DeviceProof {
  fun pairing(action: String, body: PairingProofBody): String {
    require(action in setOf("request", "status", "complete", "cancel"))
    val fields = mutableListOf<String>()
    body.device?.let { key ->
      val endpoint = body.p2pEndpointId?.let { "\"p2pEndpointId\":${quoteCanonicalJsonString(it)}," }.orEmpty()
      fields += "\"device\":{\"displayName\":${quoteCanonicalJsonString(body.displayName)},${endpoint}\"platform\":\"android\"," +
        "\"publicKeyJwk\":{\"crv\":${quoteCanonicalJsonString(key.crv)},\"kty\":${quoteCanonicalJsonString(key.kty)}," +
        "\"x\":${quoteCanonicalJsonString(key.x)},\"y\":${quoteCanonicalJsonString(key.y)}}}"
    }
    fields += "\"gatewayId\":${quoteCanonicalJsonString(body.gatewayId)}"
    body.idempotencyKey?.let { fields += "\"idempotencyKey\":${quoteCanonicalJsonString(it)}" }
    body.initialRefreshToken?.let { fields += "\"initialRefreshToken\":${quoteCanonicalJsonString(it)}" }
    fields += "\"nonce\":${quoteCanonicalJsonString(body.nonce)}"
    fields += "\"pairingToken\":${quoteCanonicalJsonString(body.pairingToken)}"
    fields += "\"requestId\":${quoteCanonicalJsonString(body.requestId)}"
    fields += "\"timestamp\":${body.timestamp}"
    return "xopc-device-pairing-v3\nPOST\n$action\n{${fields.joinToString(",")}}"
  }

  fun refresh(credentialId: String, timestamp: Long, nonce: String, requestId: String, nextRefreshToken: String): String =
    "xopc-device-refresh-v2\n$credentialId\n$timestamp\n$nonce\n$requestId\n$nextRefreshToken"
}

// Leave forward slashes literal in signed JSON, as JSON.stringify does.
internal fun quoteCanonicalJsonString(value: String): String = buildString {
  append('"')
  value.forEach { character ->
    when (character) {
      '"' -> append("\\\"")
      '\\' -> append("\\\\")
      '\b' -> append("\\b")
      '\u000c' -> append("\\f")
      '\n' -> append("\\n")
      '\r' -> append("\\r")
      '\t' -> append("\\t")
      else -> if (character.code < 0x20) append("\\u%04x".format(character.code)) else append(character)
    }
  }
  append('"')
}
