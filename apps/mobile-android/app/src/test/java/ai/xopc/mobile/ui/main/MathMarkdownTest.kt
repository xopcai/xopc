package ai.xopc.mobile.ui.main

import androidx.compose.ui.text.buildAnnotatedString
import org.commonmark.node.FencedCodeBlock
import org.commonmark.node.Heading
import org.commonmark.node.Paragraph
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MathMarkdownTest {
  @Test fun multilineFormulaKeepsItsSourceAndBlankLines() {
    val raw = "\\[\n\\begin{aligned}\na &= b \\\\\n\nc &= d\n\\end{aligned}\n\\]"
    val blocks = projectMarkdown("Before\n\n$raw\n\nAfter")
    assertEquals(3, blocks.size)
    assertEquals(raw, (blocks[1].node as MathSourceBlock).source)
    assertTrue(MathMarkdownSyntax.closed(raw))
  }
  @Test fun ordinaryCodeAndUnclosedQuotesKeepTheirBoundaries() {
    assertEquals(257, MathMarkdownSyntax.candidateCount(List(257) { "\\[x\\]" }.joinToString("\n\n")))
    val commented = "\\[ % \\]\nx^2\n\\]"
    assertEquals(commented, (projectMarkdown(commented)[0].node as MathSourceBlock).source)
    assertTrue(projectMarkdown("```ts\n\\[x\\]\n```")[0].node !is MathSourceBlock)
    val blocks = projectMarkdown("> \\[\n> x^2\n\nOutside")
    assertEquals(2, blocks.size)
  }

  @Test fun nonMathPricesShellVarsAndInlineCodeDoNotTriggerMath() {
    val cases = listOf(
      "Prices: \$100 and \$200 today",
      "USD range: \$5-\$10",
      "Shell: run `echo \$HOME` and `echo \$PATH`",
      "Template: \${foo} and \${bar}",
      "Regex: `^foo\$` or `^bar\$`",
      "Single price \$99.50",
    )
    cases.forEach { text ->
      assertFalse("Should not treat as math: $text", MathMarkdownSyntax.mayContain(text))
      assertEquals("Candidate count should be 0: $text", 0, MathMarkdownSyntax.candidateCount(text))
    }
    assertTrue(MathMarkdownSyntax.mayContain("Formula \$E = mc^2\$ inline"))
    assertTrue(MathMarkdownSyntax.mayContain("Compute \$1 + 2 = 3\$ here"))
    assertTrue(MathMarkdownSyntax.mayContain("Paren \\(x + y\\) inline"))
  }

  @Test fun unclosedDoubleDollarProseDoesNotSwallowFollowingBlocks() {
    val shellNote = "Intro:\n\n\$\$ is the current shell PID.\n\n## Next Section\n\nNormal body."
    val blocks = projectMarkdown(shellNote)
    assertEquals(4, blocks.size)
    assertTrue(blocks[1].node is Paragraph)
    assertTrue(blocks[2].node is Heading)
    assertTrue(blocks[3].node is Paragraph)
  }

  @Test fun simpleInlineMathRendersNativelyAndComplexMathEscalatesToWebView() {
    assertTrue(SimpleNativeMath.canRenderParagraphNatively("Energy \$E = mc^2\$ and \$x_1 + x_2 \\le 10\$"))
    assertTrue(SimpleNativeMath.canRenderParagraphNatively("Complexity \$O(n \\log n)\$ with \\(\\alpha \\approx 0.05\\)"))
    assertFalse(SimpleNativeMath.canRenderParagraphNatively("Fraction \$\\frac{a}{b}\$"))
    assertFalse(SimpleNativeMath.canRenderParagraphNatively("Sum \$\\sum_{i=1}^n i^2\$"))
    assertFalse(SimpleNativeMath.canRenderParagraphNatively("Root \$\\sqrt{x}\$"))
    assertFalse(SimpleNativeMath.canRenderParagraphNatively("Display \$\$E = mc^2\$\$"))

    val rendered = buildAnnotatedString {
      assertTrue(SimpleNativeMath.appendFormula(this, "\\alpha + \\beta \\le \\gamma \\times 2^n"))
    }
    assertEquals("α + β ≤ γ × 2n", rendered.text)
    assertTrue(rendered.spanStyles.isNotEmpty())
  }

  @Test fun mathWebBudgetCapsConcurrentInstancesAndPromotesWaiting() {
    val ids = listOf("math-1", "math-2", "math-3", "math-4")
    try {
      ids.forEach { MathWebBudget.request(it) }
      assertEquals(3, MathWebBudget.active.size)
      assertFalse("math-4" in MathWebBudget.active)
      MathWebBudget.release("math-1")
      assertEquals(3, MathWebBudget.active.size)
      assertTrue("math-4" in MathWebBudget.active)
    } finally {
      ids.forEach { MathWebBudget.release(it) }
    }
    assertTrue(MathWebBudget.active.isEmpty())
  }

  @Test fun sliceSourceSpansNeverThrowsWhenSourceShrinks() {
    val longDoc = "a".repeat(20_000) + "\n\n```math\nx^2 + y^2 = z^2\n```"
    val mathFence = projectMarkdown(longDoc).last().node as FencedCodeBlock
    assertEquals("", sliceSourceSpans("short", mathFence))
    assertEquals("```math\nx^2 + y^2 = z^2\n```", sliceSourceSpans(longDoc, mathFence))
  }

  @Test fun chineseCurrencyAndProseDollarSignsDoNotTriggerMath() {
    val cases = listOf(
      "费用是 \$50/月，升级后 \$100/月",
      "预算从 \$10万 到 \$20万",
      "支持 \$10k 到 \$50k 的额度",
      "套餐 \$99美元 和 \$199美元 区别",
      "请检查 \$HOME 和 \$PATH 环境变量",
    )
    cases.forEach { text ->
      assertFalse("Should not trigger math for prose/currency: $text", MathMarkdownSyntax.mayContain(text))
    }
    assertTrue(MathMarkdownSyntax.mayContain("计算 \$\\frac{1}{2} + \\frac{1}{3}\$ 的结果"))
    assertTrue(MathMarkdownSyntax.mayContain("公式 \$P(\\text{成功}) = 0.8\$"))
  }

  @Test fun projectMarkdownAlwaysProducesUniqueBlockIds() {
    val doc = "# Title\n\nParagraph 1\n\n\$\$\nx^2 + y^2 = z^2\n\$\$\n\n- item 1\n- item 2\n\n| A | B |\n| --- | --- |\n| 1 | 2 |"
    val blocks = projectMarkdown(doc)
    assertEquals(blocks.size, blocks.map { it.id }.toSet().size)
  }
}
