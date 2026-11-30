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
}
