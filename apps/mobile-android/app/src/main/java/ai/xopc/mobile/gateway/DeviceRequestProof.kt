package ai.xopc.mobile.gateway

import java.io.File
import java.security.MessageDigest
import java.net.URI
import java.net.HttpURLConnection
import okhttp3.Request

/** Shared byte-level proof format. Keys remain owned by DeviceIdentity. */
object DeviceRequestProof {
  private data class Binding(val gatewayId: String, val identity: DeviceIdentity, val offsetMs: Long)
  private val tokens = LinkedHashMap<String, Binding>()
  private val origins = LinkedHashMap<String, Binding>()

  @Synchronized
  fun register(token: String, gatewayId: String, routes: List<GatewayRoute>, identity: DeviceIdentity, offsetMs: Long = 0) {
    val binding = Binding(gatewayId, identity, offsetMs)
    tokens[token] = binding
    routes.forEach { origins[it.url.trimEnd('/')] = binding }
    while (tokens.size > 128) tokens.remove(tokens.keys.first())
  }

  fun digest(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes)
    .joinToString("") { "%02x".format(it.toInt() and 255) }

  fun message(gatewayId: String, credential: String, method: String, target: String, bodyHash: String,
    headers: List<String>, timestamp: Long, nonce: String): String =
    (listOf("xopc-request-v1", gatewayId, digest(credential.toByteArray(Charsets.UTF_8)), method, target, bodyHash)
      + headers + listOf(timestamp.toString(), nonce)).joinToString("\n")

  private fun proofFromDigest(binding: Binding, credential: String, method: String, target: String,
    digest: String, headers: List<String>): String {
    val timestamp = System.currentTimeMillis() + binding.offsetMs
    val nonce = binding.identity.nonce()
    val message = message(binding.gatewayId, credential, method, target, digest, headers, timestamp, nonce)
    return "$timestamp.$nonce.$digest.${binding.identity.sign(message)}"
  }

  private fun proof(binding: Binding, credential: String, method: String, target: String,
    body: List<ByteArray>, headers: List<String>): String {
    val hash = MessageDigest.getInstance("SHA-256")
    body.forEach(hash::update)
    val digest = hash.digest().joinToString("") { "%02x".format(it.toInt() and 255) }
    return proofFromDigest(binding, credential, method, target, digest, headers)
  }

  private fun streamingMultipartDigest(prefix: ByteArray, file: File, suffix: ByteArray): String {
    val hash = MessageDigest.getInstance("SHA-256")
    hash.update(prefix)
    val buffer = ByteArray(64 * 1024)
    file.inputStream().use { input ->
      while (true) {
        val read = input.read(buffer)
        if (read <= 0) break
        hash.update(buffer, 0, read)
      }
    }
    hash.update(suffix)
    return hash.digest().joinToString("") { "%02x".format(it.toInt() and 255) }
  }

  @Synchronized
  fun apply(connection: HttpURLConnection, bearer: String, body: List<ByteArray> = emptyList()) {
    if (!bearer.startsWith("xopc_at_")) return
    val binding = tokens[bearer] ?: error("DEVICE_PROOF_CONTEXT_MISSING")
    val uri = connection.url.toURI()
    require(origins["${uri.scheme}://${uri.rawAuthority}"]?.gatewayId == binding.gatewayId) { "GATEWAY_IDENTITY_MISMATCH" }
    val target = uri.rawPath + (uri.rawQuery?.let { "?$it" } ?: "")
    val headers = listOf("Content-Type", "Idempotency-Key", "X-Xopc-Expected-Session-Key", "x-endpoint-id", "x-endpoint-upload-token")
      .map { connection.getRequestProperty(it) ?: "" }
    connection.setRequestProperty("X-Xopc-Proof", proof(binding, bearer, connection.requestMethod, target, body, headers))
  }

  @Synchronized
  fun apply(
    builder: Request.Builder,
    url: String,
    method: String,
    bearer: String,
    body: List<ByteArray> = emptyList(),
    headerLookup: (String) -> String? = { null },
  ) {
    if (!bearer.startsWith("xopc_at_")) return
    val binding = tokens[bearer] ?: error("DEVICE_PROOF_CONTEXT_MISSING")
    val uri = URI(url)
    require(origins["${uri.scheme}://${uri.rawAuthority}"]?.gatewayId == binding.gatewayId) { "GATEWAY_IDENTITY_MISMATCH" }
    val target = uri.rawPath + (uri.rawQuery?.let { "?$it" } ?: "")
    val headers = listOf("Content-Type", "Idempotency-Key", "X-Xopc-Expected-Session-Key", "x-endpoint-id", "x-endpoint-upload-token")
      .map { headerLookup(it) ?: "" }
    builder.header("X-Xopc-Proof", proof(binding, bearer, method, target, body, headers))
  }

  fun applyMultipartFile(
    builder: Request.Builder,
    url: String,
    method: String,
    bearer: String,
    prefix: ByteArray,
    file: File,
    suffix: ByteArray,
    headerLookup: (String) -> String? = { null },
  ) {
    if (!bearer.startsWith("xopc_at_")) return
    // Compute SHA-256 over the disk file outside the global DeviceRequestProof lock so
    // concurrent API calls are never blocked during large recording uploads.
    val digest = streamingMultipartDigest(prefix, file, suffix)
    val proofHeader = synchronized(this) {
      val binding = tokens[bearer] ?: error("DEVICE_PROOF_CONTEXT_MISSING")
      val uri = URI(url)
      require(origins["${uri.scheme}://${uri.rawAuthority}"]?.gatewayId == binding.gatewayId) { "GATEWAY_IDENTITY_MISMATCH" }
      val target = uri.rawPath + (uri.rawQuery?.let { "?$it" } ?: "")
      val headers = listOf("Content-Type", "Idempotency-Key", "X-Xopc-Expected-Session-Key", "x-endpoint-id", "x-endpoint-upload-token")
        .map { headerLookup(it) ?: "" }
      proofFromDigest(binding, bearer, method, target, digest, headers)
    }
    builder.header("X-Xopc-Proof", proofHeader)
  }

  @Synchronized
  fun upload(bearer: String, method: String, target: String, bytes: ByteArray, headers: List<String>): String {
    val binding = tokens[bearer] ?: error("DEVICE_PROOF_CONTEXT_MISSING")
    return proof(binding, bearer, method, target, listOf(bytes), headers)
  }

  @Synchronized
  fun connection(origin: String, path: String, ticket: String): String {
    val binding = origins[origin.trimEnd('/')] ?: error("DEVICE_PROOF_CONTEXT_MISSING")
    return proof(binding, ticket, "CONNECT", path, emptyList(), List(5) { "" })
  }
}
