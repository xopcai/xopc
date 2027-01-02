package ai.xopc.mobile.gateway

import java.io.File
import java.io.InputStream
import java.io.InterruptedIOException
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URI
import java.net.URL
import java.util.UUID
import java.util.concurrent.TimeUnit
import okhttp3.ConnectionPool
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSink
import org.json.JSONObject

class GatewayHttpException(
  val status: Int,
  val code: String? = null,
  val detail: String? = null,
  val body: String? = null,
  val retryAfterMs: Long? = null,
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
  fun requestBytesWithHeaders(origin: String, path: String, bearer: String,
    headers: Map<String, String>): ByteArray = requestBytes(origin, path, bearer)
  fun downloadMedia(origin: String, path: String, bearer: String, destination: File): Unit =
    throw UnsupportedOperationException("MEDIA_DOWNLOAD_UNAVAILABLE")
  fun downloadMediaWithHeaders(origin: String, path: String, bearer: String, destination: File,
    headers: Map<String, String>): Unit = downloadMedia(origin, path, bearer, destination)
  fun postBytes(origin: String, path: String, body: String, bearer: String): ByteArray =
    throw UnsupportedOperationException("BINARY_POST_UNAVAILABLE")
  fun postBytesWithHeaders(origin: String, path: String, body: String, bearer: String,
    headers: Map<String, String>): ByteArray = postBytes(origin, path, body, bearer)
  fun uploadMultipart(origin: String, path: String, bearer: String, name: String,
    mimeType: String, bytes: ByteArray, mutationId: String, durationSeconds: Int? = null): String =
    throw UnsupportedOperationException("MULTIPART_UNAVAILABLE")
  fun uploadMultipartWithHeaders(origin: String, path: String, bearer: String, name: String,
    mimeType: String, bytes: ByteArray, mutationId: String, durationSeconds: Int? = null,
    headers: Map<String, String> = emptyMap()): String =
    uploadMultipart(origin, path, bearer, name, mimeType, bytes, mutationId, durationSeconds)
  fun writeProductMedia(origin: String, path: String, method: String, bearer: String,
    contentType: String, parts: List<ByteArray>, headers: Map<String, String>): String =
    throw UnsupportedOperationException("PRODUCT_MEDIA_UNAVAILABLE")
  fun writeProductMediaFile(origin: String, path: String, method: String, bearer: String,
    contentType: String, prefix: ByteArray, file: File, suffix: ByteArray,
    headers: Map<String, String>): String =
    writeProductMedia(origin, path, method, bearer, contentType, listOf(prefix, file.readBytes(), suffix), headers)
  fun transcribeAudio(origin: String, bearer: String, bytes: ByteArray, language: String): String =
    throw UnsupportedOperationException("TRANSCRIPTION_UNAVAILABLE")
  fun transcribeAudioWithHeaders(origin: String, bearer: String, bytes: ByteArray, language: String,
    headers: Map<String, String>): String = transcribeAudio(origin, bearer, bytes, language)
}

/**
 * Shared OkHttp client pool for Gateway + Cloud HTTP traffic.
 * Multiplexes concurrent Cloud requests over a single HTTP/2 TLS connection and exposes
 * explicit pool eviction on mobile network transitions (Wi-Fi <-> cellular, VPN reconnects).
 */
internal object GatewayHttpClients {
  val baseClient: OkHttpClient = OkHttpClient.Builder()
    .withLoopbackNoProxy()
    .followRedirects(false)
    .followSslRedirects(false)
    .retryOnConnectionFailure(true)
    .connectionPool(ConnectionPool(8, 2, TimeUnit.MINUTES))
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .writeTimeout(30, TimeUnit.SECONDS)
    .build()

  fun withTimeouts(
    connectTimeoutMs: Int,
    readTimeoutMs: Int,
    writeTimeoutMs: Int = readTimeoutMs,
  ): OkHttpClient = baseClient.newBuilder()
    .connectTimeout(connectTimeoutMs.toLong(), TimeUnit.MILLISECONDS)
    .readTimeout(readTimeoutMs.toLong(), TimeUnit.MILLISECONDS)
    .writeTimeout(writeTimeoutMs.toLong(), TimeUnit.MILLISECONDS)
    .build()

  fun evictIdleConnections() {
    runCatching { baseClient.connectionPool.evictAll() }
  }
}

internal fun parseRetryAfterMs(header: String?): Long? {
  val raw = header?.trim()?.takeIf(String::isNotEmpty) ?: return null
  val seconds = raw.toDoubleOrNull() ?: return null
  if (!seconds.isFinite() || seconds < 0.0) return null
  return (seconds * 1_000.0).toLong().coerceIn(0L, 120_000L)
}

/** HTTPS-only transport for Gateway API calls; the caller must verify signed identity proofs. */
class GatewayTransport(
  private val client: OkHttpClient = GatewayHttpClients.baseClient,
) : GatewayHttp {
  override fun transcribeAudio(origin: String, bearer: String, bytes: ByteArray,
    language: String): String =
    transcribeAudioWithHeaders(origin, bearer, bytes, language, emptyMap())

  override fun transcribeAudioWithHeaders(origin: String, bearer: String, bytes: ByteArray,
    language: String, headers: Map<String, String>): String {
    require(bytes.size in 1..(4 * 1024 * 1024) && language in setOf("", "zh", "en")) {
      "INVALID_RECORDING_SIZE"
    }
    val boundary = "xopc-${UUID.randomUUID()}"
    val contentType = "multipart/form-data; boundary=$boundary"
    val prefix = ("--$boundary\r\nContent-Disposition: form-data; name=\"audio\"; " +
      "filename=\"voice.m4a\"\r\nContent-Type: audio/m4a\r\n\r\n").toByteArray(Charsets.UTF_8)
    val suffix = ("\r\n" + (if (language.isNotEmpty())
      "--$boundary\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\n$language\r\n"
      else "") + "--$boundary--\r\n").toByteArray(Charsets.UTF_8)
    val parts = listOf(prefix, bytes, suffix)
    val (url, guard) = resolveGatewayUrl(origin, "/api/voice/transcriptions")
    val builder = Request.Builder().url(url)
    XopcClientMetadata.apply(builder)
    guard?.let { builder.header(XopcLinkLoopback.GUARD_HEADER, it) }
    builder.header("Authorization", "Bearer $bearer")
    headers.forEach { (k, v) -> builder.header(k, v) }
    DeviceRequestProof.apply(builder, url, "POST", bearer, parts) { name ->
      if (name == "Content-Type") contentType else headers[name]
    }
    builder.post(partsRequestBody(contentType.toMediaType(), parts))
    return executeCall(clientWithTimeouts(10_000, 60_000), builder.build()) { res ->
      if (res.code !in 200..299) throw buildHttpException(res)
      res.body.byteStream().use { readBounded(it).toString(Charsets.UTF_8) }
    }
  }

  override fun request(origin: String, path: String, method: String, body: String, bearer: String): String =
    requestWithHeaders(origin, path, method, body, bearer, emptyMap())

  override fun requestWithHeaders(origin: String, path: String, method: String, body: String,
    bearer: String, headers: Map<String, String>): String =
    requestWithTimeouts(origin, path, method, body, bearer, headers, 10_000,
      when (path) {
        "/api/realtime/tickets", "/api/health" -> 12_000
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
    val (url, guard) = resolveGatewayUrl(origin, apiPath(path))
    val builder = Request.Builder().url(url)
    XopcClientMetadata.apply(builder)
    guard?.let { builder.header(XopcLinkLoopback.GUARD_HEADER, it) }
    builder.header("Accept", "application/json")
    if (bearer.isNotEmpty()) builder.header("Authorization", "Bearer $bearer")
    headers.forEach { (name, value) ->
      require(when (name) {
        "X-Xopc-Expected-Session-Key", "Idempotency-Key" ->
          value.matches(Regex("[0-9a-fA-F-]{36}"))
        "x-xopc-client-instance-id" ->
          value.matches(Regex("[A-Za-z0-9._-]{8,128}"))
        "X-Xopc-Extension-Manifest", "X-Xopc-Extension-Grant" ->
          value.matches(Regex("[A-Za-z0-9._:-]{1,128}"))
        else -> XopcClientMetadata.isValidHeader(name, value)
      }) { "INVALID_REQUEST_HEADER" }
      builder.header(name, value)
    }
    val jsonContentType = "application/json; charset=utf-8"
    if (body.isNotEmpty() || method == "POST" || method == "PATCH" || method == "PUT") {
      builder.header("Content-Type", jsonContentType)
      DeviceRequestProof.apply(builder, url, method, bearer, listOf(bodyBytes)) { name ->
        if (name == "Content-Type") jsonContentType else headers[name]
      }
      builder.method(method, bodyBytes.toRequestBody(jsonContentType.toMediaType()))
    } else {
      val effectiveContentType = if (method == "DELETE") {
        builder.header("Content-Type", jsonContentType)
        jsonContentType
      } else null
      DeviceRequestProof.apply(builder, url, method, bearer, emptyList()) { name ->
        if (name == "Content-Type") effectiveContentType else headers[name]
      }
      builder.method(method, null)
    }
    return executeCall(clientWithTimeouts(connectTimeoutMs, readTimeoutMs), builder.build()) { res ->
      if (res.code !in 200..299) throw buildHttpException(res)
      res.body.byteStream().use { readBounded(it).toString(Charsets.UTF_8) }
    }
  }

  override fun requestBytes(origin: String, path: String, bearer: String): ByteArray =
    getMedia(origin, path, bearer, emptyMap(), ::readMediaBounded)

  override fun requestBytesWithHeaders(origin: String, path: String, bearer: String,
    headers: Map<String, String>): ByteArray =
    getMedia(origin, path, bearer, headers, ::readMediaBounded)

  override fun downloadMedia(origin: String, path: String, bearer: String, destination: File) =
    downloadMediaWithHeaders(origin, path, bearer, destination, emptyMap())

  override fun downloadMediaWithHeaders(origin: String, path: String, bearer: String,
    destination: File, headers: Map<String, String>) {
    getMedia(origin, path, bearer, headers) { input ->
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

  private fun <T> getMedia(
    origin: String,
    path: String,
    bearer: String,
    headers: Map<String, String>,
    read: (InputStream) -> T,
  ): T {
    val (url, guard) = resolveGatewayUrl(origin, apiPath(path))
    val builder = Request.Builder().url(url).get()
    XopcClientMetadata.apply(builder)
    guard?.let { builder.header(XopcLinkLoopback.GUARD_HEADER, it) }
    if (bearer.isNotEmpty()) builder.header("Authorization", "Bearer $bearer")
    headers.forEach { (k, v) -> builder.header(k, v) }
    DeviceRequestProof.apply(builder, url, "GET", bearer, emptyList()) { headers[it] }
    return executeCall(clientWithTimeouts(10_000, 120_000), builder.build()) { res ->
      if (res.code !in 200..299) throw buildHttpException(res)
      res.body.byteStream().use(read)
    }
  }

  override fun postBytes(origin: String, path: String, body: String, bearer: String): ByteArray =
    postBytesWithHeaders(origin, path, body, bearer, emptyMap())

  override fun postBytesWithHeaders(origin: String, path: String, body: String, bearer: String,
    headers: Map<String, String>): ByteArray {
    val bodyBytes = body.toByteArray(Charsets.UTF_8)
    require(bodyBytes.size <= MAX_BYTES) { "REQUEST_TOO_LARGE" }
    val (url, guard) = resolveGatewayUrl(origin, apiPath(path))
    val jsonContentType = "application/json; charset=utf-8"
    val builder = Request.Builder().url(url)
    XopcClientMetadata.apply(builder)
    guard?.let { builder.header(XopcLinkLoopback.GUARD_HEADER, it) }
    builder.header("Accept", "audio/*")
    builder.header("Content-Type", jsonContentType)
    builder.header("Authorization", "Bearer $bearer")
    headers.forEach { (k, v) -> builder.header(k, v) }
    DeviceRequestProof.apply(builder, url, "POST", bearer, listOf(bodyBytes)) { name ->
      if (name == "Content-Type") jsonContentType else headers[name]
    }
    builder.post(bodyBytes.toRequestBody(jsonContentType.toMediaType()))
    return executeCall(clientWithTimeouts(10_000, 60_000), builder.build()) { res ->
      if (res.code !in 200..299) throw buildHttpException(res)
      res.body.byteStream().use(::readMediaBounded)
    }
  }

  override fun writeProductMedia(origin: String, path: String, method: String, bearer: String,
    contentType: String, parts: List<ByteArray>, headers: Map<String, String>): String {
    val (url, guard) = resolveGatewayUrl(origin, apiPath(path))
    val builder = Request.Builder().url(url)
    XopcClientMetadata.apply(builder)
    guard?.let { builder.header(XopcLinkLoopback.GUARD_HEADER, it) }
    builder.header("Content-Type", contentType)
    builder.header("Authorization", "Bearer $bearer")
    headers.forEach { (k, v) -> builder.header(k, v) }
    DeviceRequestProof.apply(builder, url, method, bearer, parts) { name ->
      if (name == "Content-Type") contentType else headers[name]
    }
    builder.method(method, partsRequestBody(contentType.toMediaType(), parts))
    return executeCall(clientWithTimeouts(10_000, 120_000), builder.build()) { res ->
      if (res.code !in 200..299) throw buildHttpException(res)
      res.body.byteStream().use { readBounded(it).toString(Charsets.UTF_8) }
    }
  }

  override fun writeProductMediaFile(origin: String, path: String, method: String, bearer: String,
    contentType: String, prefix: ByteArray, file: File, suffix: ByteArray,
    headers: Map<String, String>): String {
    val (url, guard) = resolveGatewayUrl(origin, apiPath(path))
    val builder = Request.Builder().url(url)
    XopcClientMetadata.apply(builder)
    guard?.let { builder.header(XopcLinkLoopback.GUARD_HEADER, it) }
    builder.header("Content-Type", contentType)
    builder.header("Authorization", "Bearer $bearer")
    headers.forEach { (k, v) -> builder.header(k, v) }
    DeviceRequestProof.applyMultipartFile(builder, url, method, bearer, prefix, file, suffix) { name ->
      if (name == "Content-Type") contentType else headers[name]
    }
    builder.method(method, streamingMultipartRequestBody(contentType.toMediaType(), prefix, file, suffix))
    return executeCall(clientWithTimeouts(15_000, 300_000), builder.build()) { res ->
      if (res.code !in 200..299) throw buildHttpException(res)
      res.body.byteStream().use { readBounded(it).toString(Charsets.UTF_8) }
    }
  }

  override fun uploadMultipart(origin: String, path: String, bearer: String, name: String,
    mimeType: String, bytes: ByteArray, mutationId: String, durationSeconds: Int?): String =
    uploadMultipartWithHeaders(origin, path, bearer, name, mimeType, bytes, mutationId, durationSeconds, emptyMap())

  override fun uploadMultipartWithHeaders(origin: String, path: String, bearer: String, name: String,
    mimeType: String, bytes: ByteArray, mutationId: String, durationSeconds: Int?,
    headers: Map<String, String>): String {
    require(bytes.size in 1..(8 * 1024 * 1024) && name.length in 1..255 &&
      name.none { it.code < 32 || it == '"' || it == '\\' } &&
      mimeType.matches(Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+")) &&
      mutationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_MEDIA_UPLOAD" }
    val boundary = "xopc-${UUID.randomUUID()}"
    val contentType = "multipart/form-data; boundary=$boundary"
    val prefix = ("--$boundary\r\nContent-Disposition: form-data; name=\"file\"; " +
      "filename=\"$name\"\r\nContent-Type: $mimeType\r\n\r\n").toByteArray(Charsets.UTF_8)
    val suffix = ("\r\n" + (durationSeconds?.let {
      require(it in 1..600) { "INVALID_MEDIA_DURATION" }
      "--$boundary\r\nContent-Disposition: form-data; name=\"duration\"\r\n\r\n$it\r\n"
    } ?: "") + "--$boundary--\r\n").toByteArray(Charsets.UTF_8)
    val parts = listOf(prefix, bytes, suffix)
    val (url, guard) = resolveGatewayUrl(origin, apiPath(path))
    val builder = Request.Builder().url(url)
    XopcClientMetadata.apply(builder)
    guard?.let { builder.header(XopcLinkLoopback.GUARD_HEADER, it) }
    builder.header("Content-Type", contentType)
    builder.header("Authorization", "Bearer $bearer")
    builder.header("Idempotency-Key", mutationId)
    headers.forEach { (k, v) -> builder.header(k, v) }
    DeviceRequestProof.apply(builder, url, "POST", bearer, parts) { headerName ->
      when (headerName) {
        "Content-Type" -> contentType
        "Idempotency-Key" -> mutationId
        else -> headers[headerName]
      }
    }
    builder.post(partsRequestBody(contentType.toMediaType(), parts))
    return executeCall(clientWithTimeouts(10_000, 60_000), builder.build()) { res ->
      if (res.code != 201) throw buildHttpException(res)
      res.body.byteStream().use { readBounded(it).toString(Charsets.UTF_8) }
    }
  }

  private fun clientWithTimeouts(connectTimeoutMs: Int, readTimeoutMs: Int): OkHttpClient =
    client.newBuilder()
      .connectTimeout(connectTimeoutMs.toLong(), TimeUnit.MILLISECONDS)
      .readTimeout(readTimeoutMs.toLong(), TimeUnit.MILLISECONDS)
      .writeTimeout(readTimeoutMs.toLong(), TimeUnit.MILLISECONDS)
      .build()

  private inline fun <T> executeCall(http: OkHttpClient, request: Request, handle: (Response) -> T): T {
    if (Thread.currentThread().isInterrupted) throw InterruptedIOException("CANCELLED")
    val call = http.newCall(request)
    try {
      return call.execute().use(handle)
    } finally {
      if (Thread.currentThread().isInterrupted) call.cancel()
    }
  }

  private fun buildHttpException(res: Response): GatewayHttpException {
    val rawBody = res.body.byteStream().use { input ->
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
    val retryAfterMs = parseRetryAfterMs(res.header("Retry-After"))
    return GatewayHttpException(res.code, code, detail, rawBody, retryAfterMs)
  }

  private fun partsRequestBody(mediaType: MediaType, parts: List<ByteArray>): RequestBody =
    object : RequestBody() {
      override fun contentType(): MediaType = mediaType
      override fun contentLength(): Long = parts.sumOf { it.size.toLong() }
      override fun writeTo(sink: BufferedSink) {
        parts.forEach { sink.write(it) }
      }
    }

  private fun streamingMultipartRequestBody(
    mediaType: MediaType,
    prefix: ByteArray,
    file: File,
    suffix: ByteArray,
  ): RequestBody =
    object : RequestBody() {
      override fun contentType(): MediaType = mediaType
      override fun contentLength(): Long = prefix.size.toLong() + file.length() + suffix.size.toLong()
      override fun writeTo(sink: BufferedSink) {
        sink.write(prefix)
        val buffer = ByteArray(64 * 1024)
        file.inputStream().use { input ->
          while (true) {
            val read = input.read(buffer)
            if (read <= 0) break
            sink.write(buffer, 0, read)
          }
        }
        sink.write(suffix)
      }
    }

  private fun resolveGatewayUrl(origin: String, path: String): Pair<String, String?> {
    val normalized = origin.trimEnd('/')
    val guard = XopcLinkLoopback.guard(normalized)
    return if (guard == null) {
      PairingProtocol.secureOrigin(origin) + path to null
    } else {
      normalized + path to guard
    }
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
