package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ComputerTakeoverTransport
import ai.xopc.mobile.theme.XopcTheme
import android.os.SystemClock
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.flow.MutableSharedFlow
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test

/** Exercise the production chat entry, WebView player and data channel with an isolated local peer. */
class ComputerTakeoverTest {
  @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

  private val events = CopyOnWriteArrayList<String>()
  private lateinit var sender: WebView
  private var requestId = ""
  private var requestedAt = 0L
  private val transport = object : ComputerTakeoverTransport {
    override val computerTakeoverMessages = MutableSharedFlow<JSONObject>(extraBufferCapacity = 64)
    override fun isComputerTakeoverSupported() = true
    override fun sendComputerTakeover(payload: JSONObject): Boolean {
      val id = payload.getString("requestId")
      val type = payload.getString("type")
      val response = JSONObject().put("requestId", id)
      when (type) {
        "inspect" -> computerTakeoverMessages.tryEmit(response.put("type", "availability")
          .put("available", true).put("conversationId", payload.getString("conversationId")))
        "request" -> {
          requestedAt = SystemClock.elapsedRealtime()
          requestId = id
          computerTakeoverMessages.tryEmit(response.put("type", "accepted").put("ice", JSONObject()))
        }
        "signal" -> sender.evaluateJavascript("signal(" + payload.getJSONObject("signal") + ")", null)
        "ready" -> Log.i("TakeoverTest", "Request to presented + channel: ${SystemClock.elapsedRealtime() - requestedAt} ms")
      }
      events.add(type)
      return true
    }
  }

  private fun has(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()

  @Test fun staticPreviewBeforeControlAndAcknowledgedReturn() = exerciseTakeover(false)

  @Test fun zeroFrameH264CanRecoverBeforeActivation() = exerciseTakeover(true)

  private fun exerciseTakeover(stallH264: Boolean) {
    compose.runOnUiThread {
      sender = WebView(compose.activity).apply {
        settings.javaScriptEnabled = true
        settings.blockNetworkLoads = true
        addJavascriptInterface(object {
          @JavascriptInterface fun post(raw: String) {
            compose.activity.runOnUiThread {
              val event = JSONObject(raw)
              if (event.has("signal")) {
                transport.computerTakeoverMessages.tryEmit(event.put("type", "signal").put("requestId", requestId))
              } else events.add(event.getString("event"))
            }
          }
        }, "fixture")
        loadDataWithBaseURL("https://fixture.invalid/", PEER.replace("STALL_H264", stallH264.toString()), "text/html", "utf-8", null)
      }
    }
    try {
      compose.waitUntil(10000) { "loaded" in events }
      compose.setContent {
        XopcTheme {
          ComputerTakeoverHost(transport, ConnectionUiState(selectedConversationId = "chat", realtimeStatus = "connected")) {
            ComputerTakeoverEntry("chat")
          }
        }
      }
      compose.runOnUiThread { compose.activity.addContentView(sender, android.view.ViewGroup.LayoutParams(2, 2)) }
      compose.waitUntil(5000) { has("chat-computer-takeover") }
      compose.onNodeWithTag("chat-computer-takeover").performClick()
      compose.waitUntil(15000) { "ready" in events || "close" in events }
      assertEquals(events.toString(), 1, events.count { it == "ready" })
      if ("withholding-h264" in events) {
        assertEquals(1, events.count { it == "renegotiated" })
        assertEquals(1, events.count { it == "vp8" })
      }
      assertFalse(has("computer-takeover-return"))
      compose.runOnUiThread { sender.evaluateJavascript("activate(" + JSONObject.quote(requestId) + ")", null) }
      compose.waitUntil(5000) { has("computer-takeover-return") }
      compose.onNodeWithTag("computer-takeover-text-input").performTextInput("test")
      compose.onNodeWithTag("computer-takeover-send-text").performClick()
      compose.waitUntil(5000) { "typed" in events }
      compose.onNodeWithTag("computer-takeover-return").performClick()
      compose.waitUntil(3000) { "return" in events }
      assertFalse(has("computer-takeover-return"))
      compose.onNodeWithTag("computer-takeover-player").assertExists()
      transport.computerTakeoverMessages.tryEmit(JSONObject().put("type", "resumed").put("requestId", requestId))
      compose.waitUntil(3000) { !has("computer-takeover-player") }
      assertEquals(1, events.count { it == "typed" })
      assertEquals(1, events.count { it == "return" })
      assertFalse("close" in events)
    } finally {
      compose.runOnUiThread {
        (sender.parent as? android.view.ViewGroup)?.removeView(sender)
        sender.destroy()
      }
    }
  }

  private companion object {
    const val PEER = """
      <canvas width="640" height="360"></canvas><script>
      const send = msg => fixture.post(JSON.stringify(msg));
      const pc = new RTCPeerConnection();
      const canvas = document.querySelector('canvas'), ctx = canvas.getContext('2d');
      const track = new MediaStreamTrackGenerator({kind:'video'});
      const writer = track.writable.getWriter();
      const stream = new MediaStream([track]);

      let ready = false;
      const paint = () => {
        if (!ready) return;
        ctx.fillStyle = 'green'; ctx.fillRect(0,0,640,360);
        const frame = new VideoFrame(canvas, {timestamp: Math.floor(performance.now() * 1000)});
        writer.write(frame).finally(() => frame.close());
      };
      pc.onconnectionstatechange = () => {
        send({event:pc.connectionState});
        if (pc.connectionState !== 'connected') return;
        paint();
        for (let i = 1; i <= 10; i++) setTimeout(paint, 100 * i);
        setTimeout(async () => {
          const stats = await pc.getStats();
          for (const entry of stats.values()) if (entry.type === 'outbound-rtp')
            send({event:stats.get(entry.codecId)?.mimeType + '-' + entry.framesSent});
        }, 4000);
      };
      let dc, id, queue = Promise.resolve();
      pc.ondatachannel = e => {
        dc = e.channel;
        dc.onopen = () => {send({event:'open'});paint();};
        dc.onmessage = e => {
          const m = JSON.parse(e.data);
          if (m.type === 'type' && m.requestId === id && m.seq === 1 && m.text === 'test') send({event:'typed'});
        };
      };
      function activate(requestId) { id = requestId; dc.send(JSON.stringify({type:'active',requestId})); }
      pc.onicecandidate = e => { if (e.candidate) send({signal:{type:'candidate', ...e.candidate.toJSON()}}); };
      function signal(s) {
        queue = queue.then(async () => {
          if (s.type === 'candidate') return pc.addIceCandidate(s);
          await pc.setRemoteDescription(s);
          const t = pc.getTransceivers().find(t => t.receiver.track.kind === 'video');
          t.direction = 'sendonly';
          if (!STALL_H264) {
            const codecs = RTCRtpSender.getCapabilities('video').codecs;
            t.setCodecPreferences(codecs.filter(c => c.mimeType.toLowerCase() === 'video/vp8'));
          }
          if (!t.sender.track) {
            await t.sender.replaceTrack(track);
            t.sender.setStreams(stream);
          }
          await pc.setLocalDescription(await pc.createAnswer());
          ready = !STALL_H264 || !/H264\//i.test(pc.localDescription.sdp);
          send({event:ready ? 'vp8' : 'withholding-h264'});
          send({signal:pc.localDescription});
          if (pc.connectionState === 'connected') {
            send({event:'renegotiated'});
            for (let i = 1; i <= 10; i++) setTimeout(paint, 100 * i);
          }
        }).catch(() => send({event:'signal-failed'}));
      }
      send({event:'loaded'});
      </script>
    """
  }
}
