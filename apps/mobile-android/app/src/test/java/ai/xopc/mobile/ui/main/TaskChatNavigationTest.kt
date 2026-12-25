package ai.xopc.mobile.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class TaskChatNavigationTest {
  @Test fun chatReadingPositionStoreIsolatesConversationsAndPreservesLruEntries() {
    val store = ChatReadingPositionStore()
    val ada = store.positionFor("ada-session")
    val history = store.positionFor("history-session")
    assertNotSame(ada, history)
    ada.positionedAtLatest.value = true
    ada.followBottom.value = false
    ada.transcriptId.value = "tx-ada"
    assertFalse(history.positionedAtLatest.value)
    assertTrue(history.followBottom.value)
    assertEquals(null, history.transcriptId.value)
    assertSame(ada, store.positionFor("ada-session"))
    assertSame(history, store.positionFor("history-session"))
  }

  @Test fun nestedTasksReturnToTheirOriginConversation() {
    val navigation = TaskChatNavigation()
    val origin = ConnectionUiState(selectedConversationId = "origin")
    val task = origin.copy(selectedConversationId = "task-chat", taskConversationTaskId = "task")
    navigation.open("task", origin) {}
    navigation.settle(task)
    navigation.open("child", task) {}
    navigation.settle(task.copy(selectedConversationId = "child-chat", taskConversationTaskId = "child"))
    val returned = mutableListOf<String>()
    navigation.close(returned::add) {}
    navigation.close(returned::add) {}
    assertEquals(listOf("task-chat", "origin"), returned)
    assertFalse(navigation.canReturn)
  }

  @Test fun returnsToTheSourceTabAndRestoresTheAssistantConversation() {
    for (tab in listOf(HomeTab.Conversations, HomeTab.Tasks)) {
      val navigation = TaskChatNavigation()
      val origin = ConnectionUiState(selectedConversationId = "assistant")
      navigation.open("task", origin, sourceTab = tab) {}
      navigation.settle(origin.copy(selectedConversationId = "task-chat", taskConversationTaskId = "task"))

      val returned = mutableListOf<String>()
      assertTrue(navigation.canReturn)
      navigation.close(returned::add) { returned.add(it.name) }

      assertEquals(listOf("assistant", tab.name), returned)
      assertFalse(navigation.canReturn)
    }
  }

  @Test fun failedTaskOpeningPreservesTheOriginAndRemovesItsPendingReturn() {
    val navigation = TaskChatNavigation()
    val origin = ConnectionUiState(selectedConversationId = "origin")
    navigation.open("task", origin) {}
    assertTrue(navigation.settle(origin.copy(progress = origin.progress.copy(taskChatError = true))))
    assertFalse(navigation.canReturn)
    assertFalse(navigation.settle(origin))
  }
}
