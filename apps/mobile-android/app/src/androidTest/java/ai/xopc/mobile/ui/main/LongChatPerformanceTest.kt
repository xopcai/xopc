package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ConversationMessage
import android.os.Debug
import android.util.Log
import android.view.Choreographer
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class LongChatPerformanceTest {
  @get:Rule val compose = createComposeRule()

  private suspend fun nextFrame(): Long = suspendCoroutine { continuation ->
    Choreographer.getInstance().postFrameCallback { continuation.resume(it) }
  }

  @Test fun streamWhileNavigatingLargeHistory() {
    val done = AtomicBoolean()
    val intervals = mutableListOf<Long>()
    val projections = mutableListOf<Long>()
    val initialPss = Debug.getPss()
    val history = ChatPresentationHistory(List(10_000) { ConversationMessage("m$it", "user", "**Row $it** " + "消息".repeat(64)) })
    var finalText = ""
    compose.setContent {
      MaterialTheme {
        val state = rememberLazyListState(10_000)
        var rows by remember { mutableStateOf(history.withLive(listOf(ConversationMessage("live", "assistant", "start")))) }
        LazyColumn(state = state) {
          items(rows, key = { it.renderId }) { MarkdownContent(it.text, streaming = it.id == "live") }
        }
        LaunchedEffect(Unit) {
          var last = nextFrame()
          repeat(180) { index ->
            val frame = nextFrame()
            if (index >= 10) intervals.add(frame - last)
            last = frame
            if (index in 60..119) state.scrollToItem((index * 977) % 10_000)
            if (index == 120) state.scrollToItem(10_000)
            finalText += "消息 "
            val live = ConversationMessage("live", "assistant", finalText)
            val start = System.nanoTime()
            rows = history.withLive(listOf(live))
            projections.add(System.nanoTime() - start)
          }
          assertEquals(finalText, rows.last().text)
          assertEquals(10_001, rows.size)
          done.set(true)
        }
      }
    }
    compose.waitUntil(60_000) { done.get() }
    compose.waitForIdle()
    fun p95(values: List<Long>) = values.sorted()[values.size * 95 / 100] / 1e6
    Log.i("LongChatBench", "projectionMsP95=${p95(projections)} frameIntervalMsP95=${p95(intervals)} " +
      "over33ms=${intervals.count { it > 33_333_334 }} of ${intervals.size} pssKiB=$initialPss->${Debug.getPss()}")
  }
}
