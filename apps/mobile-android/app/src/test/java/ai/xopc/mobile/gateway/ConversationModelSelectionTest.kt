package ai.xopc.mobile.gateway

import org.junit.Assert.assertEquals
import org.junit.Test

class ConversationModelSelectionTest {
  @Test fun applyAgentConfigFallsBackToCatalogModelWhenSessionModelIsBlank() {
    val catalog = ConversationRepository.parseModels(
      """{"ok":true,"payload":{"defaultId":"anthropic/claude-sonnet-4-6","models":[
        {"id":"anthropic/claude-sonnet-4-6","name":"Claude Sonnet 4.6"}
      ]}}""",
    )
    val resolved = ConversationRepository.applyAgentConfig(
      catalog,
      """{"ok":true,"payload":{"model":"   ","configVersion":3,"thinkingLevel":"high","serviceTier":"priority"}}""",
    )
    assertEquals("anthropic/claude-sonnet-4-6", resolved.selectedId)
    assertEquals(3L, resolved.configVersion)
    assertEquals("high", resolved.thinkingLevel)
    assertEquals("priority", resolved.serviceTier)
  }

  @Test fun applyAgentConfigUsesSessionModelWhenPresent() {
    val catalog = ConversationRepository.parseModels(
      """{"ok":true,"payload":{"defaultId":"openai/gpt-5","models":[
        {"id":"openai/gpt-5","name":"GPT-5"},
        {"id":"anthropic/claude-sonnet-4-6","name":"Claude Sonnet 4.6"}
      ]}}""",
    )
    val resolved = ConversationRepository.applyAgentConfig(
      catalog,
      """{"ok":true,"payload":{"model":"anthropic/claude-sonnet-4-6","configVersion":5,"thinkingLevel":"medium"}}""",
    )
    assertEquals("anthropic/claude-sonnet-4-6", resolved.selectedId)
    assertEquals(5L, resolved.configVersion)
    assertEquals("medium", resolved.thinkingLevel)
    assertEquals("default", resolved.serviceTier)
  }

  @Test fun modelSelectionCacheRestoresConversationAndAgentDefaultAcrossRestarts() {
    val store = HashMap<String, String>()
    val first = ChatModelSelectionCache(
      readRaw = { key -> store[key] },
      writeRaw = { key, value -> store[key] = value },
      removeRaw = { key -> store.remove(key) },
    )
    val catalog = ConversationRepository.parseModels(
      """{"ok":true,"payload":{"defaultId":"openai/gpt-5","models":[
        {"id":"openai/gpt-5","name":"GPT-5"},
        {"id":"anthropic/claude-sonnet-4-6","name":"Claude Sonnet 4.6"}
      ]}}""",
    )
    first.saveCatalog("gw-1", "main", catalog)
    first.saveConversation("gw-1", "conv-a", "anthropic/claude-sonnet-4-6", "high", "priority")

    // Fresh cache instance simulates cold start loading from disk.
    val restarted = ChatModelSelectionCache(
      readRaw = { key -> store[key] },
      writeRaw = { key, value -> store[key] = value },
      removeRaw = { key -> store.remove(key) },
    )
    val hitA = restarted.peek("gw-1", "conv-a", "main")!!
    assertEquals("anthropic/claude-sonnet-4-6", hitA.selectedId)
    assertEquals("high", hitA.thinkingLevel)
    assertEquals("priority", hitA.serviceTier)
    assertEquals(2, hitA.models.size)

    // Unseen conversation on the same agent falls back immediately to the agent default.
    val hitB = restarted.peek("gw-1", "conv-b", "main")!!
    assertEquals("openai/gpt-5", hitB.selectedId)

    // Different gateway stays isolated.
    assertEquals(null, restarted.peek("gw-2", "conv-a", "main"))
  }
}
