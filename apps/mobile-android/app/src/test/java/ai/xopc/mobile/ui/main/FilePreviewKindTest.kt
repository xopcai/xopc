package ai.xopc.mobile.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FilePreviewKindTest {
  @Test fun recognizesRenderableDocumentsFromMimeOrExtension() {
    assertEquals(PreviewFileKind.MARKDOWN, previewFileKind("notes.md", "application/octet-stream"))
    assertEquals(PreviewFileKind.HTML, previewFileKind("page", "text/html; charset=utf-8"))
    assertEquals(PreviewFileKind.SVG, previewFileKind("drawing.svg", "image/svg+xml"))
    assertEquals(PreviewFileKind.PDF, previewFileKind("report.PDF", "application/octet-stream"))
    assertEquals(PreviewFileKind.TEXT, previewFileKind("data.json", "application/octet-stream"))
    assertEquals(PreviewFileKind.TEXT, previewFileKind("readme.txt", "text/plain"))
    assertEquals(PreviewFileKind.BINARY, previewFileKind("archive.zip", "application/zip"))
  }

  @Test fun bitmapFallbackHandlesMissingMimeWithoutStealingSvg() {
    assertTrue(isBitmapPreview("photo.PNG", "application/octet-stream"))
    assertFalse(isBitmapPreview("drawing.svg", "image/svg+xml"))
  }

  @Test fun safePreviewHtmlKeepsCspBeforeUntrustedMarkupAndBlocksSvgScripts() {
    val bypassed = safePreviewHtml("<script>window.x=1</script><head></head><body>ok</body>", enableScripts = true)
    assertTrue(bypassed.indexOf("Content-Security-Policy") < bypassed.indexOf("<script>"))
    val svg = safePreviewHtml("<svg><script>alert(1)</script></svg>", enableScripts = false, isSvg = true)
    assertTrue(svg.contains("script-src 'none'"))
    assertTrue(svg.contains("svg{width:100%;max-width:100%;height:auto;max-height:100%;display:block}"))
  }

  @Test fun safePreviewHtmlNormalizesConflictingViewportMetaTags() {
    val desktopHtml = "<!doctype html><html><head>" +
      "<meta name=\"viewport\" content=\"width=1024, initial-scale=0.5\">" +
      "<title>Desktop</title></head><body><p>Report</p></body></html>"
    val normalized = safePreviewHtml(desktopHtml, enableScripts = true)
    assertFalse(normalized.contains("width=1024"))
    assertEquals(1, Regex("<meta\\b[^>]*name=\"viewport\"", RegexOption.IGNORE_CASE).findAll(normalized).count())
    assertTrue(normalized.contains("<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"))
  }

  @Test fun prepareHtmlPreviewDocumentIsolatesOriginsAndPreservesLargeDocuments() {
    val largeBody = "a".repeat(90_000)
    val raw = "<!doctype html><html><head><title>Report</title></head><body><p>$largeBody</p></body></html>"
      .toByteArray(Charsets.UTF_8)
    val first = prepareHtmlPreviewDocument(raw, enableScripts = true)
    val second = prepareHtmlPreviewDocument(raw, enableScripts = false)

    assertTrue(first.url.startsWith("https://doc-"))
    assertTrue(first.url.endsWith(".xopc-preview.invalid/index.html"))
    assertTrue(second.url.endsWith(".xopc-preview.invalid/index.html"))
    assertFalse(first.url == second.url)
    assertTrue(first.csp.contains("script-src 'unsafe-inline' blob:"))
    assertTrue(second.csp.contains("script-src 'none'"))
    val rendered = first.htmlBytes.toString(Charsets.UTF_8)
    assertTrue(rendered.contains(largeBody))
    assertTrue(rendered.contains("Content-Security-Policy"))
  }

  @Test fun previewInPageAnchorAllowsOnlySameDocumentFragments() {
    val docUrl = "https://doc-42.xopc-preview.invalid/index.html"
    assertTrue(isPreviewInPageAnchor("#section-1", docUrl))
    assertTrue(isPreviewInPageAnchor("about:blank#top", docUrl))
    assertTrue(isPreviewInPageAnchor("$docUrl#summary", docUrl))
    assertFalse(isPreviewInPageAnchor("https://doc-43.xopc-preview.invalid/index.html#summary", docUrl))
    assertFalse(isPreviewInPageAnchor("https://example.com/#summary", docUrl))
    assertFalse(isPreviewInPageAnchor("javascript:alert(1)", docUrl))
    assertFalse(isPreviewInPageAnchor(null, docUrl))
  }

  @Test fun mathAssetAllowlistBlocksTraversalAndServesFonts() {
    assertEquals("text/html", MathMarkdownSyntax.allowedAssetMime("index.html"))
    assertEquals("font/woff2", MathMarkdownSyntax.allowedAssetMime("fonts/KaTeX_Main-Regular.woff2"))
    assertNull(MathMarkdownSyntax.allowedAssetMime("../charts/index.html"))
    assertNull(MathMarkdownSyntax.allowedAssetMime("fonts/../secret.woff2"))
  }
}
