package ai.xopc.mobile.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ImageUploadOptimizerTest {
  @Test
  fun identifiesOptimizableRasterImagesAndSkipsGifAndSvg() {
    assertTrue(ImageUploadOptimizer.isOptimizableRasterImage("image/jpeg", "photo.jpg"))
    assertTrue(ImageUploadOptimizer.isOptimizableRasterImage("image/png", "shot.png"))
    assertTrue(ImageUploadOptimizer.isOptimizableRasterImage("image/heic", "IMG_1.HEIC"))
    assertTrue(ImageUploadOptimizer.isOptimizableRasterImage("", "camera.webp"))

    assertFalse(ImageUploadOptimizer.isOptimizableRasterImage("image/gif", "anim.gif"))
    assertFalse(ImageUploadOptimizer.isOptimizableRasterImage("image/svg+xml", "vector.svg"))
    assertFalse(ImageUploadOptimizer.isOptimizableRasterImage("application/pdf", "doc.pdf"))
  }

  @Test
  fun computesFitDimensionsAndInSampleSize() {
    assertEquals(2048 to 1536, ImageUploadOptimizer.computeFitDimensions(4000, 3000, 2048))
    assertEquals(683 to 2048, ImageUploadOptimizer.computeFitDimensions(1000, 3000, 2048))
    assertEquals(1024 to 768, ImageUploadOptimizer.computeFitDimensions(1024, 768, 2048))

    assertEquals(1, ImageUploadOptimizer.computeInSampleSize(2000, 1500, 2048))
    assertEquals(2, ImageUploadOptimizer.computeInSampleSize(4096, 3072, 2048))
    assertEquals(4, ImageUploadOptimizer.computeInSampleSize(8192, 6144, 2048))
  }

  @Test
  fun replacesImageExtensionCleanly() {
    assertEquals("photo.webp", ImageUploadOptimizer.replaceImageExtension("photo.PNG", "image/webp"))
    assertEquals("IMG_001.jpg", ImageUploadOptimizer.replaceImageExtension("IMG_001.heic", "image/jpeg"))
    assertEquals("unnamed.jpg", ImageUploadOptimizer.replaceImageExtension("unnamed", "image/jpeg"))
  }
}
