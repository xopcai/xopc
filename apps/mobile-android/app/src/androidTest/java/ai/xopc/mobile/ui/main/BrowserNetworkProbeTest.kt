package ai.xopc.mobile.ui.main

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

/** Dedicated debug WebView for scripts/browser-benchmark/live-takeover.mts. */
class BrowserNetworkProbeTest {
  @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

  @Test fun receiveDesktopStream() {
    assumeTrue(InstrumentationRegistry.getArguments().getString("xopcRtcProbe") == "1")
    val origin = "https://appassets.androidplatform.net/assets/managed-browser-rtc"
    val activity = compose.activity
    lateinit var player: WebView
    compose.runOnUiThread {
      val assets = WebViewAssetLoader.Builder()
        .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(activity)).build()
      player = WebView(activity).apply {
        settings.javaScriptEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        webViewClient = object : WebViewClient() {
          override fun onPageFinished(view: WebView, url: String) {
            if (url == "$origin.html") view.evaluateJavascript("window.xopcNetworkProbe = true", null)
          }
          override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
          override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            if (request.url.toString() in setOf("$origin.html", "$origin.js")) assets.shouldInterceptRequest(request.url)
            else WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(byteArrayOf()))
        }
        loadUrl("$origin.html")
      }
      activity.setContentView(player)
    }
    try {
      compose.waitUntil(60_000) { compose.runOnUiThread { player.title?.startsWith("xopc-probe-") == true } }
      assertEquals("xopc-probe-complete", compose.runOnUiThread { player.title })
    } finally {
      compose.runOnUiThread {
        (player.parent as? android.view.ViewGroup)?.removeView(player)
        player.destroy()
      }
    }
  }
}
