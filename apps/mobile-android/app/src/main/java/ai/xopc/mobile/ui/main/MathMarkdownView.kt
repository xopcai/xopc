package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.style.BaselineShift
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.util.UUID
import org.commonmark.node.Block
import org.commonmark.node.CustomBlock
import org.commonmark.parser.SourceLine
import org.commonmark.parser.block.AbstractBlockParser
import org.commonmark.parser.block.AbstractBlockParserFactory
import org.commonmark.parser.block.BlockContinue
import org.commonmark.parser.block.BlockStart
import org.commonmark.parser.block.MatchedBlockParser
import org.commonmark.parser.block.ParserState
import org.json.JSONObject

/** Caps concurrent KaTeX WebView instances across chat and document screens to prevent renderer OOM. */
internal object MathWebBudget {
  private const val MAX_ACTIVE = 3
  var active by mutableStateOf<List<String>>(emptyList())
    private set
  private val waiting = linkedSetOf<String>()

  fun request(id: String) {
    if (id in active) return
    waiting.add(id)
    promote()
  }

  fun release(id: String) {
    waiting.remove(id)
    active = active - id
    promote()
  }

  private fun promote() {
    while (active.size < MAX_ACTIVE && waiting.isNotEmpty()) {
      val next = waiting.first()
      waiting.remove(next)
      active = active + next
    }
  }
}

internal data class InlineMathSegment(
  val start: Int,
  val end: Int,
  val body: String,
  val display: Boolean,
)

internal object MathMarkdownSyntax {
  private val DISPLAY_CANDIDATE_REGEX = Regex("""\\[\(\[]|\$\$|(?:`{3,}|~{3,})math\b""")
  private val FONT_ASSET_REGEX = Regex("^fonts/[A-Za-z0-9._-]+\\.(?:woff2|woff|ttf)$")
  private val CURRENCY_BODY_REGEX = Regex("""^\d[\d,.]*(?:[kKmMbB万亿万元美元美金元%％/]|(?:\s|[-–—~]|$))""")
  private val MATH_OPERATOR_REGEX = Regex("""[\\^_=+*<>±×÷∑∫√{}]""")
  private val CJK_CHAR_REGEX = Regex("""[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]""")

  fun candidateCount(source: String): Int {
    val stripped = stripInlineCodeSpans(source)
    return DISPLAY_CANDIDATE_REGEX.findAll(stripped).count() + findInlineDollarRanges(stripped).size
  }

  fun mayContain(source: String): Boolean {
    if (source.isEmpty()) return false
    val stripped = stripInlineCodeSpans(source)
    if (stripped.contains("\\(") || stripped.contains("\\[") || stripped.contains("$$")) return true
    return findInlineDollarRanges(stripped).isNotEmpty()
  }

  /** Strips backtick code spans (preserving string length with spaces) so `$HOME` in code is ignored. */
  internal fun stripInlineCodeSpans(source: String): String {
    if ('`' !in source) return source
    val chars = source.toCharArray()
    var i = 0
    while (i < chars.size) {
      if (chars[i] != '`') {
        i++
        continue
      }
      var ticks = 0
      while (i + ticks < chars.size && chars[i + ticks] == '`') ticks++
      var close = -1
      var j = i + ticks
      while (j < chars.size) {
        if (chars[j] == '`') {
          var run = 0
          while (j + run < chars.size && chars[j + run] == '`') run++
          if (run == ticks) {
            close = j + run
            break
          }
          j += run
        } else {
          j++
        }
      }
      if (close > 0) {
        for (k in i until close) {
          if (chars[k] != '\n' && chars[k] != '\r') chars[k] = ' '
        }
        i = close
      } else {
        i += ticks
      }
    }
    return String(chars)
  }

  /** Finds valid Pandoc/KaTeX-style `$...$` ranges while excluding currency (`$100 ... $200`), `${var}`, and code. */
  internal fun findInlineDollarRanges(source: String): List<IntRange> {
    if ('$' !in source) return emptyList()
    val result = mutableListOf<IntRange>()
    var i = 0
    val n = source.length
    while (i < n) {
      if (source[i] != '$') {
        i++
        continue
      }
      if (isEscaped(source, i)) {
        i++
        continue
      }
      // Skip display `$$`
      if (i + 1 < n && source[i + 1] == '$') {
        i += 2
        continue
      }
      // Opening `$` must not follow a word char and must not precede whitespace, `$`, or `{` (shell `${var}`)
      val prev = if (i > 0) source[i - 1] else null
      val next = if (i + 1 < n) source[i + 1] else null
      if (next == null || next.isWhitespace() || next == '$' || next == '{' ||
        (prev != null && (prev.isLetterOrDigit() || prev == '$'))) {
        i++
        continue
      }
      // Scan on the same line for a valid closing `$`
      var close = -1
      var j = i + 1
      while (j < n && source[j] != '\n' && source[j] != '\r') {
        if (source[j] == '$' && !isEscaped(source, j)) {
          val beforeClose = source[j - 1]
          val afterClose = if (j + 1 < n) source[j + 1] else null
          if (!beforeClose.isWhitespace() && (afterClose == null || (!afterClose.isDigit() && afterClose != '$'))) {
            val body = source.substring(i + 1, j)
            if (!looksLikeCurrencyRange(body)) {
              close = j
              break
            }
          }
        }
        j++
      }
      if (close > i) {
        result.add(i..close)
        i = close + 1
      } else {
        i++
      }
    }
    return result
  }

  /** Finds inline `$...$` and `\(...\)` segments in plain text (already outside code spans). */
  internal fun findInlineMathSegments(text: String): List<InlineMathSegment> {
    if ('$' !in text && "\\(" !in text) return emptyList()
    val segments = mutableListOf<InlineMathSegment>()
    val n = text.length
    var i = 0
    while (i < n) {
      if (text[i] == '\\' && i + 1 < n && text[i + 1] == '(' && !isEscaped(text, i)) {
        val close = findClosingParenMath(text, i + 2)
        if (close > i + 2) {
          segments.add(InlineMathSegment(i, close + 2, text.substring(i + 2, close), display = false))
          i = close + 2
          continue
        }
      } else if (text[i] == '$' && !isEscaped(text, i)) {
        if (i + 1 < n && text[i + 1] == '$') {
          i += 2
          continue
        }
        val prev = if (i > 0) text[i - 1] else null
        val next = if (i + 1 < n) text[i + 1] else null
        if (next != null && !next.isWhitespace() && next != '$' && next != '{' &&
          (prev == null || (!prev.isLetterOrDigit() && prev != '$'))) {
          var close = -1
          var j = i + 1
          while (j < n && text[j] != '\n' && text[j] != '\r') {
            if (text[j] == '$' && !isEscaped(text, j)) {
              val beforeClose = text[j - 1]
              val afterClose = if (j + 1 < n) text[j + 1] else null
              if (!beforeClose.isWhitespace() && (afterClose == null || (!afterClose.isDigit() && afterClose != '$'))) {
                val body = text.substring(i + 1, j)
                if (!looksLikeCurrencyRange(body)) {
                  close = j
                  break
                }
              }
            }
            j++
          }
          if (close > i) {
            segments.add(InlineMathSegment(i, close + 1, text.substring(i + 1, close), display = false))
            i = close + 1
            continue
          }
        }
      }
      i++
    }
    return segments
  }

  private fun findClosingParenMath(text: String, from: Int): Int {
    var i = from
    while (i + 1 < text.length) {
      if (text[i] == '\\' && text[i + 1] == ')' && !isEscaped(text, i)) return i
      i++
    }
    return -1
  }

  private fun isEscaped(source: String, index: Int): Boolean {
    var slashes = 0
    var k = index - 1
    while (k >= 0 && source[k] == '\\') {
      slashes++
      k--
    }
    return slashes % 2 == 1
  }

  private fun looksLikeCurrencyRange(body: String): Boolean {
    if (CURRENCY_BODY_REGEX.containsMatchIn(body) && !MATH_OPERATOR_REGEX.containsMatchIn(body)) return true
    if (CJK_CHAR_REGEX.containsMatchIn(body) && !MATH_OPERATOR_REGEX.containsMatchIn(body)) return true
    return false
  }

  internal fun looksLikeMathContinuation(rest: String): Boolean =
    rest.startsWith("\\") || MATH_OPERATOR_REGEX.containsMatchIn(rest)

  fun allowedAssetMime(path: String): String? = when {
    path == "index.html" -> "text/html"
    path == "host.js" -> "application/javascript"
    path == "host.css" || path == "katex.min.css" -> "text/css"
    FONT_ASSET_REGEX.matches(path) && !path.contains("..") -> when {
      path.endsWith(".woff2") -> "font/woff2"
      path.endsWith(".woff") -> "font/woff"
      else -> "font/ttf"
    }
    else -> null
  }

  fun closingOffset(source: String): Int {
    val closer = if (source.startsWith("\\[")) "\\]" else "$$"
    var comment = false
    var slashes = 0
    for (index in 2 until source.length) {
      val char = source[index]
      if (char == '\n') comment = false
      if (char == '%' && slashes % 2 == 0) comment = true
      if (!comment && slashes % 2 == 0 && source.startsWith(closer, index)) return index
      slashes = if (char == '\\') slashes + 1 else 0
    }
    return -1
  }

  fun closed(source: String): Boolean {
    val offset = closingOffset(source)
    return offset >= 0 && source.substring(offset + 2).isBlank()
  }
}

/**
 * Lightweight native renderer for simple inline LaTeX formulas (variables, superscripts, subscripts,
 * Greek letters, standard operators/relations/functions). Returns null for complex layout expressions
 * (fractions, matrices, integrals, roots, accents, etc.) so those escalate to KaTeX WebView.
 */
internal object SimpleNativeMath {
  private val SYMBOLS: Map<String, String> = mapOf(
    // Greek lowercase
    "alpha" to "α", "beta" to "β", "gamma" to "γ", "delta" to "δ",
    "epsilon" to "ϵ", "varepsilon" to "ε", "zeta" to "ζ", "eta" to "η",
    "theta" to "θ", "vartheta" to "ϑ", "iota" to "ι", "kappa" to "κ",
    "lambda" to "λ", "mu" to "μ", "nu" to "ν", "xi" to "ξ",
    "pi" to "π", "varpi" to "ϖ", "rho" to "ρ", "varrho" to "ϱ",
    "sigma" to "σ", "varsigma" to "ς", "tau" to "τ", "upsilon" to "υ",
    "phi" to "ϕ", "varphi" to "φ", "chi" to "χ", "psi" to "ψ", "omega" to "ω",
    // Greek uppercase
    "Gamma" to "Γ", "Delta" to "Δ", "Theta" to "Θ", "Lambda" to "Λ",
    "Xi" to "Ξ", "Pi" to "Π", "Sigma" to "Σ", "Upsilon" to "Υ",
    "Phi" to "Φ", "Psi" to "Ψ", "Omega" to "Ω",
    // Operators & relations
    "times" to "×", "cdot" to "·", "div" to "÷", "pm" to "±", "mp" to "∓",
    "ast" to "∗", "star" to "⋆", "circ" to "∘", "bullet" to "•",
    "oplus" to "⊕", "otimes" to "⊗",
    "le" to "≤", "leq" to "≤", "ge" to "≥", "geq" to "≥",
    "ne" to "≠", "neq" to "≠", "approx" to "≈", "equiv" to "≡",
    "sim" to "∼", "simeq" to "≃", "cong" to "≅", "propto" to "∝",
    "ll" to "≪", "gg" to "≫", "triangleq" to "≜",
    // Arrows
    "to" to "→", "rightarrow" to "→", "leftarrow" to "←", "gets" to "←",
    "leftrightarrow" to "↔", "Rightarrow" to "⇒", "implies" to "⇒",
    "Leftarrow" to "⇐", "Leftrightarrow" to "⇔", "iff" to "⇔",
    "mapsto" to "↦", "uparrow" to "↑", "downarrow" to "↓",
    // Sets & logic & misc
    "in" to "∈", "notin" to "∉", "ni" to "∋",
    "subset" to "⊂", "subseteq" to "⊆", "supset" to "⊃", "supseteq" to "⊇",
    "cup" to "∪", "cap" to "∩", "setminus" to "∖",
    "emptyset" to "∅", "varnothing" to "∅",
    "forall" to "∀", "exists" to "∃", "neg" to "¬", "lnot" to "¬",
    "land" to "∧", "wedge" to "∧", "lor" to "∨", "vee" to "∨",
    "infty" to "∞", "partial" to "∂", "nabla" to "∇",
    "dots" to "…", "ldots" to "…", "cdots" to "⋯",
    "therefore" to "∴", "because" to "∵", "angle" to "∠",
    "perp" to "⊥", "parallel" to "∥", "triangle" to "△",
    "prime" to "′", "degree" to "°",
    "langle" to "⟨", "rangle" to "⟩", "lceil" to "⌈", "rceil" to "⌉", "lfloor" to "⌊", "rfloor" to "⌋",
    // Spaces
    "quad" to " ", "qquad" to "  ", "enspace" to " ", "thinspace" to "\u2009",
  )

  private val FUNCTIONS: Set<String> = setOf(
    "log", "ln", "exp", "sin", "cos", "tan", "cot", "sec", "csc",
    "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh",
    "min", "max", "sup", "inf", "det", "gcd", "mod", "arg", "deg", "dim", "ker",
  )

  private val ESCAPED_CHARS: Map<Char, String> = mapOf(
    '{' to "{", '}' to "}", '%' to "%", '_' to "_", '&' to "&", '$' to "$", '#' to "#",
    ',' to "\u2009", ';' to " ", ':' to " ", '!' to "", ' ' to " ",
  )

  /** Returns true when a paragraph's inline math can all be rendered natively without spawning a WebView. */
  fun canRenderParagraphNatively(rawText: String): Boolean {
    val stripped = MathMarkdownSyntax.stripInlineCodeSpans(rawText)
    if (stripped.contains("$$") || stripped.contains("\\[")) return false
    val segments = MathMarkdownSyntax.findInlineMathSegments(stripped)
    if (segments.isEmpty()) return false
    return segments.all { canRenderFormulaNatively(it.body) }
  }

  fun canRenderFormulaNatively(formula: String): Boolean {
    val trimmed = formula.trim()
    if (trimmed.isEmpty() || trimmed.length > 160 || '\n' in trimmed || '\r' in trimmed) return false
    return parseTokens(trimmed) != null
  }

  /** Appends a simple inline LaTeX formula natively into an AnnotatedString.Builder; returns false if unsupported. */
  fun appendFormula(builder: AnnotatedString.Builder, formula: String): Boolean {
    val tokens = parseTokens(formula.trim()) ?: return false
    for (token in tokens) {
      when (token) {
        is MathToken.Symbol -> builder.append(token.text)
        is MathToken.Variable -> builder.withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(token.text) }
        is MathToken.FunctionName -> builder.append(token.text)
        is MathToken.Script -> {
          val shift = if (token.superScript) BaselineShift.Superscript else BaselineShift.Subscript
          builder.withStyle(SpanStyle(fontSize = 0.72.em, baselineShift = shift)) {
            token.children.forEach { child ->
              when (child) {
                is MathToken.Variable -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(child.text) }
                is MathToken.Symbol -> append(child.text)
                is MathToken.FunctionName -> append(child.text)
                is MathToken.Script -> Unit
              }
            }
          }
        }
      }
    }
    return true
  }

  /** Produces a readable plain-text fallback when KaTeX WebView is deferred or unavailable. */
  fun readableFallback(source: String): String {
    val trimmed = source.trim()
    val unwrapped = when {
      trimmed.startsWith("$$") && trimmed.endsWith("$$") && trimmed.length >= 4 -> trimmed.substring(2, trimmed.length - 2).trim()
      trimmed.startsWith("\\[") && trimmed.endsWith("\\]") && trimmed.length >= 4 -> trimmed.substring(2, trimmed.length - 2).trim()
      else -> trimmed
    }
    val tokens = parseTokens(unwrapped) ?: return source
    return buildString {
      tokens.forEach { token ->
        when (token) {
          is MathToken.Symbol -> append(token.text)
          is MathToken.Variable -> append(token.text)
          is MathToken.FunctionName -> append(token.text)
          is MathToken.Script -> {
            append(if (token.superScript) '^' else '_')
            if (token.children.size > 1) append('(')
            token.children.forEach { child ->
              when (child) {
                is MathToken.Symbol -> append(child.text)
                is MathToken.Variable -> append(child.text)
                is MathToken.FunctionName -> append(child.text)
                is MathToken.Script -> Unit
              }
            }
            if (token.children.size > 1) append(')')
          }
        }
      }
    }
  }

  private sealed interface MathToken {
    data class Symbol(val text: String) : MathToken
    data class Variable(val text: String) : MathToken
    data class FunctionName(val text: String) : MathToken
    data class Script(val superScript: Boolean, val children: List<MathToken>) : MathToken
  }

  private fun parseTokens(source: String, allowScripts: Boolean = true): List<MathToken>? {
    val tokens = mutableListOf<MathToken>()
    var i = 0
    val n = source.length
    while (i < n) {
      val ch = source[i]
      when {
        ch.isWhitespace() -> {
          if (tokens.lastOrNull() != MathToken.Symbol(" ")) tokens.add(MathToken.Symbol(" "))
          while (i < n && source[i].isWhitespace()) i++
        }
        ch == '\\' -> {
          if (i + 1 >= n) return null
          val next = source[i + 1]
          if (next.isLetter()) {
            var end = i + 2
            while (end < n && source[end].isLetter()) end++
            val name = source.substring(i + 1, end)
            val mapped = SYMBOLS[name]
            when {
              mapped != null -> tokens.add(MathToken.Symbol(mapped))
              name in FUNCTIONS -> tokens.add(MathToken.FunctionName(name))
              else -> return null
            }
            i = end
          } else {
            val escaped = ESCAPED_CHARS[next] ?: return null
            if (escaped.isNotEmpty()) tokens.add(MathToken.Symbol(escaped))
            i += 2
          }
        }
        ch == '^' || ch == '_' -> {
          if (!allowScripts || i + 1 >= n) return null
          val isSuper = ch == '^'
          val next = source[i + 1]
          val (scriptSource, nextIdx) = if (next == '{') {
            val close = source.indexOf('}', i + 2)
            if (close < 0) return null
            val inner = source.substring(i + 2, close)
            if ('{' in inner || '^' in inner || '_' in inner) return null
            inner to (close + 1)
          } else if (next == '\\') {
            var end = i + 2
            while (end < n && source[end].isLetter()) end++
            if (end == i + 2) return null
            source.substring(i + 1, end) to end
          } else {
            next.toString() to (i + 2)
          }
          val children = parseTokens(scriptSource, allowScripts = false) ?: return null
          if (children.isEmpty()) return null
          tokens.add(MathToken.Script(isSuper, children))
          i = nextIdx
        }
        ch == '{' || ch == '}' -> return null
        ch == '-' -> {
          tokens.add(MathToken.Symbol("−"))
          i++
        }
        ch in 'A'..'Z' || ch in 'a'..'z' -> {
          tokens.add(MathToken.Variable(ch.toString()))
          i++
        }
        ch.isDigit() || ch in "+=*/()[].,:;!?|<>~'\"%" -> {
          tokens.add(MathToken.Symbol(ch.toString()))
          i++
        }
        else -> return null
      }
    }
    return tokens
  }
}

internal class MathSourceBlock : CustomBlock() { var source: String = "" }
internal class MathBlockParser : AbstractBlockParser() {
  private val node = MathSourceBlock()
  override fun getBlock(): Block = node
  override fun tryContinue(state: ParserState): BlockContinue =
    if (MathMarkdownSyntax.closed(node.source)) BlockContinue.finished() else BlockContinue.atIndex(state.index)
  override fun addLine(line: SourceLine) {
    if (node.source.isNotEmpty()) node.source += "\n"
    node.source += line.content
  }
  class Factory : AbstractBlockParserFactory() {
    override fun tryStart(state: ParserState, matchedBlockParser: MatchedBlockParser): BlockStart? {
      val line = state.line.content.toString().substring(state.nextNonSpaceIndex)
      if (state.indent >= 4 || !(line.startsWith("\\[") || line.startsWith("$$"))) return BlockStart.none()
      if (MathMarkdownSyntax.closingOffset(line) >= 0 && !MathMarkdownSyntax.closed(line)) return BlockStart.none()
      if (line.startsWith("$$") && MathMarkdownSyntax.closingOffset(line) < 0) {
        val rest = line.substring(2).trim()
        if (rest.isNotEmpty() && !MathMarkdownSyntax.looksLikeMathContinuation(rest)) return BlockStart.none()
      }
      return BlockStart.of(MathBlockParser()).atIndex(state.nextNonSpaceIndex)
    }
  }
}

private class MathBridge(val receive: (String) -> Unit) {
  @JavascriptInterface fun postMessage(message: String) { receive(message) }
}

private fun colorToHexRgb(color: Color): String {
  val rgb = color.toArgb() and 0xFFFFFF
  return "#%06x".format(rgb)
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
internal fun MathMarkdownView(source: String, streaming: Boolean, modifier: Modifier = Modifier,
  display: Boolean = false, fontSize: Float = 16f, enabled: Boolean = true, onOpenLink: ((String) -> Unit)? = null,
  onCopy: ((String) -> Unit)? = null, fallbackContent: (@Composable () -> Unit)? = null) {
  val selectable = LocalMarkdownSelection.current
  val context = LocalContext.current
  val window = LocalView.current
  val density = LocalDensity.current
  val latestLink by rememberUpdatedState(onOpenLink)
  val dark = MaterialTheme.colorScheme.background.luminance() < .5f
  val textColorHex = colorToHexRgb(MaterialTheme.colorScheme.onSurface)
  val safeFontSize = fontSize.takeIf { it.isFinite() && it > 0f } ?: 16f
  val id = remember { UUID.randomUUID().toString() }
  var visible by remember { mutableStateOf(false) }
  var height by remember { mutableStateOf(48f) }
  var webFailed by remember(source) { mutableStateOf(false) }

  LaunchedEffect(enabled, visible, webFailed) {
    if (enabled && visible && !webFailed) MathWebBudget.request(id) else MathWebBudget.release(id)
  }
  DisposableEffect(id) { onDispose { MathWebBudget.release(id) } }
  val active = enabled && !webFailed && id in MathWebBudget.active

  Column(modifier = modifier.onGloballyPositioned { coordinates ->
    if (!coordinates.isAttached) return@onGloballyPositioned
    val bounds = coordinates.boundsInWindow()
    visible = bounds.bottom > 0 && bounds.top < window.height && bounds.width > 0
  }) {
    if (!enabled) {
      if (fallbackContent != null) fallbackContent()
      else Text(source, modifier = Modifier.fillMaxWidth())
    } else if (webFailed || !active) {
      if (fallbackContent != null) {
        fallbackContent()
      } else {
        val fallbackText = remember(source) { SimpleNativeMath.readableFallback(source) }
        Text(fallbackText, modifier = Modifier.fillMaxWidth(), style = MaterialTheme.typography.bodyLarge)
      }
    } else {
      AndroidView(modifier = Modifier.fillMaxWidth().height(height.dp).testTag("markdown-math"),
        factory = { androidContext ->
          val loader = WebViewAssetLoader.Builder().addPathHandler("/assets/math/", object : WebViewAssetLoader.PathHandler {
            override fun handle(path: String): WebResourceResponse? {
              val mime = MathMarkdownSyntax.allowedAssetMime(path) ?: return null
              val encoding = if (mime.startsWith("font/")) null else "UTF-8"
              return runCatching { WebResourceResponse(mime, encoding, androidContext.assets.open("math/$path")) }.getOrNull()
            }
          }).build()
          runCatching {
            ChatNestedScrollWebView(androidContext, allowInternalVerticalScroll = false).apply {
              setBackgroundColor(android.graphics.Color.TRANSPARENT)
              settings.javaScriptEnabled = true
              settings.domStorageEnabled = false
              settings.allowContentAccess = false
              settings.allowFileAccess = false
              settings.setSupportMultipleWindows(false)
              isVerticalScrollBarEnabled = false
              addJavascriptInterface(MathBridge { message ->
                post {
                  if (message.length > 262_144) return@post
                  val data = runCatching { JSONObject(message) }.getOrNull() ?: return@post
                  val current = tag as? JSONObject ?: return@post
                  if (data.optInt("revision", -1) != current.optInt("revision")) return@post
                  if (data.has("href")) {
                    val href = data.optString("href")
                    if (externalMessageLink(href) || messageLinkTarget(href) != null) latestLink?.invoke(href)
                  } else {
                    val measured = data.optDouble("height", 48.0)
                    if (measured.isFinite()) height = measured.toFloat().coerceIn(24f, 8192f)
                  }
                }
              }, "XopcMathBridge")
              webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true
                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                  webFailed = true
                  return true
                }
                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                  if (request.isForMainFrame) webFailed = true
                }
                override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
                  if (request.isForMainFrame && errorResponse.statusCode >= 400) webFailed = true
                }
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
                  loader.shouldInterceptRequest(request.url) ?: WebResourceResponse("text/plain", "UTF-8", 403,
                    "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))
                override fun onPageFinished(view: WebView, url: String) {
                  val payload = view.tag as? JSONObject ?: return
                  view.evaluateJavascript("window.xopcMath?.update(${payload});", null)
                }
              }
              loadUrl("https://appassets.androidplatform.net/assets/math/index.html")
            }
          }.getOrElse {
            webFailed = true
            android.view.View(androidContext)
          }
        },
        update = { rawView ->
          val view = rawView as? WebView ?: return@AndroidView
          view.setOnLongClickListener { !selectable }
          view.isLongClickable = selectable
          val previous = view.tag as? JSONObject
          val scaledFontSize = (safeFontSize * density.fontScale).takeIf { it.isFinite() && it > 0f } ?: 16f
          val next = JSONObject().put("markdown", source).put("streaming", streaming).put("dark", dark)
            .put("fontSize", scaledFontSize.toDouble()).put("color", textColorHex)
          if (previous == null || previous.optString("markdown") != source || previous.optBoolean("streaming") != streaming ||
            previous.optBoolean("dark") != dark || previous.optString("color") != textColorHex ||
            previous.optDouble("fontSize") != next.optDouble("fontSize")) {
            next.put("revision", (previous?.optInt("revision") ?: 0) + 1)
            view.tag = next
            // JSONObject encodes strings as data; no source interpolation or Gateway credentials.
            view.evaluateJavascript("window.xopcMath?.update(${next});", null)
          }
        },
        onRelease = { rawView ->
          val view = rawView as? WebView ?: return@AndroidView
          view.removeJavascriptInterface("XopcMathBridge")
          view.stopLoading()
          view.loadUrl("about:blank")
          view.destroy()
        })
    }
    if (display) TextButton(onClick = {
      if (onCopy != null) onCopy(source) else context.getSystemService(ClipboardManager::class.java)
        ?.setPrimaryClip(ClipData.newPlainText("LaTeX", source))
    }) { Text(stringResource(R.string.markdown_copy_formula)) }
  }
}
