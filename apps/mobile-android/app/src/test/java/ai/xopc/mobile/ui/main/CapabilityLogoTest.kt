package ai.xopc.mobile.ui.main

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CapabilityLogoTest {
  @Test
  fun scalesSmallFixedSizeSvgWithViewBoxToTargetCanvas() {
    // Mirrors feishu.svg (width=24, height=24, viewBox="1.25 1 14 14") and dingtalk-mark.svg (32x32)
    val plan = planSvgCanvas(
      viewBoxWidth = 14f,
      viewBoxHeight = 14f,
      documentWidth = 24f,
      documentHeight = 24f,
      hasPreserveAspectRatio = false,
      targetSize = 128,
    )

    assertNull(plan.syntheticViewBoxWidth)
    assertNull(plan.syntheticViewBoxHeight)
    assertEquals(128f, plan.documentWidth, 0.01f)
    assertEquals(128f, plan.documentHeight, 0.01f)
    assertTrue(plan.applyDefaultPreserveAspectRatio)
  }

  @Test
  fun synthesizesViewBoxWhenMissingBeforeScalingToTargetCanvas() {
    // Mirrors gmail.svg (width=192, height=192, no viewBox)
    val plan = planSvgCanvas(
      viewBoxWidth = null,
      viewBoxHeight = null,
      documentWidth = 192f,
      documentHeight = 192f,
      hasPreserveAspectRatio = false,
      targetSize = 128,
    )

    assertEquals(192f, plan.syntheticViewBoxWidth!!, 0.01f)
    assertEquals(192f, plan.syntheticViewBoxHeight!!, 0.01f)
    assertEquals(128f, plan.documentWidth, 0.01f)
    assertEquals(128f, plan.documentHeight, 0.01f)
    assertTrue(plan.applyDefaultPreserveAspectRatio)
  }

  @Test
  fun preservesExplicitPreserveAspectRatioAndHandlesMissingDimensions() {
    val plan = planSvgCanvas(
      viewBoxWidth = 256f,
      viewBoxHeight = 256f,
      documentWidth = -1f,
      documentHeight = -1f,
      hasPreserveAspectRatio = true,
      targetSize = 128,
    )

    assertNull(plan.syntheticViewBoxWidth)
    assertNull(plan.syntheticViewBoxHeight)
    assertEquals(128f, plan.documentWidth, 0.01f)
    assertEquals(128f, plan.documentHeight, 0.01f)
    assertFalse(plan.applyDefaultPreserveAspectRatio)
  }

  @Test
  fun channelAndConnectorSvgAssetsAlwaysDeclareViewBoxWithoutSmallFixedDimensions() {
    val repoRoot = generateSequence(File(System.getProperty("user.dir") ?: ".")) { it.parentFile }
      .firstOrNull { File(it, "web/public/channel-icons").isDirectory }
      ?: return

    val dirs = listOf(
      File(repoRoot, "web/public/channel-icons"),
      File(repoRoot, "web/public/connector-icons"),
    )
    val svgTagPattern = Regex("""<svg\b[^>]*>""", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
    val viewBoxPattern = Regex("""\bviewBox\s*=\s*"[^"]+"""", RegexOption.IGNORE_CASE)
    val dimPattern = Regex("""\b(?:width|height)\s*=\s*"(\d+(?:\.\d+)?)(?:px)?"""", RegexOption.IGNORE_CASE)

    val offenders = mutableListOf<String>()
    dirs.forEach { dir ->
      dir.listFiles { file -> file.extension.equals("svg", ignoreCase = true) }?.sorted()?.forEach { file ->
        val rootTag = svgTagPattern.find(file.readText())?.value
        if (rootTag == null) {
          offenders += "${file.name}: missing <svg> root tag"
          return@forEach
        }
        if (!viewBoxPattern.containsMatchIn(rootTag)) {
          offenders += "${file.name}: missing viewBox"
        }
        dimPattern.findAll(rootTag).forEach { match ->
          val value = match.groupValues[1].toFloatOrNull() ?: return@forEach
          if (value != 128f) {
            offenders += "${file.name}: fixed ${match.value} (omit width/height or use 128)"
          }
        }
      }
    }
    assertTrue("Found non-scalable icon SVGs: $offenders", offenders.isEmpty())
  }
}
