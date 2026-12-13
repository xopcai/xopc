package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ChatA2uiSurface
import ai.xopc.mobile.theme.GeneratedDesignTokens
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.themedCorners
import androidx.a2ui.compose.runtime.A2uiMessageParser
import androidx.a2ui.compose.ui.A2uiMessageProcessor
import androidx.a2ui.compose.ui.catalog.A2uiBasicCatalogV1
import androidx.a2ui.model.catalog.functions.A2uiLocaleProvider
import androidx.a2ui.model.processor.processInput
import androidx.a2ui.model.protocol.A2uiClientErrorMessage
import androidx.a2ui.model.protocol.A2uiClientEventMessage
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.a2ui.A2uiSurface
import androidx.compose.material3.a2ui.catalog.MaterialA2uiBasicCatalogV1Defaults
import androidx.compose.material3.a2ui.catalog.materialA2uiBasicCatalogV1
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONObject

internal val LocalChatA2uiRequest = staticCompositionLocalOf<suspend (String, String, String) -> String> {
  { _, _, _ -> error("UNAVAILABLE") }
}

@Composable
internal fun ChatA2uiCard(tag: String, content: @Composable () -> Unit) {
  val chat = LocalChatColors.current
  val colors = MaterialTheme.colorScheme
  Surface(
    modifier = Modifier.fillMaxWidth().testTag(tag),
    shape = themedCorners(GeneratedDesignTokens.RadiusLg),
    color = chat.card,
    contentColor = colors.onSurface,
  ) {
    MaterialTheme(colorScheme = colors.copy(primary = chat.action, onPrimary = chat.onAction)) {
      Column(Modifier.padding(14.dp), content = { content() })
    }
  }
}

@Composable
internal fun ChatA2uiPanel(surface: ChatA2uiSurface) {
  val request by rememberUpdatedState(LocalChatA2uiRequest.current)
  val path = "/api/ui-surfaces/${surface.id}"
  var snapshot by remember(surface.id) { mutableStateOf<ChatA2uiSurface?>(null) }
  var actionRevision by remember(surface.id) { mutableStateOf(0) }
  var actionFailed by remember(surface.id) { mutableStateOf(false) }
  LaunchedEffect(path, surface.revision, actionRevision) {
    try {
      val saved = JSONObject(request("$path?version=v0.9", "GET", "")).getJSONObject("surface")
      check(saved.getString("surfaceId") == surface.id && saved.has("messagesV09"))
      val revision = saved.getInt("revision")
      if (revision >= maxOf(surface.revision, actionRevision)) {
        snapshot = ChatA2uiSurface(surface.id, messages = ChatA2uiSurface.packets(saved.optJSONArray("messagesV09")),
          revision = revision, status = saved.getString("status"))
      }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      // The inline delivery is also usable when the snapshot request fails.
    }
  }
  val status = snapshot?.takeIf { it.revision >= surface.revision }?.status ?: surface.status
  val packets = snapshot?.messages?.takeIf { it.isNotEmpty() } ?: surface.messages
  val context = LocalContext.current.applicationContext
  val processor = remember(surface.id, packets, context) {
    A2uiMessageProcessor(catalogs = listOf(materialA2uiBasicCatalogV1(
      image = MaterialA2uiBasicCatalogV1Defaults.image { _, _, _, _, _ -> },
      video = MaterialA2uiBasicCatalogV1Defaults.video { _, _, _ -> },
      audioPlayer = MaterialA2uiBasicCatalogV1Defaults.audioPlayer { _, _, _, _ -> },
      functions = A2uiBasicCatalogV1.Functions(context, A2uiLocaleProvider.Default),
    )))
  }
  var renderFailed by remember(processor) { mutableStateOf(false) }
  val active by rememberUpdatedState(status == null || status == "active")
  val rendered by processor.activeSurfaces.collectAsState()
  LaunchedEffect(processor) {
    val parser = A2uiMessageParser()
    launch(Dispatchers.Default) {
      try {
        processor.collectMessages()
      } catch (error: CancellationException) {
        throw error
      } catch (_: Throwable) {
        renderFailed = true
      }
    }
    launch(start = CoroutineStart.UNDISPATCHED) {
      processor.outboundEvents.collect { event ->
        when (event) {
          is A2uiClientErrorMessage -> renderFailed = true
          is A2uiClientEventMessage -> {
            if (!active || event.surfaceId != surface.id) return@collect
            actionFailed = false
            try {
              val body = JSONObject().put("version", "v0.9").put("action",
                JSONObject().put("name", event.type).put("surfaceId", event.surfaceId)
                  .put("sourceComponentId", event.componentId).put("timestamp", Instant.now().toString())
                  .put("context", JSONObject(event.context)))
              val response = JSONObject(request("$path/actions", "POST", body.toString()))
              check(response.getString("surfaceId") == surface.id)
              actionRevision = response.getInt("revision")
            } catch (error: CancellationException) {
              throw error
            } catch (_: Exception) {
              actionFailed = true
            }
          }
        }
      }
    }
    try {
      packets.forEach { processor.processInput(parser, it) }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Throwable) {
      renderFailed = true
    }
  }
  val model = rendered.firstOrNull { it.id == surface.id }?.takeIf { status != "closed" && !renderFailed }
  if (model == null && surface.fallback.isBlank() && !actionFailed) return
  ChatA2uiCard("chat-a2ui-${surface.id}") {
    if (model != null) A2uiSurface(surfaceModel = model)
    else if (surface.fallback.isNotBlank()) MarkdownContent(surface.fallback, selectable = false)
    if (actionFailed) Text(stringResource(R.string.chat_a2ui_action_failed), color = MaterialTheme.colorScheme.error)
  }
}
