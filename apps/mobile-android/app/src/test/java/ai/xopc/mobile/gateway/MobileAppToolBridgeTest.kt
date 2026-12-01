package ai.xopc.mobile.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MobileAppToolBridgeTest {
  @Test
  fun catalogExposesAllFirstBatchMobileAppTools() {
    val expected = listOf(
      "provider_mobile_app.check_interactive",
      "provider_mobile_app.get_ui_state",
      "provider_mobile_app.open_ui",
      "provider_mobile_app.set_appearance",
      "provider_mobile_app.clipboard_write",
      "provider_mobile_app.share_content",
      "provider_mobile_app.schedule_reminder",
      "provider_mobile_app.scan_document",
    )
    for (name in expected) {
      assertNotNull("Missing revision for $name", DeviceToolCatalog.appToolRevisions[name])
      assertTrue(DeviceToolCatalog.appProviderJson.contains(name.removePrefix("provider_mobile_app.")))
    }
    assertEquals(expected.size, DeviceToolCatalog.appToolRevisions.size)
  }
}
