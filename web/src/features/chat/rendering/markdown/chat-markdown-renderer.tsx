import { LongHistoryTail } from '../../messages/measuring-chat-tail';
import { HistoryMarkdown, splitHistory } from './history-markdown';
import { longLiteral } from './long-markdown';
import { createMathBudget } from './math-budget';
import { createDuplicateImageLinkTracker, isGenericImageLinkLabel } from './duplicate-image-links';
import { performanceDiagnosticsEnabled } from '@/lib/performance/diagnostics';
import { remarkXopcMath, mathRanges } from '@xopcai/markdown-math/remark';
import { rehypeXopcMath } from '@xopcai/markdown-math/rehype';
import { cjk } from '@streamdown/cjk';
import type { Element } from 'hast';
import { createContext, createElement, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ComponentPropsWithoutRef, type JSX, type ReactNode } from 'react';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import { Block, Streamdown, defaultRemarkPlugins, defaultUrlTransform, useIsCodeFenceIncomplete, type BlockProps, type Components } from 'streamdown';

import { ImageLightboxProvider, useImageLightbox } from '@/components/ui/image-lightbox';
import type { MarkdownViewProps } from '@/components/markdown/markdown-view';
import { parseWorkspaceFileLinkTarget, type WorkspaceFileLinkTarget } from '@/components/markdown/internal-links';
import { recordStreamingParse, recordStreamingShape } from '@/components/markdown/streaming-render-metrics';
import { messages } from '@/i18n/messages';
import { resolveAppLink, withAppLinkLabel } from '@/lib/app-link';
import { isElectronPrimaryModClick } from '@/lib/electron-env';
import { AutomationRunLinkContext } from '../../product-delivery/automation-run-link-context';
import { useAppLinkOpener } from '@/lib/use-app-link-opener';
import { useLocaleStore } from '@/stores/locale-store';
import '@/components/markdown/markdown.css';
import 'katex/dist/katex.min.css';

import { ChatImageThumbnail } from '../../messages/chat-image-thumbnail';
import { recordResponseVisible, responseVisibilityPending } from '../../messages/response-latency';
import { PartErrorBoundary } from '../part-error-boundary';
import { createChatBlockParser } from './chat-math-blocks';
import { MathElement } from '@/components/markdown/math-element';
import { ChatCodeBlock } from './chat-code-block';
import { ChatLogBlock } from './chat-log-block';
import { ChatChartBlock } from './chat-chart-block';
import { parseGatewayChatImageSource } from './chat-media-image';
import { isChartFenceClosed } from './chart-fence';
import { rehypeChatFileMentions, rehypeChatFragments, rehypeChatImageGroups, rehypeChatLinks, remarkChatContent } from './chat-markdown-plugins';
import { ChatMarkdownImageStack } from './chat-markdown-image-stack';
import { ChatTable, ChatTableCell, ChatTableCode } from './chat-table';
import { createRevealPlugin, REVEAL_DURATION_MS, RevealBudgetContext, RevealLedgerContext, RevealSpan, type RevealLedger } from './chat-text-reveal';

type Environment = {
  openLink: (href: string) => void; linkError: string | null;
  streaming: boolean; initialBlocks: number; mathRemaining: number[]; metricsKey?: string;
  trackImageLink: ReturnType<typeof createDuplicateImageLinkTracker>;
  copy: boolean; renderMermaid: boolean; mermaidActions: boolean;
  openFile?: (target: WorkspaceFileLinkTarget) => void;
  openFileExternal?: (target: WorkspaceFileLinkTarget) => void;
  loadImage?: (target: WorkspaceFileLinkTarget) => Promise<Blob>;
  loadMediaImage?: (source: string) => Promise<Blob>;
};
const EnvironmentContext = createContext<Environment | null>(null);
const BlockSourceContext = createContext('');

function ChatLink({ node, href = '', children, className, ...props }: ComponentProps<'a'> & { node?: Element }) {
  const environment = useContext(EnvironmentContext)!;
  const runBindings = useContext(AutomationRunLinkContext);
  const { openImage } = useImageLightbox();
  const language = useLocaleStore(s => s.language);
  const labels = messages(language).chat.contentLinks;
  const fragment = href.startsWith('#') && !href.startsWith('#/');
  const text = node ? textIn(node).trim() : typeof children === 'string' ? children.trim() : '';
  let intent = withAppLinkLabel(resolveAppLink(href), text);
  if (intent.kind === 'internal-route' && (intent.route.startsWith('/automations?') || intent.route.startsWith('/tasks/automations?'))) {
    const url = new URL(intent.route, 'https://xopc.local');
    const runId = runBindings.get(url.searchParams.get('automation') ?? '');
    if (url.searchParams.get('view') === 'run' && !url.searchParams.has('run') && runId) {
      url.searchParams.set('run', runId);
      intent = { kind: 'internal-route', route: `${url.pathname}${url.search}` };
    }
  }
  const mediaSource = !href.startsWith('#') && intent.kind !== 'internal-route' && environment.openFile
    ? parseGatewayChatImageSource(href)
    : null;
  const target = !href.startsWith('#') && intent.kind !== 'internal-route' && environment.openFile
    ? parseWorkspaceFileLinkTarget(href) ?? (mediaSource ? { path: mediaSource, kind: 'absolute' as const } : null)
    : null;
  if (!fragment && !target && intent.kind === 'blocked') return <>{children}</>;
  const internalRoute = intent.kind === 'internal-route' ? intent.route : undefined;
  const internal = Boolean(internalRoute);
  const destination = internalRoute ? internalRoute.slice(1).split(/[/?#]/, 1)[0] : '';
  const label = (labels.destinations as Record<string, string>)[destination] ?? labels.open;
  const visibleLabel = internal && /^(?:xopc:\/\/|#\/|Open(?: in xopc)?$|打开$)/i.test(text) ? label : children;
  const effectiveHref = internalRoute ? `#${internalRoute}` : href;
  return <a {...props} ref={isGenericImageLinkLabel(text) ? environment.trackImageLink : undefined} href={effectiveHref} target={internal || target || fragment ? undefined : '_blank'} rel="noopener noreferrer"
    className={[className, target ? 'markdown-file-link' : ''].filter(Boolean).join(' ') || undefined}
    data-xopc-link-kind={fragment ? 'document-fragment' : target ? undefined : intent.kind}
    data-xopc-file-path={target?.path} data-xopc-file-kind={target?.kind} data-xopc-line={target?.line}
    title={environment.linkError === effectiveHref ? labels.failed : props.title || (internal ? label : undefined)}
    onClick={event => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (isElectronPrimaryModClick(event)) {
        if (target && environment.openFileExternal) {
          event.preventDefault();
          environment.openFileExternal(target);
          return;
        }
        if (!fragment && !target && intent.kind === 'external-http') {
          event.preventDefault();
          environment.openLink(effectiveHref);
          return;
        }
        return;
      }
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (fragment) {
        const root = event.currentTarget.closest('.markdown-render-boundary');
        const id = href.slice(1);
        let decodedId = id;
        try { decodedId = decodeURIComponent(id); } catch { /* Literal IDs can contain percent signs. */ }
        const elements = Array.from(root?.querySelectorAll<HTMLElement>('[id]') ?? []);
        const destination = elements.find(element => element.id === id) ?? elements.find(element => element.id === decodedId);
        if (!destination) return;
        destination.closest('[data-chat-scroll-viewport]')?.dispatchEvent(new Event('chat-scroll-reading'));
        destination.scrollIntoView({ block: 'nearest', behavior: 'auto' });
        if (!destination.hasAttribute('tabindex')) destination.setAttribute('tabindex', '-1');
        destination.focus({ preventScroll: true });
        return;
      }
      const matchingImage = Array.from(event.currentTarget.closest('.markdown-render-boundary')?.querySelectorAll<HTMLImageElement>('img[data-chat-image-source]') ?? [])
        .find(image => image.dataset.chatImageSource === href && image.getAttribute('src'));
      if (matchingImage?.src && !/下载|download/i.test(text)) { openImage(matchingImage.src, matchingImage.alt); return; }
      if (target) { environment.openFile?.(target); return; }
      environment.openLink(effectiveHref);
    }}>{visibleLabel}</a>;
}

function ChatImage({ node: _node, src = '', alt, ...props }: ComponentProps<'img'> & { node?: Element }) {
  const environment = useContext(EnvironmentContext)!;
  const mediaSource = parseGatewayChatImageSource(src);
  const target = mediaSource ? null : parseWorkspaceFileLinkTarget(src);
  const path = target?.path;
  const line = target?.line;
  const kind = target?.kind;
  const load = useCallback(() => {
    if (mediaSource) {
      if (!environment.loadMediaImage) return Promise.reject(new Error('Image unavailable'));
      return environment.loadMediaImage(mediaSource);
    }
    if (!path || !kind || !environment.loadImage) return Promise.reject(new Error('Image unavailable'));
    return environment.loadImage({ path, line, kind });
  }, [environment.loadMediaImage, environment.loadImage, mediaSource, path, line, kind]);
  return <ChatImageThumbnail {...props} source={src} alt={alt} load={mediaSource || target ? load : undefined} />;
}

function ChatParagraph({ node, ...props }: ComponentProps<'p'> & { node?: Element }) {
  const mediaOnly = node?.children.some(child => child.type === 'element') && node.children.every(child =>
    child.type === 'text' ? !child.value.trim() : child.type === 'element' && (child.tagName === 'img' ||
      (child.tagName === 'a' && child.children.every(item => item.type === 'element' && item.tagName === 'img'))));
  return <p {...props} data-chat-media={mediaOnly || undefined} />;
}

function textIn(node: Element): string {
  return node.children.map(child => child.type === 'text' ? child.value : child.type === 'element' ? textIn(child) : '').join('');
}

function ChatPre({ node }: ComponentProps<'pre'> & { node?: Element }) {
  const environment = useContext(EnvironmentContext)!;
  const blockSource = useContext(BlockSourceContext);
  const incomplete = useIsCodeFenceIncomplete();
  const child = node?.children.find((n): n is Element => n.type === 'element' && n.tagName === 'code');
  const language = String(child?.properties.className ?? '').match(/language-([^,\s]+)/)?.[1] ?? '';
  const code = child ? textIn(child).replace(/\n$/, '') : '';
  if (language === 'chart') return <ChatChartBlock source={code}
    incomplete={incomplete || !isChartFenceClosed(blockSource, node?.position?.start.line, node?.position?.end.line)}
    streaming={environment.streaming} copy={environment.copy} />;
  return <ChatCodeBlock code={code} language={language}
    incomplete={incomplete} renderMermaid={environment.renderMermaid} actions={environment.mermaidActions} copy={environment.copy} />;
}

function MathSpan(props: ComponentProps<'span'> & { node?: Element }) {
  return (props.node?.properties.dataXopcMath ?? props.node?.properties['data-xopc-math']) ? <MathElement {...props} /> : <RevealSpan {...props} />;
}
function MathDiv(props: ComponentProps<'div'> & { node?: Element }) {
  const environment = useContext(EnvironmentContext);
  if (props.node && (props.node.properties.dataChatImageStack ?? props.node.properties['data-chat-image-stack'])) {
    return (
      <ChatMarkdownImageStack
        node={props.node}
        loadImage={environment?.loadImage}
        loadMediaImage={environment?.loadMediaImage}
      />
    );
  }
  return (props.node?.properties.dataXopcMath ?? props.node?.properties['data-xopc-math']) ? <MathElement {...props} display /> : <div {...Object.fromEntries(Object.entries(props).filter(([key]) => key !== 'node'))} />;
}

function ChatTh(props: ComponentPropsWithoutRef<'th'> & { node?: Element }) {
  return <ChatTableCell tag="th" {...props} />;
}

function ChatTd(props: ComponentPropsWithoutRef<'td'> & { node?: Element }) {
  return <ChatTableCell tag="td" {...props} />;
}

const passthrough = <T extends keyof JSX.IntrinsicElements>(tag: T) => {
  return function MarkdownElement({ node: _node, ...props }: ComponentPropsWithoutRef<T> & { node?: Element }) {
    return createElement(tag, props);
  };
};
const components: Components = {
  a: ChatLink, img: ChatImage, pre: ChatPre, span: MathSpan, div: MathDiv,
  p: ChatParagraph, h1: passthrough('h1'), h2: passthrough('h2'), h3: passthrough('h3'), h4: passthrough('h4'),
  h5: passthrough('h5'), h6: passthrough('h6'), ul: passthrough('ul'), ol: passthrough('ol'), li: passthrough('li'),
  strong: passthrough('strong'), em: passthrough('em'), blockquote: passthrough('blockquote'),
  code: ChatTableCode, table: ChatTable, thead: passthrough('thead'), tbody: passthrough('tbody'),
  tr: passthrough('tr'), th: ChatTh, td: ChatTd, hr: passthrough('hr'),
};
const schema = { ...defaultSchema, attributes: { ...defaultSchema.attributes,
  code: [...(defaultSchema.attributes?.code ?? []), ['className', /^language-/, 'math-inline', 'math-display'], 'data-xopc-math-source'],
} };
const baseRehype = [rehypeChatLinks, [rehypeSanitize, schema], rehypeChatImageGroups] as NonNullable<BlockProps['rehypePlugins']>;
const baseRehypeWithWorkspace = [rehypeChatLinks, [rehypeSanitize, schema], rehypeChatFileMentions, rehypeChatImageGroups] as NonNullable<BlockProps['rehypePlugins']>;
type RemarkPluggable = NonNullable<BlockProps['remarkPlugins']>[number];

function disableSingleTilde(plugin: RemarkPluggable): RemarkPluggable {
  if (Array.isArray(plugin)) {
    const [fn, options, ...rest] = plugin;
    return [
      fn,
      { ...(typeof options === 'object' && options !== null ? options : {}), singleTilde: false },
      ...rest,
    ] as RemarkPluggable;
  }
  return [plugin, { singleTilde: false }] as RemarkPluggable;
}

const BASE_REMARK_PLUGINS = Object.entries(defaultRemarkPlugins).map(([key, plugin]) =>
  key === 'gfm' ? disableSingleTilde(plugin) : plugin,
);
const chatCjkRemarkPluginsAfter = cjk.remarkPluginsAfter.map(plugin => disableSingleTilde(plugin));
const chatCjk = {
  ...cjk,
  remarkPluginsAfter: chatCjkRemarkPluginsAfter,
  remarkPlugins: [...cjk.remarkPluginsBefore, ...chatCjkRemarkPluginsAfter],
};
const REMEND_OPTIONS = { singleTilde: false };
const REMARK_PLUGINS_DEFAULT = [...BASE_REMARK_PLUGINS, [remarkChatContent, { breaks: false }]] as NonNullable<BlockProps['remarkPlugins']>;
const REMARK_PLUGINS_BREAKS = [...BASE_REMARK_PLUGINS, [remarkChatContent, { breaks: true }]] as NonNullable<BlockProps['remarkPlugins']>;
const STATIC_PLUGINS_PLAIN = {};
const STATIC_PLUGINS_NO_MATH = { cjk: chatCjk };
const STATIC_PLUGINS_WITH_MATH = {
  cjk: chatCjk,
  math: {
    name: 'katex' as const,
    type: 'math' as const,
    remarkPlugin: remarkXopcMath,
    rehypePlugin: [rehypeXopcMath, { streaming: false }] as NonNullable<BlockProps['rehypePlugins']>[number],
  },
};
const STATIC_PLUGINS_MATH_NO_CJK = {
  math: STATIC_PLUGINS_WITH_MATH.math,
};
const STREAMING_PLUGINS_WITH_MATH = {
  cjk: chatCjk,
  math: {
    name: 'katex' as const,
    type: 'math' as const,
    remarkPlugin: remarkXopcMath,
    rehypePlugin: [rehypeXopcMath, { streaming: true }] as NonNullable<BlockProps['rehypePlugins']>[number],
  },
};
const FRAGMENT_CANDIDATE_RE = /\[\^|\buser-content-|\bid\s*=|\]\(#/i;
const MATH_CANDIDATE_RE = /\$|\\\(|\\\[|```[ \t]*math\b|~~~[ \t]*math\b/i;
const CJK_CANDIDATE_RE = /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const PLAIN_SINGLE_PARAGRAPH_RE = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ，。！？；：、（）「」《》…—]*$/u;

// Reuse the block lexer only for unambiguous literal text and closed fences.
// Inline syntax, loose lists, links and extensions still use the complete pipeline.
const PROSE_LINE = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ，。！？；：、（）「」《》…—.,:;!?'"“”‘’()–-]*$/u;
function isProse(text: string) {
  return PROSE_LINE.test(text) && !/\.(?! |$)|^\d+[.)] | $/.test(text);
}

function literalTail({ tail, parts }: NonNullable<ReturnType<typeof splitHistory>>) {
  const children: ReactNode[] = [];
  for (const block of tail) {
    if (block.type === 'space') continue;
    if (children.length) children.push('\n');
    const key = children.length;
    if (block.type === 'list') {
      if (!block.ordered || block.loose || block.start !== 1) return;
      const items: ReactNode[] = [];
      for (const [i, item] of block.items.entries()) {
        if (!isProse(item.text) || item.raw.trimEnd() !== (i + 1) + '. ' + item.text) return;
        items.push('\n', <li key={i}>{item.text}</li>);
      }
      children.push(<ol key={key}>{items}{'\n'}</ol>);
      continue;
    }
    if (block.type === 'code') {
      const { lang, text, raw } = block;
      if (!lang || !/^[a-zA-Z0-9_+-]+$/.test(lang) || /^(chart|math|mermaid)$/i.test(lang)
        || /\0|```/.test(text) || raw.trimEnd() !== '```' + lang + '\n' + text + '\n```') return;
      children.push(<LiteralCode key={key} code={text} language={lang} />);
      continue;
    }
    const heading = block.type === 'heading';
    if (!heading && block.type !== 'paragraph') return;
    const text = block.text;
    if (!isProse(text)
      || block.raw.trimEnd() !== (heading ? '## ' : '') + text) return;
    children.push(heading ? <h2 key={key}>{text}</h2> : <p key={key}>{text}</p>);
  }
  if (parts.length === 1) return children;
  return <div key={parts.length - 1} className="space-y-4 whitespace-normal [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 markdown-stream-block">{children}</div>;
}

function LiteralCode({ code, language }: { code: string; language: string }) {
  const { copy } = useContext(EnvironmentContext)!;
  return <ChatCodeBlock code={code} language={language} incomplete={false} renderMermaid={false} actions={false} copy={copy} />;
}

const STATIC_NOOP_BLOCKS = () => [] as string[];

const wholeDocument = (markdown: string) => /^\s{0,3}\[[^\]]+\]:|\[[^\]]+\]\[[^\]]*\]|\[\^/m.test(markdown);


const ChatBlock = memo(function ChatBlock(props: BlockProps) {
  const blockId = useId();
  const environment = useContext(EnvironmentContext)!;
  const host = useRef<HTMLDivElement>(null);
  const budget = useContext(RevealBudgetContext)!;
  const [ledger] = useState<RevealLedger>(() => ({ length: 0, starts: new Map() }));
  const previous = useRef('');
  const mounted = useRef(false);
  const [settledRevision, refresh] = useState(0);
  const initial = !mounted.current && props.index < environment.initialBlocks;
  // Remend adds closing delimiters to an unfinished block; those closers are not source edits.
  const previousPrefix = previous.current.trimEnd().replace(/[*_~`]+$/, '');
  const replacing = mounted.current && !props.content.startsWith(previousPrefix);
  // Let in-flight fades finish when the transport marks the response complete.
  const animate = (environment.streaming || ledger.starts.size > 0) && !wholeDocument(props.content) && !replacing;
  const revealPlugin = useMemo(
    () => (animate ? createRevealPlugin(ledger, animate, initial, budget, blockId) : null),
    [ledger, animate, initial, settledRevision, budget, blockId],
  );
  const remaining = environment.mathRemaining[props.index] ?? 256;
  const rehypePlugins = useMemo(() => {
    const base = (props.rehypePlugins ?? []).map(plugin => Array.isArray(plugin) && plugin[0] === rehypeXopcMath
      ? [rehypeXopcMath, { streaming: environment.streaming, maxCount: remaining }] : plugin);
    return (revealPlugin ? [...base, revealPlugin] : base) as NonNullable<BlockProps['rehypePlugins']>;
  }, [props.rehypePlugins, revealPlugin, environment.streaming, remaining]);
  const startedAt = performance.now();

  useLayoutEffect(() => {
    if (environment.metricsKey) recordStreamingParse(environment.metricsKey, performance.now() - startedAt);
    if (animate || ledger.starts.size > 0) {
      ledger.length = Number(host.current?.querySelector('[data-xopc-watermark]')?.getAttribute('data-xopc-watermark') ?? 0);
    }
    if (replacing) ledger.starts.clear();
    previous.current = props.content;
    mounted.current = true;
    for (const [id, at] of ledger.starts) if (performance.now() - at >= REVEAL_DURATION_MS) ledger.starts.delete(id);
  }, [props.content, environment.metricsKey, ledger, replacing, animate]);

  useEffect(() => {
    if (!animate && ledger.starts.size === 0) return;
    const settle = () => {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && host.current?.contains(selection.anchorNode)) return;
      if (host.current?.querySelector('[data-xopc-segment]')) { ledger.starts.clear(); refresh(n => n + 1); }
    };
    const timer = window.setTimeout(settle, REVEAL_DURATION_MS + 50);
    document.addEventListener('selectionchange', settle);
    return () => { window.clearTimeout(timer); document.removeEventListener('selectionchange', settle); };
  }, [props.content, ledger, animate]);

  return <div ref={host} className="markdown-stream-block">
    <PartErrorBoundary content={props.content}>
      <BlockSourceContext.Provider value={props.content}><RevealLedgerContext.Provider value={ledger}><Block {...props} shouldParseIncompleteMarkdown={props.shouldParseIncompleteMarkdown && mathRanges(props.content).length === 0} rehypePlugins={rehypePlugins} /></RevealLedgerContext.Provider></BlockSourceContext.Provider>
    </PartErrorBoundary>
  </div>;
});

export const ChatMarkdownRenderer = memo(function ChatMarkdownRenderer({
  content, compact = false, breaks = false, className, codeCopy = true,
  onWorkspaceFileOpen, onWorkspaceFileOpenExternal, onWorkspaceImageLoad, onMediaImageLoad, renderMermaid = true, mermaidActions = false,
  streamingMetricsKey, responseRunId, streaming = false,
}: MarkdownViewProps & { streaming?: boolean; responseRunId?: string }) {
  const id = useId();
  const host = useRef<HTMLDivElement>(null);
  const openAppLink = useAppLinkOpener();
  const locale = useLocaleStore(s => s.language);
  const [linkError, setLinkError] = useState<string | null>(null);
  const linkGeneration = useRef(0);
  const activeLink = useRef<string | null>(null);
  const openLink = useCallback((href: string) => {
    const generation = ++linkGeneration.current;
    activeLink.current = href;
    setLinkError(null);
    void openAppLink(href).then(result => {
      if (generation === linkGeneration.current) {
        if (result.ok) activeLink.current = null;
        setLinkError(result.ok ? null : href);
      }
    }).catch(() => { if (generation === linkGeneration.current) setLinkError(href); });
  }, [openAppLink]);
  useEffect(() => () => { linkGeneration.current++; }, []);
  useEffect(() => {
    const href = activeLink.current;
    if (!href || Array.from(host.current?.querySelectorAll('a[href]') ?? []).some(anchor => anchor.getAttribute('href') === href)) return;
    activeLink.current = null;
    linkGeneration.current++;
    setLinkError(null);
  }, [content]);
  const [budget] = useState(() => new Set<Animation>());
  const [mode] = useState<'streaming' | 'static'>(() => streaming || !content ? 'streaming' : 'static');
  const [chatBlocks] = useState(createChatBlockParser);
  const [forceMarkdownFor, setForceMarkdownFor] = useState<string | null>(null);
  const bypassLogFallback = !streaming && forceMarkdownFor === content;
  const literal = useMemo(() => {
    const long = longLiteral(content);
    if (long && !(long.kind === 'log' && bypassLogFallback)) return long;
    if (mode === 'static' && !streaming && content.length > 0 && PLAIN_SINGLE_PARAGRAPH_RE.test(content)) {
      return { kind: 'paragraph' as const, text: content };
    }
    return null;
  }, [bypassLogFallback, content, mode, streaming]);
  const longTail = useContext(LongHistoryTail);
  const [initialDocument] = useState(() => {
    if (!longTail || literal || mode !== 'static') return;
    // English prose occupies fewer lines per character than CJK text.
    const split = splitHistory(content, CJK_CANDIDATE_RE.test(content.slice(-900)) ? 900 : 2600);
    if (!split) return;
    const tail = literalTail(split);
    if (split.parts.length === 1 && !tail) return;
    return { content, parts: split.parts, tail };
  });
  const [initialBlocks] = useState(() => mode === 'streaming' && !literal ? chatBlocks(content).length : 0);
  const hasMath = !literal && (mode === 'streaming' || MATH_CANDIDATE_RE.test(content));
  const hasCjk = !literal && (mode === 'streaming' || CJK_CANDIDATE_RE.test(content));
  const plugins = streaming
    ? STREAMING_PLUGINS_WITH_MATH
    : hasMath
      ? (hasCjk ? STATIC_PLUGINS_WITH_MATH : STATIC_PLUGINS_MATH_NO_CJK)
      : (hasCjk ? STATIC_PLUGINS_NO_MATH : STATIC_PLUGINS_PLAIN);
  const [mathBudget] = useState(createMathBudget);
  const [trackImageLink] = useState(createDuplicateImageLinkTracker);
  const mathRemaining = useMemo(() => mathBudget(literal || mode === 'static' ? [] : chatBlocks(content)),
    [content, chatBlocks, mathBudget, literal, mode]);
  const environment = useMemo<Environment>(() => ({ openLink, linkError, streaming, initialBlocks, mathRemaining, metricsKey: streamingMetricsKey,
    trackImageLink, copy: codeCopy, renderMermaid, mermaidActions, openFile: onWorkspaceFileOpen, openFileExternal: onWorkspaceFileOpenExternal, loadImage: onWorkspaceImageLoad, loadMediaImage: onMediaImageLoad,
  }), [openLink, linkError, streaming, initialBlocks, mathRemaining, streamingMetricsKey, trackImageLink, codeCopy, renderMermaid, mermaidActions, onWorkspaceFileOpen, onWorkspaceFileOpenExternal, onWorkspaceImageLoad, onMediaImageLoad]);
  const remarkPlugins = breaks ? REMARK_PLUGINS_BREAKS : REMARK_PLUGINS_DEFAULT;
  const needsFragmentScoping = !literal && FRAGMENT_CANDIDATE_RE.test(content);
  const hasWorkspaceFileOpen = Boolean(onWorkspaceFileOpen);
  const rehypePlugins = useMemo(() => {
    const shared = hasWorkspaceFileOpen ? baseRehypeWithWorkspace : baseRehype;
    if (!needsFragmentScoping) return shared;
    return [...shared, [rehypeChatFragments, { prefix: `xopc-markdown-${id}` }]] as NonNullable<BlockProps['rehypePlugins']>;
  }, [id, hasWorkspaceFileOpen, needsFragmentScoping]);
  useLayoutEffect(() => {
    if (!performanceDiagnosticsEnabled || !responseRunId || !content.trim()) return;
    const frame = requestAnimationFrame(() => {
      if (responseVisibilityPending(responseRunId)) {
        // Opening Markdown syntax can commit without producing visible text.
        const element = host.current;
        if (!element?.getClientRects().length || !element.innerText?.trim()) return;
      }
      recordResponseVisible(responseRunId, content);
    });
    return () => cancelAnimationFrame(frame);
  }, [content, responseRunId, streaming]);
  useLayoutEffect(() => {
    if (!performanceDiagnosticsEnabled || !streamingMetricsKey) return;
    const blocks = host.current?.querySelectorAll('.markdown-stream-block');
    recordStreamingShape(streamingMetricsKey, Math.max(0, (blocks?.length ?? 0) - 1), blocks?.item((blocks.length ?? 1) - 1)?.textContent?.length ?? 0);
  }, [content, streamingMetricsKey]);
  const markdownClass = ['markdown-body xopc-chat-markdown', compact ? 'markdown-compact' : '',
          breaks ? 'markdown-breaks' : '', onWorkspaceFileOpen ? 'markdown-workspace-links' : '', className].filter(Boolean).join(' ');
  const renderMarkdown = (source: string, classes: string, key?: number) => (
    <Streamdown key={key} className={classes}
          mode={mode} isAnimating={streaming} animated={false} parseIncompleteMarkdown={streaming} remend={REMEND_OPTIONS}
          components={components} plugins={plugins} controls={false} BlockComponent={ChatBlock}
          parseMarkdownIntoBlocksFn={mode === 'static' ? STATIC_NOOP_BLOCKS : chatBlocks} remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins}
          urlTransform={defaultUrlTransform}>
          {source}
        </Streamdown>
  );
  return <ImageLightboxProvider interactive closeLabel={messages(locale).chat.attachmentPreviewClose}><EnvironmentContext.Provider value={environment}><BlockSourceContext.Provider value={content}><RevealBudgetContext.Provider value={budget}>
    <div ref={host} className="markdown-render-boundary" data-chat-markdown={id}>
      <PartErrorBoundary content={content}>
        {literal ? <div className={markdownClass}>
          {literal.kind === 'paragraph' ? <p>{literal.text}</p>
            : literal.kind === 'log' ? (
              <ChatLogBlock
                text={literal.text}
                lineCount={literal.lineCount}
                streaming={streaming}
                copy={codeCopy}
                allowMarkdownFallback={!literal.forced}
                onRenderAsMarkdown={() => setForceMarkdownFor(content)}
              />
            ) : <ChatCodeBlock code={literal.text} language={literal.language} incomplete={literal.incomplete}
                renderMermaid={false} actions={false} copy={codeCopy} />}
        </div> : initialDocument && initialDocument.content === content && !streaming
          ? initialDocument.parts.length === 1
            ? <div className={markdownClass}>{initialDocument.tail}</div>
            : <HistoryMarkdown className={markdownClass} sections={initialDocument.parts.map((part, index) =>
              index === initialDocument.parts.length - 1 && initialDocument.tail
                ? initialDocument.tail : renderMarkdown(part, 'markdown-stream-block', index))} />
          : renderMarkdown(content, markdownClass)}
      </PartErrorBoundary>
      {linkError ? <p role="alert" className="mt-2 text-sm text-danger">{messages(locale).chat.contentLinks.failed}</p> : null}
    </div>
  </RevealBudgetContext.Provider></BlockSourceContext.Provider></EnvironmentContext.Provider></ImageLightboxProvider>;
});
