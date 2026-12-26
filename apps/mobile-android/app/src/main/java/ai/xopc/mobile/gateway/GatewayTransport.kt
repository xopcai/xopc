package ai.xopc.mobile.gateway

import java.io.File
import java.io.InputStream
import java.net.URL
import java.net.URI
import java.net.HttpURLConnection
import java.net.Proxy
import org.json.JSONObject
import java.util.UUID

class GatewayHttpException(
  val status: Int,
  val code: String? = null,
  val detail: String? = null,
  val body: String? = null,
) :
  Exception("Gateway HTTP $status${code?.let { ":$it" } ?: ""}${detail?.let { ": $it" } ?: ""}")

interface GatewayHttp {
  fun request(origin: String, path: String, method: String = "GET", body: String = "", bearer: String = ""): String
  fun cancelVoiceCall(origin: String, bearer: String, body: String) {
    request(origin, "/api/voice/realtime/sessions/cancel", "POST", body, bearer)
  }
  fun requestWithHeaders(origin: String, path: String, method: String, body: String, bearer: String,
    headers: Map<String, String>): String = request(origin, path, method, body, bearer)
  fun requestBytes(origin: String, path: String, bearer: String = ""): ByteArray =
    request(origin, path, "GET", "", bearer).toByteArray(Charsets.UTF_8)
  fun downloadMedia(origin: String, path: String, bearer: String, destination: File): Unit =
    throw UnsupportedOperationException("MEDIA_DOWNLOAD_UNAVAILABLE")
  fun postBytes(origin: String, path: String, body: String, bearer: String): ByteArray =
    throw UnsupportedOperationException("BINARY_POST_UNAVAILABLE")
  fun uploadMultipart(origin: String, path: String, bearer: String, name: String,
    mimeType: String, bytes: ByteArray, mutationId: String, durationSeconds: Int? = null): String =
    throw UnsupportedOperationException("MULTIPART_UNAVAILABLE")
  fun writeProductMedia(origin: String, path: String, method: String, bearer: String,
    contentType: String, parts: List<ByteArray>, headers: Map<String, String>): String =
    throw UnsupportedOperationException("PRODUCT_MEDIA_UNAVAILABLE")
  fun transcribeAudio(origin: String, bearer: String, bytes: ByteArray, language: String): String =
    throw UnsupportedOperationException("TRANSCRIPTION_UNAVAILABLE")
}

/** HTTPS-only transport for Gateway API calls; the caller must verify signed identity proofs. */
class GatewayTransport : GatewayHttp {
  override fun transcribeAudio(origin: String, bearer: String, bytes: ByteArray,
    language: String): String {
    require(bytes.size in 1..(4 * 1024 * 1024) && language in setOf("", "zh", "en")) {
      "INVALID_RECORDING_SIZE"
    }
    val boundary = "xopc-${UUID.randomUUID()}"
    val prefix = ("--$boundary\r\nContent-Disposition: form-data; name=\"audio\"; " +
      "filename=\"voice.m4a\"\r\nContent-Type: audio/m4a\r\n\r\n").toByteArray(Charsets.UTF_8)
    val suffix = ("\r\n" + (if (language.isNotEmpty())
      "--$boundary\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\n$language\r\n"
      else "") + "--$boundary--\r\n").toByteArray(Charsets.UTF_8)
    val connection = openGatewayConnection(origin, "/api/voice/transcriptions")
    try {
      connection.requestMethod = "POST"
      connection.instanceFollowRedirects = false
      connection.connectTimeout = 8_000
      connection.readTimeout = 60_000
      connection.doOutput = true
      connection.setFixedLengthStreamingMode(prefix.size + bytes.size + suffix.size)
      connection.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
      connection.setRequestProperty("Authorization", "Bearer $bearer")
      DeviceRequestProof.apply(connection, bearer, listOf(prefix, bytes, suffix))
      connection.outputStream.use { it.write(prefix); it.write(bytes); it.write(suffix) }
      val status = connection.responseCode
      if (status !in 200..299) throw GatewayHttpException(status)
      return connection.inputStream.use { readBounded(it).toString(Charsets.UTF_8) }
    } finally { connection.disconnect() }
  }
  override fun request(origin: String, path: String, method: String, body: String, bearer: String): String =
    requestWithHeaders(origin, path, method, body, bearer, emptyMap())

  override fun requestWithHeaders(origin: String, path: String, method: String, body: String,
    bearer: String, headers: Map<String, String>): String =
    requestWithTimeouts(origin, path, method, body, bearer, headers, 8_000,
      when (path) {
        "/api/realtime/tickets", "/api/health" -> 10_000
        "/api/memory/consolidate", "/api/memory/quick-correct" -> 90_000
        else -> 30_000
      })

  override fun cancelVoiceCall(origin: String, bearer: String, body: String) {
    requestWithTimeouts(origin, "/api/voice/realtime/sessions/cancel", "POST", body, bearer, emptyMap(), 3_000, 3_000)
  }

  private fun requestWithTimeouts(origin: String, path: String, method: String, body: String,
    bearer: String, headers: Map<String, String>, connectTimeoutMs: Int, readTimeoutMs: Int): String {
    require(method in setOf("GET", "POST", "PATCH", "PUT", "DELETE")) { "INVALID_METHOD" }
    require(method != "GET" || body.isEmpty()) { "INVALID_BODY" }
    val bodyBytes = body.toByteArray(Charsets.UTF_8)
    val maxRequestBytes = if (isAttachmentInputPath(path, method)) MAX_ATTACHMENT_REQUEST_BYTES else MAX_BYTES
    require(bodyBytes.size <= maxRequestBytes) { "REQUEST_TOO_LARGE" }
    val connection = openGatewayConnection(origin, apiPath(path))
    try {
      connection.requestMethod = method
      connection.instanceFollowRedirects = false
      connection.connectTimeout = connectTimeoutMs
      connection.readTimeout = readTimeoutMs
      connection.setRequestProperty("Accept", "application/json")
      if (bearer.isNotEmpty()) connection.setRequestProperty("Authorization", "Bearer $bearer")
      headers.forEach { (name, value) ->
        require(when (name) {
          "X-Xopc-Expected-Session-Key", "Idempotency-Key" ->
            value.matches(Regex("[0-9a-fA-F-]{36}"))
          "x-xopc-client-instance-id" ->
            value.matches(Regex("[A-Za-z0-9._-]{8,128}"))
          "x-xopc-client-kind" ->
            value in setOf("android", "ios", "harmony", "electron")
          else -> false
        }) { "INVALID_REQUEST_HEADER" }
        connection.setRequestProperty(name, value)
      }
      if (body.isNotEmpty() || method == "POST" || method == "PATCH" || method == "PUT") {
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
        DeviceRequestProof.apply(connection, bearer, listOf(body.toByteArray(Charsets.UTF_8)))
        connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
      } else {
        if (method == "DELETE") {
          // Android's OkHttp-backed HttpURLConnectionImpl injects
          // `Content-Type: application/x-www-form-urlencoded` for every method where
          // `HttpMethod.permitsRequestBody` is true (including bodyless DELETE) when
          // Content-Type is unset, which happens after DeviceRequestProof signs an empty header.
          connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
        }
        DeviceRequestProof.apply(connection, bearer)
      }
      val status = connection.responseCode
      if (status !in 200..299) {
        val rawBody = connection.errorStream?.use { input ->
          runCatching { readBounded(input).toString(Charsets.UTF_8) }.getOrNull()
        }
        val parsedJson = rawBody?.let { runCatching { JSONObject(it) }.getOrNull() }
        val error = parsedJson?.optJSONObject("error")
        val rawCode = error?.optString("code")?.takeIf(String::isNotBlank)
          ?: parsedJson?.optString("code")?.takeIf(String::isNotBlank)
          ?: (parsedJson?.opt("error") as? String)?.takeIf(String::isNotBlank)
        val code = rawCode?.takeIf { it.matches(Regex("[A-Za-z0-9_-]{1,80}")) }
        val detail = error?.optString("message")?.takeIf { it.isNotBlank() }?.take(240)
          ?: parsedJson?.optString("message")?.takeIf { it.isNotBlank() }?.take(240)
        throw GatewayHttpException(status, code, detail, rawBody)
      }
      return connection.inputStream.use { input -> readBounded(input).toString(Charsets.UTF_8) }
    } finally {
      connection.disconnect()
    }
  }

  override fun requestBytes(origin: String, path: String, bearer: String): ByteArray =
    getMedia(origin, path, bearer, ::readMediaBounded)

  override fun downloadMedia(origin: String, path: String, bearer: String, destination: File) {
    getMedia(origin, path, bearer) { input ->
      destination.outputStream().use { output ->
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        while (true) {
          val count = input.read(buffer)
          if (count < 0) break
          total += count
          require(total <= 256L * 1024 * 1024) { "MEDIA_TOO_LARGE" }
          output.write(buffer, 0, count)
        }
        require(total > 0) { "EMPTY_MEDIA" }
      }
    }
  }

  private fun <T> getMedia(origin: String, path: String, bearer: String, read: (InputStream) -> T): T {
    val connection = openGatewayConnection(origin, apiPath(path))
    try {
      connection.requestMethod = "GET"
      connection.instanceFollowRedirects = false
      connection.connectTimeout = 8_000
      connection.readTimeout = 30_000
      if (bearer.isNotEmpty()) connection.setRequestProperty("Authorization", "Bearer $bearer")
      DeviceRequestProof.apply(connection, bearer)
      val status = connection.responseCode
      if (status !in 200..299) throw GatewayHttpException(status)
      return connection.inputStream.use(read)
    } finally {
      connection.disconnect()
    }
  }

  override fun postBytes(origin: String, path: String, body: String, bearer: String): ByteArray {
    require(body.toByteArray(Charsets.UTF_8).size <= MAX_BYTES) { "REQUEST_TOO_LARGE" }
    val connection = openGatewayConnection(origin, apiPath(path))
    try {
      connection.requestMethod = "POST"
      connection.instanceFollowRedirects = false
      connection.connectTimeout = 8_000
      connection.readTimeout = 60_000
      connection.setRequestProperty("Accept", "audio/*")
      connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
      connection.setRequestProperty("Authorization", "Bearer $bearer")
      connection.doOutput = true
      DeviceRequestProof.apply(connection, bearer, listOf(body.toByteArray(Charsets.UTF_8)))
      connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
      val status = connection.responseCode
      if (status !in 200..299) throw GatewayHttpException(status)
      return connection.inputStream.use(::readMediaBounded)
    } finally { connection.disconnect() }
  }

  override fun writeProductMedia(origin: String, path: String, method: String, bearer: String,
    contentType: String, parts: List<ByteArray>, headers: Map<String, String>): String {
    val connection = openGatewayConnection(origin, apiPath(path))
    try {
      connection.requestMethod = method
      connection.instanceFollowRedirects = false
      connection.connectTimeout = 8_000
      connection.readTimeout = 60_000
      connection.doOutput = true
      connection.setFixedLengthStreamingMode(parts.sumOf { it.size.toLong() })
      connection.setRequestProperty("Content-Type", contentType)
      connection.setRequestProperty("Authorization", "Bearer $bearer")
      headers.forEach(connection::setRequestProperty)
      DeviceRequestProof.apply(connection, bearer, parts)
      connection.outputStream.use { output -> parts.forEach { output.write(it) } }
      val status = connection.responseCode
      if (status !in 200..299) throw GatewayHttpException(status)
      return connection.inputStream.use { readBounded(it).toString(Charsets.UTF_8) }
    } finally { connection.disconnect() }
  }

  override fun uploadMultipart(origin: String, path: String, bearer: String, name: String,
    mimeType: String, bytes: ByteArray, mutationId: String, durationSeconds: Int?): String {
    require(bytes.size in 1..(8 * 1024 * 1024) && name.length in 1..255 &&
      name.none { it.code < 32 || it == '"' || it == '\\' } &&
      mimeType.matches(Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+")) &&
      mutationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_MEDIA_UPLOAD" }
    val boundary = "xopc-${UUID.randomUUID()}"
    val prefix = ("--$boundary\r\nContent-Disposition: form-data; name=\"file\"; " +
      "filename=\"$name\"\r\nContent-Type: $mimeType\r\n\r\n").toByteArray(Charsets.UTF_8)
    val suffix = ("\r\n" + (durationSeconds?.let {
      require(it in 1..600) { "INVALID_MEDIA_DURATION" }
      "--$boundary\r\nContent-Disposition: form-data; name=\"duration\"\r\n\r\n$it\r\n"
    } ?: "") + "--$boundary--\r\n").toByteArray(Charsets.UTF_8)
    val connection = openGatewayConnection(origin, apiPath(path))
    try {
      connection.requestMethod = "POST"
      connection.instanceFollowRedirects = false
      connection.connectTimeout = 8_000
      connection.readTimeout = 60_000
      connection.doOutput = true
      connection.setFixedLengthStreamingMode(prefix.size + bytes.size + suffix.size)
      connection.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
      connection.setRequestProperty("Authorization", "Bearer $bearer")
      connection.setRequestProperty("Idempotency-Key", mutationId)
      DeviceRequestProof.apply(connection, bearer, listOf(prefix, bytes, suffix))
      connection.outputStream.use { output ->
        output.write(prefix); output.write(bytes); output.write(suffix)
      }
      if (connection.responseCode != 201) throw GatewayHttpException(connection.responseCode)
      return connection.inputStream.use { readBounded(it).toString(Charsets.UTF_8) }
    } finally { connection.disconnect() }
  }

  companion object {
    private const val MAX_BYTES = 5 * 1024 * 1024
    private const val MAX_RESPONSE_BYTES = 16 * 1024 * 1024
    private const val MAX_ATTACHMENT_REQUEST_BYTES = 56 * 1024 * 1024
    private val pathPattern = Regex("^/api/[A-Za-z0-9_./%-]+(?:\\?[A-Za-z0-9_&=%+.*-]*)?$")

    private fun isAttachmentInputPath(path: String, method: String): Boolean {
      val clean = path.substringBefore('?')
      return (method == "POST" && clean == "/api/tasks") ||
        ((method == "POST" || method == "PATCH") && clean.contains("/inputs"))
    }

    fun apiPath(path: String): String {
      require(pathPattern.matches(path)) { "INVALID_API_PATH" }
      val uri = URI(path)
      require(!uri.isAbsolute && uri.rawFragment == null && uri.rawAuthority == null &&
        uri.path.split('/').none { it == "." || it == ".." || '\\' in it }) { "INVALID_API_PATH" }
      return path
    }

    private fun readBounded(input: InputStream): ByteArray {
      val output = java.io.ByteArrayOutputStream()
      val chunk = ByteArray(8192)
      while (true) {
        val count = input.read(chunk)
        if (count < 0) break
        require(output.size() + count <= MAX_RESPONSE_BYTES) { "RESPONSE_TOO_LARGE" }
        output.write(chunk, 0, count)
      }
      return output.toByteArray()
    }

    private fun readMediaBounded(input: InputStream): ByteArray {
      val output = java.io.ByteArrayOutputStream()
      val chunk = ByteArray(8192)
      while (true) {
        val count = input.read(chunk)
        if (count < 0) break
        require(output.size() + count <= 16 * 1024 * 1024) { "RESPONSE_TOO_LARGE" }
        output.write(chunk, 0, count)
      }
      return output.toByteArray()
    }
  }
}

internal fun openGatewayConnection(origin: String, path: String): HttpURLConnection {
  val normalized = origin.trimEnd('/')
  val guard = XopcLinkLoopback.guard(normalized)
  if (guard == null) return URL(PairingProtocol.secureOrigin(origin) + path).openConnection() as HttpURLConnection
  return (URL(normalized + path).openConnection(Proxy.NO_PROXY) as HttpURLConnection).apply {
    setRequestProperty(XopcLinkLoopback.GUARD_HEADER, guard)
  }
}
