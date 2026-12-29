package ai.xopc.mobile.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatSvgDecodeTest {
  @Test
  fun extractsSafeSvgTextAndRejectsRasterOrEntityDeclarations() {
    val archiveSvg = """
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
        <path fill="#000000" d="M2 2 H22 V22 H2 Z"/>
      </svg>
    """.trimIndent().toByteArray()
    assertNotNull(extractSafeChatSvgText(archiveSvg))

    val bomSvg = byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) + archiveSvg
    assertNotNull(extractSafeChatSvgText(bomSvg))

    val pngMagic = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
    assertNull(extractSafeChatSvgText(pngMagic))

    val doctypeSvg = """<!DOCTYPE svg [<!ENTITY x "y">]><svg viewBox="0 0 24 24"></svg>""".toByteArray()
    assertNull(extractSafeChatSvgText(doctypeSvg))

    assertNull(extractSafeChatSvgText(ByteArray(0)))
  }

  @Test
  fun plansSvgRasterSizePreservingAspectRatioAndScalingUpSmallIcons() {
    val squareIcon = planChatSvgRaster(
      viewBoxWidth = 24f,
      viewBoxHeight = 24f,
      documentWidth = 24f,
      documentHeight = 24f,
      hasPreserveAspectRatio = false,
      maxPixel = 708,
    )
    assertEquals(708, squareIcon.targetWidth)
    assertEquals(708, squareIcon.targetHeight)
    assertNull(squareIcon.syntheticViewBoxWidth)
    assertNull(squareIcon.syntheticViewBoxHeight)
    assertTrue(squareIcon.applyDefaultPreserveAspectRatio)

    val wideDiagram = planChatSvgRaster(
      viewBoxWidth = 120f,
      viewBoxHeight = 60f,
      documentWidth = -1f,
      documentHeight = -1f,
      hasPreserveAspectRatio = true,
      maxPixel = 600,
    )
    assertEquals(600, wideDiagram.targetWidth)
    assertEquals(300, wideDiagram.targetHeight)
    assertFalse(wideDiagram.applyDefaultPreserveAspectRatio)

    val missingViewBox = planChatSvgRaster(
      viewBoxWidth = null,
      viewBoxHeight = null,
      documentWidth = 40f,
      documentHeight = 80f,
      hasPreserveAspectRatio = false,
      maxPixel = 4000,
    )
    assertEquals(1024, missingViewBox.targetWidth)
    assertEquals(2048, missingViewBox.targetHeight)
    assertEquals(40f, missingViewBox.syntheticViewBoxWidth!!, 0.01f)
    assertEquals(80f, missingViewBox.syntheticViewBoxHeight!!, 0.01f)
  }
}
