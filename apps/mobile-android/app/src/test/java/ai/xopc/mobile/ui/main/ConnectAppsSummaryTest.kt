package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.CapabilityItem
import ai.xopc.mobile.gateway.ConnectedDevice
import ai.xopc.mobile.gateway.DeviceCapability
import ai.xopc.mobile.gateway.DeviceConnections
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectAppsSummaryTest {
  @Test
  fun storeCategoriesUseStableIdsAndLocalizedLabels() {
    val app = CapabilityItem("one", "One", group = "available", storeCategory = "commerce", storeCategoryLabel = "电商零售")
    val legacy = CapabilityItem("old", "Old", group = "connected")
    val apps = listOf(app, app.copy(id = "two", group = "connected"), legacy, app.copy(storeCategory = "device", storeCategoryLabel = null))
    assertEquals(listOf("store-commerce" to "电商零售", "store-device" to "device"), connectorChips(apps))
    assertTrue(matchesCapabilityQuery(app, "零售"))
  }

  @Test
  fun resolvesSidebarUserDisplayNameAndInitialWithFallbackChain() {
    assertEquals(
      "Alice",
      resolveSidebarUserDisplayName("  Alice  ", "cloud@xopc.ai", "boot@xopc.ai", "Local Mac"),
    )
    assertEquals(
      "cloud@xopc.ai",
      resolveSidebarUserDisplayName("   ", "cloud@xopc.ai", "boot@xopc.ai", "Local Mac"),
    )
    assertEquals(
      "boot@xopc.ai",
      resolveSidebarUserDisplayName(null, "", "boot@xopc.ai", "Local Mac"),
    )
    assertEquals(
      "Local Mac",
      resolveSidebarUserDisplayName(null, null, " ", "Local Mac"),
    )
    assertEquals(
      "XOPC",
      resolveSidebarUserDisplayName(null, null, null, "  "),
    )

    assertEquals("A", resolveSidebarUserInitial("alice"))
    assertEquals("张", resolveSidebarUserInitial("张三"))
    assertEquals("X", resolveSidebarUserInitial("   "))
  }

  @Test
  fun summarizesConnectedCountsAndSidebarPreviewTilesAccurately() {
    val connectors = listOf(
      CapabilityItem("github", "GitHub", "Code repos", "connected", iconUrl = "/connector-icons/github.svg", status = "ready"),
      CapabilityItem("slack", "Slack", "Team chat", "connected", status = "ready"),
      CapabilityItem("gmail", "Gmail", "Mail", "attention", iconUrl = "/connector-icons/gmail.svg", status = "auth_expired"),
      CapabilityItem("notion", "Notion", "Docs", "available", status = "account_missing"),
      CapabilityItem("mcp:setup", "Add MCP", "Custom", "available"),
    )
    val device = ConnectedDevice(
      id = "phone-1",
      name = "Pixel",
      kind = "mobile",
      platform = "android",
      endpointId = "ep-1",
      availability = "online",
      tools = emptySet(),
      folders = emptyList(),
      capabilities = listOf(
        DeviceCapability("mobile.calendar.query_events", "Calendar", "日历", allowed = true),
        DeviceCapability("mobile.contacts.pick", "Contacts", "联系人", allowed = false),
      ),
    )
    val summary = ConnectAppsSummary(
      connectors = connectors,
      connectorsOrigin = "https://gw.example.com",
      devices = DeviceConnections(currentDeviceId = "phone-1", devices = listOf(device)),
      loaded = true,
    )

    // 3 connected/attention connectors + 1 enabled device capability = 4
    assertEquals(4, summary.connectedCount)
    assertTrue(summary.hasAnyEnabledDeviceCapability)
    assertEquals(4, summary.visibleConnectors.size)
    assertEquals(listOf("github", "slack", "gmail"), summary.connectedConnectors.map { it.id })

    // Preview tiles cap at 3: ready connectors -> enabled devices -> attention connectors
    assertEquals(listOf("conn:github", "conn:slack", "device:mobile.calendar.query_events"), summary.previewTiles.map { it.id })
    assertEquals("/connector-icons/github.svg", summary.previewTiles.first().iconUrl)
    assertEquals("https://gw.example.com", summary.previewTiles.first().origin)
  }

  @Test
  fun classifiesDisabledConfiguredAndAttentionConsistentlyAcrossView2AndBadges() {
    val disabledConnector = CapabilityItem("jira", "Jira", "Issues", "disabled", status = "disabled")
    val configuredConnector = CapabilityItem("linear", "Linear", "Tasks", "configured", status = null)
    val attentionConnector = CapabilityItem("gmail", "Gmail", "Mail", "attention", status = "auth_expired")
    val availableConnector = CapabilityItem("slack", "Slack", "Chat", "available", status = "account_missing")

    assertEquals(ConnectAppCapabilityState.Disabled, classifyConnectAppCapability(disabledConnector, CapabilityCategory.Connections))
    assertEquals(ConnectAppCapabilityState.Configured, classifyConnectAppCapability(configuredConnector, CapabilityCategory.Connections))
    assertEquals(ConnectAppCapabilityState.Attention, classifyConnectAppCapability(attentionConnector, CapabilityCategory.Connections))
    assertEquals(ConnectAppCapabilityState.Available, classifyConnectAppCapability(availableConnector, CapabilityCategory.Connections))

    val summary = ConnectAppsSummary(
      connectors = listOf(disabledConnector, configuredConnector, attentionConnector, availableConnector),
      loaded = true,
    )

    // Only Ready and Attention count toward connected totals (matching iOS & Harmony)
    assertEquals(listOf("gmail"), summary.connectedConnectors.map { it.id })
    assertEquals(1, summary.connectedCount)

    // Attention items still appear in preview tiles when no ready items/devices fill all 3 slots
    assertEquals(listOf("conn:gmail"), summary.previewTiles.map { it.id })
  }

  @Test
  fun fillsPreviewTilesWithEnabledDeviceCapabilitiesWhenConnectorsUnderThree() {
    val connector = CapabilityItem("github", "GitHub", "Repos", "connected", status = "ready")
    val device = ConnectedDevice(
      id = "phone-1",
      name = "Pixel",
      kind = "mobile",
      platform = "android",
      endpointId = "ep-1",
      availability = "online",
      tools = emptySet(),
      folders = emptyList(),
      capabilities = listOf(
        DeviceCapability("mobile.calendar.query_events", "Calendar", "日历", allowed = true),
        DeviceCapability("mobile.camera.capture", "Camera", "相机", allowed = true),
        DeviceCapability("mobile.contacts.pick", "Contacts", "联系人", allowed = true),
        DeviceCapability("mobile.location.read", "Location", "定位", allowed = false),
      ),
    )
    val summary = ConnectAppsSummary(
      connectors = listOf(connector),
      devices = DeviceConnections(currentDeviceId = "phone-1", devices = listOf(device)),
      loaded = true,
    )

    val tiles = summary.previewTiles
    assertEquals(listOf("conn:github", "device:mobile.calendar.query_events", "device:mobile.camera.capture"), tiles.map { it.id })
    assertEquals(R.drawable.material_calendar_month, tiles[1].fallbackIcon)
    assertTrue(tiles[1].preferFallbackIcon)
    assertEquals(R.drawable.action_camera, tiles[2].fallbackIcon)
    assertTrue(tiles[2].preferFallbackIcon)
  }

  @Test
  fun tracksPerSourceFailureFlagsAndOptimisticDeviceToggleUpdates() {
    val partialFailure = ConnectAppsSummary(
      loaded = true,
      connectorsFailed = true,
      devicesFailed = false,
    )
    assertTrue(partialFailure.hasAnySourceFailure)
    assertTrue(partialFailure.connectorsFailed)
    assertFalse(partialFailure.devicesFailed)
    assertFalse(ConnectAppsSummary(loaded = true).hasAnySourceFailure)

    val device = ConnectedDevice(
      id = "phone-1",
      name = "Pixel",
      kind = "mobile",
      platform = "android",
      endpointId = "ep-1",
      availability = "online",
      tools = emptySet(),
      folders = emptyList(),
      capabilities = listOf(
        DeviceCapability("mobile.calendar.query_events", "Calendar", "日历", allowed = false),
      ),
    )
    val initial = ConnectAppsSummary(
      devices = DeviceConnections(currentDeviceId = "phone-1", devices = listOf(device)),
      loaded = true,
    )
    assertEquals(0, initial.enabledDeviceCapabilities.size)
    val toggled = initial.withUpdatedDeviceCapability("phone-1", "mobile.calendar.query_events", true)
    assertEquals(1, toggled.enabledDeviceCapabilities.size)
    assertTrue(toggled.hasAnyEnabledDeviceCapability)
  }

  @Test
  fun queryMatchingCoversEnglishChineseIds() {
    val item = CapabilityItem("slack-mcp", "Slack", "Team messaging", "available")
    assertTrue(matchesCapabilityQuery(item, ""))
    assertTrue(matchesCapabilityQuery(item, "slack"))
    assertTrue(matchesCapabilityQuery(item, "MESSAGING"))
    assertFalse(matchesCapabilityQuery(item, "notion"))

    val cap = DeviceCapability("mobile.calendar.query_events", "Calendar", "日历", allowed = false)
    assertTrue(matchesDeviceCapabilityQuery(cap, "日历"))
    assertTrue(matchesDeviceCapabilityQuery(cap, "cal"))
    assertFalse(matchesDeviceCapabilityQuery(cap, "location"))
  }
}
