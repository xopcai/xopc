package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ComputerTakeoverTransport
import android.net.Uri
import android.os.SystemClock
import android.view.ViewGroup.LayoutParams
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.util.UUID
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject

private enum class TakeoverPhase { Hidden, Requesting, Connecting, Active, Returning, Error }

private class ComputerTakeoverState(
  private val realtime: ComputerTakeoverTransport,
  val conversationId: String,
) {
  var available by mutableStateOf(false)
    private set
  var phase by mutableStateOf(TakeoverPhase.Hidden)
    private set
  var reason by mutableStateOf("")
    private set
  var clickRefused by mutableStateOf(false)
    private set
  private var inspectId = ""
  private var requestId = ""
  private var deadline = 0L
  private var healthAt = 0L
  private var firstFrame = false
  private var channelOpen = false
  private var readySent = false
  private val queue = ArrayDeque<JSONObject>()
  private var port: WebMessagePort? = null

  fun inspect() {
    if (!realtime.isComputerTakeoverSupported()) {
      available = false
      return
    }
    inspectId = UUID.randomUUID().toString()
    if (!realtime.sendComputerTakeover(frame("inspect", inspectId).put("conversationId", conversationId))) available = false
  }

  fun open() {
    if (!available || phase != TakeoverPhase.Hidden || !realtime.isComputerTakeoverSupported()) return
    requestId = UUID.randomUUID().toString()
    phase = TakeoverPhase.Requesting
    deadline = SystemClock.elapsedRealtime() + 65_000
    if (!send("request", JSONObject().put("conversationId", conversationId))) fail("unavailable")
  }

  fun returnToAgent() {
    if (phase != TakeoverPhase.Active) return
    phase = TakeoverPhase.Returning
    deadline = SystemClock.elapsedRealtime() + 12_000
    dispatch(JSONObject().put("type", "disable_input"))
    if (!send("return")) fail("unavailable")
  }

  fun sendText(text: String) {
    if (phase != TakeoverPhase.Active || text.isEmpty()) return
    dispatch(
      JSONObject()
        .put("type", "takeover_input")
        .put("input", JSONObject().put("type", "type").put("text", text.take(512))),
    )
  }

  fun sendKey(key: String) {
    if (phase != TakeoverPhase.Active || key.isEmpty()) return
    dispatch(
      JSONObject()
        .put("type", "takeover_input")
        .put("input", JSONObject().put("type", "key").put("key", key)),
    )
  }

  fun receive(payload: JSONObject) {
    if (payload.optString("type") == "availability") {
      if (payload.optString("requestId") == inspectId && payload.optString("conversationId") == conversationId) {
        available = payload.optBoolean("available")
      }
      return
    }
    if (requestId.isEmpty() || payload.optString("requestId") != requestId) return
    when (payload.optString("type")) {
      "accepted" -> if (phase == TakeoverPhase.Requesting) {
        val ice = payload.optJSONObject("ice") ?: return fail("unavailable")
        phase = TakeoverPhase.Connecting
        deadline = SystemClock.elapsedRealtime() + 45_000
        dispatch(payload.put("ice", ice).put("dataChannel", true).put("takeoverId", requestId))
      }
      "signal" -> if (phase == TakeoverPhase.Connecting || phase == TakeoverPhase.Active) dispatch(payload)
      "closed" -> fail(payload.optString("reason"), notify = false)
      "resumed" -> if (phase == TakeoverPhase.Returning) reset(TakeoverPhase.Hidden)
    }
  }

  fun receivePlayer(source: WebMessagePort, payload: JSONObject) {
    if (port !== source || (phase != TakeoverPhase.Connecting && phase != TakeoverPhase.Active)) return
    when (payload.optString("type")) {
      "signal" -> payload.optJSONObject("signal")?.let {
        if (!send("signal", JSONObject().put("signal", it))) fail("ended")
      }
      "presented" -> firstFrame = true
      "dc_open" -> channelOpen = true
      "health" -> healthAt = SystemClock.elapsedRealtime()
      "dc_close", "failed" -> return fail("ended")
      "dc_message" -> {
        val control = payload.optJSONObject("payload") ?: return
        when (control.optString("type")) {
          "active" -> if (readySent && control.optString("requestId") == requestId) {
            phase = TakeoverPhase.Active
            healthAt = SystemClock.elapsedRealtime()
          }
          "ack" -> if (phase == TakeoverPhase.Active) clickRefused = !control.optBoolean("ok")
        }
      }
    }
    if (!readySent && firstFrame && channelOpen) {
      readySent = send("ready")
      if (!readySent) fail("ended")
    }
  }

  fun tick() {
    if (requestId.isEmpty()) return
    val now = SystemClock.elapsedRealtime()
    if (!realtime.isComputerTakeoverSupported()) fail("ended")
    else if (phase == TakeoverPhase.Active) {
      if (now - healthAt > 5_000 || !send("renew")) fail("ended")
    } else if (now >= deadline) fail("expired")
  }

  fun attachPort(port: WebMessagePort) {
    if (phase != TakeoverPhase.Connecting && phase != TakeoverPhase.Active) {
      port.close()
      return
    }
    this.port = port
    while (queue.isNotEmpty() && this.port === port) dispatch(queue.removeFirst())
  }

  fun releasePlayer() {
    if (phase == TakeoverPhase.Connecting || phase == TakeoverPhase.Active) fail("ended")
    closePort()
  }

  fun onDisconnected() {
    available = false
    if (phase != TakeoverPhase.Hidden && phase != TakeoverPhase.Error) {
      fail("ended", notify = false)
    }
  }

  fun dismiss() {
    send("close")
    reset(TakeoverPhase.Hidden)
  }

  private fun fail(reason: String, notify: Boolean = true) {
    if (notify) send("close")
    reset(TakeoverPhase.Error)
    this.reason = reason
  }

  private fun reset(next: TakeoverPhase) {
    requestId = ""
    phase = next
    firstFrame = false
    channelOpen = false
    readySent = false
    clickRefused = false
    reason = ""
    port?.let { runCatching { it.postMessage(WebMessage("{\"type\":\"stop\"}")) } }
    closePort()
  }

  private fun closePort() {
    port?.let { runCatching { it.close() } }
    port = null
    queue.clear()
  }

  private fun dispatch(payload: JSONObject) {
    val connection = port
    if (connection == null) {
      if (queue.size < 64) queue.addLast(payload) else fail("ended")
    } else if (runCatching { connection.postMessage(WebMessage(payload.toString())) }.isFailure) {
      fail("ended")
    }
  }

  private fun send(type: String, payload: JSONObject = JSONObject()): Boolean =
    requestId.isNotEmpty() && realtime.sendComputerTakeover(payload.put("type", type).put("requestId", requestId))

  private fun frame(type: String, id: String) = JSONObject().put("type", type).put("requestId", id)
}

private val LocalComputerTakeoverState = compositionLocalOf<ComputerTakeoverState?> { null }

@Composable
internal fun ComputerTakeoverHost(
  realtime: ComputerTakeoverTransport?,
  connection: ConnectionUiState,
  content: @Composable () -> Unit,
) {
  val conversation = connection.selectedConversationId
  val connected = connection.realtimeStatus == "connected"
  val state = remember(realtime, connection.profile?.gatewayId, conversation) {
    if (realtime != null && conversation != null) ComputerTakeoverState(realtime, conversation) else null
  }
  LaunchedEffect(realtime, state, connected) {
    if (state == null || realtime == null) return@LaunchedEffect
    if (!connected) {
      state.onDisconnected()
      return@LaunchedEffect
    }
    launch(start = CoroutineStart.UNDISPATCHED) { realtime.computerTakeoverMessages.collect(state::receive) }
    while (isActive) {
      state.inspect()
      state.tick()
      delay(2_000)
    }
  }
  DisposableEffect(state) { onDispose { state?.dismiss() } }
  LifecycleEventEffect(Lifecycle.Event.ON_STOP) { state?.dismiss() }
  CompositionLocalProvider(LocalComputerTakeoverState provides state, content = content)
  if (state != null && state.phase != TakeoverPhase.Hidden) {
    Dialog(onDismissRequest = state::dismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
      ComputerTakeoverContent(
        state.phase,
        state.reason,
        state.clickRefused,
        state::dismiss,
        state::returnToAgent,
        state::sendText,
        state::sendKey,
      ) {
        ComputerTakeoverPlayer(state, Modifier.fillMaxSize())
      }
    }
  }
}

@Composable
internal fun ComputerTakeoverEntry(conversationId: String?) {
  val state = LocalComputerTakeoverState.current ?: return
  if (state.available && state.conversationId == conversationId) {
    AssistChip(
      onClick = state::open,
      label = { Text(stringResource(R.string.computer_takeover_open)) },
      modifier = Modifier.testTag("chat-computer-takeover"),
    )
  }
}

@Composable
private fun ComputerTakeoverContent(
  phase: TakeoverPhase,
  reason: String,
  clickRefused: Boolean,
  onClose: () -> Unit,
  onReturn: () -> Unit,
  onSendText: (String) -> Unit,
  onSendKey: (String) -> Unit,
  player: @Composable () -> Unit,
) {
  var draftText by remember { mutableStateOf("") }
  val status = when (phase) {
    TakeoverPhase.Requesting -> R.string.computer_takeover_approve
    TakeoverPhase.Connecting -> R.string.computer_takeover_connecting
    TakeoverPhase.Active -> if (clickRefused) R.string.computer_takeover_refused else R.string.computer_takeover_tap
    TakeoverPhase.Returning -> R.string.computer_takeover_returning
    else -> when (reason) {
      "denied" -> R.string.computer_takeover_denied
      "busy" -> R.string.computer_takeover_busy
      "unavailable" -> R.string.computer_takeover_unavailable
      else -> R.string.computer_takeover_ended
    }
  }
  Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surface).safeDrawingPadding()) {
    Row(
      Modifier.fillMaxWidth().padding(horizontal = 12.dp),
      horizontalArrangement = Arrangement.spacedBy(12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      TextButton(onClick = onClose, modifier = Modifier.testTag("computer-takeover-close")) {
        Text(stringResource(R.string.computer_takeover_close))
      }
      Text(stringResource(R.string.computer_takeover_window), Modifier.weight(1f))
      if (phase == TakeoverPhase.Active) {
        Button(onClick = onReturn, modifier = Modifier.testTag("computer-takeover-return")) {
          Text(stringResource(R.string.computer_takeover_return))
        }
      }
    }
    Box(Modifier.weight(1f).fillMaxWidth().background(Color.Black), contentAlignment = Alignment.Center) {
      if (phase == TakeoverPhase.Connecting || phase == TakeoverPhase.Active || phase == TakeoverPhase.Returning) player()
      else Text(stringResource(status), color = Color.White, modifier = Modifier.padding(16.dp))
    }
    if (phase == TakeoverPhase.Active) {
      Column(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Row(
          Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          OutlinedTextField(
            value = draftText,
            onValueChange = { draftText = it },
            singleLine = true,
            placeholder = { Text(stringResource(R.string.computer_takeover_input_placeholder)) },
            modifier = Modifier.weight(1f).testTag("computer-takeover-text-input"),
          )
          Button(
            onClick = {
              if (draftText.isNotEmpty()) {
                onSendText(draftText)
                draftText = ""
              }
            },
            enabled = draftText.isNotEmpty(),
            modifier = Modifier.testTag("computer-takeover-send-text"),
          ) {
            Text(stringResource(R.string.computer_takeover_send))
          }
        }
        Row(
          Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          listOf("Enter" to "Enter", "⌫" to "Backspace", "Tab" to "Tab", "Esc" to "Escape").forEach { (label, key) ->
            OutlinedButton(onClick = { onSendKey(key) }) {
              Text(label)
            }
          }
        }
      }
    }
    if (phase == TakeoverPhase.Connecting || phase == TakeoverPhase.Active || phase == TakeoverPhase.Returning) {
      Text(stringResource(status), modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp))
    }
  }
}

@Composable
private fun ComputerTakeoverPlayer(state: ComputerTakeoverState, modifier: Modifier) {
  val origin = "https://appassets.androidplatform.net"
  val page = "$origin/assets/managed-browser-rtc.html"
  val script = "$origin/assets/managed-browser-rtc.js"
  AndroidView(
    modifier = modifier.testTag("computer-takeover-player"),
    factory = { context ->
      val assets = WebViewAssetLoader.Builder()
        .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context)).build()
      WebView(context).apply {
        // WRAP_CONTENT can give WebView a zero-height CSS viewport inside a Compose dialog.
        layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
        setOnTouchListener { _, _ -> state.phase != TakeoverPhase.Active }
        settings.javaScriptEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.mediaPlaybackRequiresUserGesture = false
        webViewClient = object : WebViewClient() {
          private var attached = false

          override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

          override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            if (request.url.toString() == page || request.url.toString() == script) assets.shouldInterceptRequest(request.url)
            else WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(byteArrayOf()))

          override fun onPageFinished(view: WebView, url: String) {
            if (attached || url != page || state.phase != TakeoverPhase.Connecting) return
            attached = true
            val ports = view.createWebMessageChannel()
            ports[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
              override fun onMessage(port: WebMessagePort, message: WebMessage) {
                if (!view.isAttachedToWindow) {
                  port.close()
                  return
                }
                val raw = message.data?.takeIf { it.length <= 256 * 1024 } ?: return
                val payload = runCatching { JSONObject(raw) }.getOrNull() ?: return
                if (payload.optString("type") == "ready") state.attachPort(port)
                else state.receivePlayer(port, payload)
              }
            })
            view.postWebMessage(WebMessage("xopc-browser-preview", arrayOf(ports[1])), Uri.parse(origin))
          }
        }
        loadUrl(page)
      }
    },
    onRelease = { webView ->
      state.releasePlayer()
      webView.stopLoading()
      webView.destroy()
    },
  )
}
