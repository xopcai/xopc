package ai.xopc.mobile.ui.main

import org.junit.Assert.assertEquals
import org.junit.Test

class AssistantAvatarTest {
  @Test
  fun showsCustomImageWhenBitmapIsAvailable() {
    assertEquals(
      AssistantAvatarVisualState.CustomImage,
      resolveAssistantAvatarVisualState(hasAvatar = true, appearance = "custom", loading = false),
    )
    assertEquals(
      AssistantAvatarVisualState.CustomImage,
      resolveAssistantAvatarVisualState(hasAvatar = true, appearance = "custom", loading = true),
    )
  }

  @Test
  fun showsNeutralPlaceholderInsteadOfLoopiWhileCustomAvatarIsLoading() {
    assertEquals(
      AssistantAvatarVisualState.LoadingPlaceholder,
      resolveAssistantAvatarVisualState(hasAvatar = false, appearance = "custom", loading = true),
    )
  }

  @Test
  fun fallsBackToBuiltInLoopiWhenCustomLoadFinishedWithoutImageOrForLoopiPresets() {
    assertEquals(
      AssistantAvatarVisualState.BuiltInLoopi,
      resolveAssistantAvatarVisualState(hasAvatar = false, appearance = "custom", loading = false),
    )
    assertEquals(
      AssistantAvatarVisualState.BuiltInLoopi,
      resolveAssistantAvatarVisualState(hasAvatar = true, appearance = "loopi", loading = false),
    )
    assertEquals(
      AssistantAvatarVisualState.BuiltInLoopi,
      resolveAssistantAvatarVisualState(hasAvatar = false, appearance = "loopi-care", loading = true),
    )
  }
}
