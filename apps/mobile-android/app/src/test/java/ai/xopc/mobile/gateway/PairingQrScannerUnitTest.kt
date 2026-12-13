package ai.xopc.mobile.gateway

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PairingQrScannerUnitTest {
  private fun qrPixels(
    content: String,
    size: Int = 256,
    darkColor: Int = 0xff000000.toInt(),
    lightColor: Int = 0xffffffff.toInt(),
  ): IntArray {
    val bits = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, size, size)
    return IntArray(bits.width * bits.height) { index ->
      if (bits[index % bits.width, index / bits.width]) darkColor else lightColor
    }
  }

  @Test fun decodesStandardQrPixels() {
    val invitation = "xopc://pair/v4/unit-standard"
    val pixels = qrPixels(invitation)
    assertEquals(invitation, PairingQrScanner.decodePixels(256, 256, pixels, thorough = true))
  }

  @Test fun compositesTransparentBlackOnTransparentQrOntoWhite() {
    val invitation = "xopc://pair/v4/unit-transparent-dark"
    val transparentPixels = qrPixels(
      content = invitation,
      darkColor = 0xff000000.toInt(),
      lightColor = 0x00000000,
    )
    assertTrue(PairingQrScanner.hasTransparentPixel(transparentPixels))
    assertNull(PairingQrScanner.decodePixels(256, 256, transparentPixels, thorough = true))

    val composited = PairingQrScanner.compositePixelsOnto(transparentPixels, 0xffffff)
    assertFalse(PairingQrScanner.hasTransparentPixel(composited))
    assertEquals(invitation, PairingQrScanner.decodePixels(256, 256, composited, thorough = true))
  }

  @Test fun compositesWhiteOnTransparentQrOntoBlack() {
    val invitation = "xopc://pair/v4/unit-transparent-light"
    val transparentPixels = qrPixels(
      content = invitation,
      darkColor = 0xffffffff.toInt(),
      lightColor = 0x00ffffff,
    )
    assertTrue(PairingQrScanner.hasTransparentPixel(transparentPixels))

    val composited = PairingQrScanner.compositePixelsOnto(transparentPixels, 0x000000)
    assertEquals(invitation, PairingQrScanner.decodePixels(256, 256, composited, thorough = true))
  }

  @Test fun prefersMatchingInvitationWhenTwoQrCodesAppearInOneImage() {
    val decoy = "https://example.com/not-a-pairing-link"
    val invitation = "xopc://pair/v4/unit-multi-qr"
    val qrSize = 240
    val width = 600
    val height = 320
    val canvas = IntArray(width * height) { 0xffffffff.toInt() }
    val left = qrPixels(decoy, size = qrSize)
    val right = qrPixels(invitation, size = qrSize)

    for (y in 0 until qrSize) {
      for (x in 0 until qrSize) {
        canvas[(y + 40) * width + (x + 24)] = left[y * qrSize + x]
        canvas[(y + 40) * width + (x + 336)] = right[y * qrSize + x]
      }
    }

    val decoded = PairingQrScanner.decodePixels(width, height, canvas, thorough = true) { candidate ->
      candidate.startsWith("xopc://pair/")
    }
    assertEquals(invitation, decoded)
  }

  @Test fun computeSampleSizeKeepsTypicalScreenshotsFullResAndScalesHugePhotos() {
    assertEquals(1, PairingQrScanner.computeSampleSize(1080, 2400))
    assertEquals(1, PairingQrScanner.computeSampleSize(2560, 1600))
    assertEquals(2, PairingQrScanner.computeSampleSize(4032, 3024))
    assertEquals(4, PairingQrScanner.computeSampleSize(8000, 6000))
  }
}
