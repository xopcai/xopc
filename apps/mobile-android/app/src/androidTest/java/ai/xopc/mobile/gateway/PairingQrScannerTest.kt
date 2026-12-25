package ai.xopc.mobile.gateway

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import ai.xopc.mobile.ui.main.rgbaBitmap
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import java.io.File
import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PairingQrScannerTest {
  private fun createQrBitmap(
    content: String,
    size: Int = 512,
    darkColor: Int = 0xff000000.toInt(),
    lightColor: Int = 0xffffffff.toInt(),
  ): Bitmap {
    val bits = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, size, size)
    val bitmap = Bitmap.createBitmap(bits.width, bits.height, Bitmap.Config.ARGB_8888)
    val pixels = IntArray(bits.width * bits.height) { index ->
      if (bits[index % bits.width, index / bits.width]) darkColor else lightColor
    }
    bitmap.setPixels(pixels, 0, bits.width, 0, 0, bits.width, bits.height)
    return bitmap
  }

  @Test fun cameraRgbaFramePreservesChannelOrderAndRowPadding() {
    val frame = ByteBuffer.wrap(byteArrayOf(
      -1, 0, 0, -1, 0, 0, -1, -1, 0, 0, 0, 0,
      0, -1, 0, -1, -1, -1, -1, -1, 0, 0, 0, 0,
    ))
    val bitmap = requireNotNull(rgbaBitmap(frame, width = 2, height = 2,
      pixelStride = 4, rowStride = 12))
    try {
      assertEquals(Color.RED, bitmap.getPixel(0, 0))
      assertEquals(Color.BLUE, bitmap.getPixel(1, 0))
      assertEquals(Color.GREEN, bitmap.getPixel(0, 1))
      assertEquals(Color.WHITE, bitmap.getPixel(1, 1))
    } finally {
      bitmap.recycle()
    }
  }

  @Test fun decodesTheExactPairingInvitationFromAQrImage() {
    val invitation = "xopc://pair/v4/test-invitation"
    val bitmap = createQrBitmap(invitation)
    try {
      assertEquals(invitation, PairingQrScanner.decode(bitmap))
    } finally {
      bitmap.recycle()
    }
  }

  @Test fun decodesLocalPngFileUriIncludingTransparentBackground() {
    val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    val invitation = "xopc://pair/v4/local-transparent-file"
    val file = File(context.cacheDir, "pairing-qr-transparent-test.png")
    val bitmap = createQrBitmap(invitation, darkColor = 0xff000000.toInt(), lightColor = 0x00000000)
    try {
      file.outputStream().use { out -> bitmap.compress(Bitmap.CompressFormat.PNG, 100, out) }
      assertEquals(invitation, PairingQrScanner.decode(context, Uri.fromFile(file)))
    } finally {
      bitmap.recycle()
      file.delete()
    }
  }

  @Test fun decodesPreferredPairingInvitationFromMultiQrLocalFileUri() {
    val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    val invitation = "xopc://pair/v4/local-multi-file"
    val file = File(context.cacheDir, "pairing-qr-multi-test.png")
    val left = createQrBitmap("https://example.com/decoy", size = 260)
    val right = createQrBitmap(invitation, size = 260)
    val combined = Bitmap.createBitmap(640, 340, Bitmap.Config.ARGB_8888)
    try {
      val canvas = Canvas(combined)
      canvas.drawColor(Color.WHITE)
      canvas.drawBitmap(left, 24f, 40f, null)
      canvas.drawBitmap(right, 356f, 40f, null)
      file.outputStream().use { out -> combined.compress(Bitmap.CompressFormat.PNG, 100, out) }
      val decoded = PairingQrScanner.decode(context, Uri.fromFile(file)) { it.startsWith("xopc://pair/") }
      assertEquals(invitation, decoded)
    } finally {
      left.recycle()
      right.recycle()
      combined.recycle()
      file.delete()
    }
  }

  @Test fun returnsNullWhenLocalImageHasNoQrCode() {
    val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    val file = File(context.cacheDir, "pairing-qr-blank-test.png")
    val blank = Bitmap.createBitmap(300, 300, Bitmap.Config.ARGB_8888)
    try {
      blank.eraseColor(Color.WHITE)
      file.outputStream().use { out -> blank.compress(Bitmap.CompressFormat.PNG, 100, out) }
      assertNull(PairingQrScanner.decode(context, Uri.fromFile(file)))
    } finally {
      blank.recycle()
      file.delete()
    }
  }
}
