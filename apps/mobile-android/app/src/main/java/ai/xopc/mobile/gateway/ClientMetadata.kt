package ai.xopc.mobile.gateway

import ai.xopc.mobile.BuildConfig
import android.os.Build
import okhttp3.Request

object XopcClientMetadata {
  const val KIND_HEADER = "X-Xopc-Client-Kind"
  const val VERSION_HEADER = "X-Xopc-Client-Version"
  const val BUILD_HEADER = "X-Xopc-Client-Build"
  const val PLATFORM_HEADER = "X-Xopc-Client-Platform"

  const val KIND = "android"
  const val PLATFORM = "android"

  private val SEMVER_REGEX = Regex(
    "^(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$",
  )
  private val BUILD_REGEX = Regex("^[0-9A-Za-z._-]{1,32}$")

  val version: String by lazy {
    val raw = BuildConfig.VERSION_NAME.trim()
    if (raw.length in 5..64 && SEMVER_REGEX.matches(raw)) raw else "0.0.0"
  }

  val build: String? by lazy {
    val raw = BuildConfig.VERSION_CODE.toString()
    raw.takeIf { BUILD_REGEX.matches(it) }
  }

  val userAgent: String by lazy {
    val osVersion = runCatching { Build.VERSION.RELEASE }.getOrNull()
      ?.trim()
      ?.replace(Regex("[()\\\\\\r\\n;]+"), " ")
      ?.takeIf(String::isNotEmpty)
    val parts = buildList {
      add(PLATFORM)
      if (osVersion != null) add(osVersion)
      build?.let { add("build/$it") }
    }
    "xopc-$KIND/$version (${parts.joinToString("; ")})"
  }

  private val cachedHeaders: Map<String, String> by lazy {
    buildMap {
      put(KIND_HEADER, KIND)
      put(VERSION_HEADER, version)
      build?.let { put(BUILD_HEADER, it) }
      put(PLATFORM_HEADER, PLATFORM)
      put("User-Agent", userAgent)
    }
  }

  fun headers(): Map<String, String> = cachedHeaders

  fun apply(builder: Request.Builder): Request.Builder {
    builder.header(KIND_HEADER, KIND)
    builder.header(VERSION_HEADER, version)
    build?.let { builder.header(BUILD_HEADER, it) }
    builder.header(PLATFORM_HEADER, PLATFORM)
    builder.header("User-Agent", userAgent)
    return builder
  }

  fun isValidHeader(name: String, value: String): Boolean = when (name) {
    KIND_HEADER -> value == KIND
    VERSION_HEADER -> value.length in 5..64 && SEMVER_REGEX.matches(value)
    BUILD_HEADER -> BUILD_REGEX.matches(value)
    PLATFORM_HEADER -> value == PLATFORM
    "User-Agent" -> value.isNotBlank() && value.length <= 256 && value.none { it == '\r' || it == '\n' }
    else -> false
  }
}
