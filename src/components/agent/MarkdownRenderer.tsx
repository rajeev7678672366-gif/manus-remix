import React, { useState, useEffect, useRef, useMemo, memo, createContext, useContext } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn } from '@/lib/utils';
import { hasActiveTextSelection } from '@/lib/clipboard';
import { useUltraLiteImage } from '@/hooks/useUltraLiteImage';
import { CodeBlock } from './CodeBlock';
// Three.js (~960KB of vendor code) is only needed when a response actually contains a 3D
// scene block, so it loads on demand instead of with every chat open.
const ThreeSceneViewer = React.lazy(() =>
  import('@/components/three/ThreeSceneViewer').then((module) => ({
    default: module.ThreeSceneViewer,
  }))
);

/**
 * Reserves the same box the viewer occupies while its chunk loads, so a 3D block never
 * causes a layout shift or a visible placeholder card.
 */
function ThreeSceneViewerFrame() {
  return (
    <div
      aria-busy="true"
      data-testid="threejs-studio-pbr-viewer-skeleton"
      className="relative w-full rounded-2xl border border-[#262626] bg-[#080a0f] text-[#f5f5f7] overflow-hidden shadow-2xl select-none my-4 h-[480px] sm:h-[540px]"
    />
  );
}
import { parseProcedural3DSceneCodeFence } from '@/lib/threeSceneSpec';
import {
  EditorialImageMosaic,
  type EditorialMosaicItem,
  StatusBadgeRow,
  TechnicalDiagramBlock,
  isDiagramCodeLanguage,
  parseStatusBadgesFromLine,
} from './PremiumResponseVisuals';
import { normalizeMarkdownForRender } from '@/lib/markdownNormalizer';
import { sanitizeAssistantResponse } from '@/lib/responseSanitizer';
import {
  advanceTypewriterIndex,
  computeTypewriterFrameStep,
  getInitialTypewriterLength,
  getPunctuationPauseMs,
  shouldCompleteTypewriter,
} from '@/lib/typewriterStream';
import { resolveStreamCadenceState, type StreamCadenceState } from '@/lib/springPhysics';

interface MarkdownStreamingContextValue {
  isStreaming: boolean;
  isGeneratingCodeBlock: boolean;
  activeCodeText: string | null;
}

const MarkdownStreamingContext = createContext<MarkdownStreamingContextValue>({
  isStreaming: false,
  isGeneratingCodeBlock: false,
  activeCodeText: null,
});

function normalizeCodeTail(code: string): string {
  return String(code || '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
}

export interface StreamingCodeBlockState {
  isGeneratingCodeBlock: boolean;
  language: string | null;
  lineCount: number;
  openFenceIndex: number;
  openFenceCode: string;
}

/**
 * Detects whether the visible/streamed markdown currently ends inside an unclosed fenced code block
 * (e.g., ```tsx ... while tokens are still streaming), identifying the exact active block.
 */
export function detectStreamingCodeBlockState(
  markdown: string,
  isActiveStream: boolean
): StreamingCodeBlockState {
  if (!isActiveStream || !markdown) {
    return {
      isGeneratingCodeBlock: false,
      language: null,
      lineCount: 0,
      openFenceIndex: -1,
      openFenceCode: '',
    };
  }

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let insideFence = false;
  let fenceChar: '`' | '~' = '`';
  let fenceLength = 3;
  let fenceCount = 0;
  let openFenceIndex = -1;
  let openLanguage: string | null = null;
  let openLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!insideFence) {
      const openMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
      if (openMatch) {
        insideFence = true;
        fenceChar = openMatch[1][0] as '`' | '~';
        fenceLength = openMatch[1].length;
        openFenceIndex = fenceCount;
        fenceCount += 1;
        const info = openMatch[2].trim();
        const langMatch = info.match(/^([a-zA-Z0-9_+#.-]+)/);
        openLanguage = langMatch ? langMatch[1].split(':')[0] : null;
        openLines = [];
      }
    } else {
      const closePattern = new RegExp(`^${fenceChar}{${fenceLength},}\\s*$`);
      if (closePattern.test(trimmed)) {
        insideFence = false;
        openFenceIndex = -1;
        openLanguage = null;
        openLines = [];
      } else {
        openLines.push(line);
      }
    }
  }

  if (!insideFence) {
    return {
      isGeneratingCodeBlock: false,
      language: null,
      lineCount: 0,
      openFenceIndex: -1,
      openFenceCode: '',
    };
  }

  return {
    isGeneratingCodeBlock: true,
    language: openLanguage,
    lineCount: openLines.length,
    openFenceIndex,
    openFenceCode: openLines.join('\n'),
  };
}

const UltraLiteMarkdownImage = memo(function UltraLiteMarkdownImage(
  props: React.ImgHTMLAttributes<HTMLImageElement>
) {
  const { src, alt, className, ...rest } = props;
  const {
    src: resolvedSrc,
    isOptimized,
    isPlaceholder,
    loadFullResolution,
    imgProps,
  } = useUltraLiteImage(typeof src === 'string' ? src : undefined, {
    label: alt || 'Image',
  });

  if (!resolvedSrc) return null;

  return (
    <span className="inline-block max-w-full my-2">
      <img
        {...rest}
        {...imgProps}
        src={resolvedSrc}
        alt={alt || 'Image'}
        referrerPolicy="no-referrer"
        onClick={(e) => {
          if (isOptimized) {
            e.stopPropagation();
            loadFullResolution();
          }
          rest.onClick?.(e);
        }}
        title={isOptimized ? 'Tap to load full-resolution image' : rest.title}
        className={cn(
          'max-w-full h-auto rounded-xl border border-border/60',
          isOptimized && 'cursor-pointer',
          className
        )}
      />
      {isPlaceholder && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            loadFullResolution();
          }}
          className="mt-1 block text-[11px] font-medium text-muted-foreground hover:text-foreground underline cursor-pointer"
        >
          Load full resolution image
        </button>
      )}
    </span>
  );
});

/**
 * Custom `<pre>` renderer for ReactMarkdown: unwraps the outer `<pre>` and renders
 * the full-width ChatGPT-style `<CodeBlock>` with automatic theme detection.
 */
function MarkdownPreBlock({ children }: React.HTMLAttributes<HTMLPreElement>) {
  const streamingCtx = useContext(MarkdownStreamingContext);
  const childArray = React.Children.toArray(children);
  const firstChild = childArray[0] as React.ReactElement<any> | undefined;

  if (firstChild && React.isValidElement(firstChild)) {
    const childProps = (firstChild.props || {}) as Record<string, any>;
    const className = typeof childProps.className === 'string' ? childProps.className : '';
    const rawText = Array.isArray(childProps.children)
      ? childProps.children.join('')
      : String(childProps.children ?? '');
    const meta =
      typeof childProps['data-meta'] === 'string'
        ? childProps['data-meta']
        : typeof childProps.node?.data?.meta === 'string'
          ? childProps.node.data.meta
          : undefined;

    const isThreeSceneFence = /(?:^|\s)language-(?:threejs-scene|3d-scene|three-pbr)\b/i.test(
      className
    );
    if (isThreeSceneFence) {
      const sceneSpec = parseProcedural3DSceneCodeFence(rawText);
      return (
        <React.Suspense fallback={<ThreeSceneViewerFrame />}>
          <ThreeSceneViewer initialSpec={sceneSpec} />
        </React.Suspense>
      );
    }

    const langMatch = className.match(/language-([a-zA-Z0-9_+-]+)/i);
    if (langMatch && isDiagramCodeLanguage(langMatch[1])) {
      return <TechnicalDiagramBlock code={rawText} language={langMatch[1]} />;
    }

    const isThisBlockGenerating =
      streamingCtx.isGeneratingCodeBlock &&
      streamingCtx.activeCodeText !== null &&
      normalizeCodeTail(rawText) === normalizeCodeTail(streamingCtx.activeCodeText);

    return (
      <CodeBlock
        code={rawText}
        className={className}
        meta={meta}
        isStreaming={streamingCtx.isStreaming}
        isGenerating={isThisBlockGenerating}
      />
    );
  }

  const fallbackText = typeof children === 'string' ? children : String(children ?? '');
  const isFallbackGenerating =
    streamingCtx.isGeneratingCodeBlock &&
    streamingCtx.activeCodeText !== null &&
    normalizeCodeTail(fallbackText) === normalizeCodeTail(streamingCtx.activeCodeText);

  return (
    <CodeBlock
      code={fallbackText}
      isStreaming={streamingCtx.isStreaming}
      isGenerating={isFallbackGenerating}
    />
  );
}

/**
 * Custom `<code>` renderer:
 * - When called inline (e.g., `LongMessage.tsx`), renders a clean monospace pill.
 * - When called directly as a block fence fallback, delegates to `<CodeBlock>`.
 */
function MarkdownCodeElement(
  props: React.HTMLAttributes<HTMLElement> & { node?: any }
) {
  const { className, children, node, ...rest } = props;
  const streamingCtx = useContext(MarkdownStreamingContext);
  const text = Array.isArray(children) ? children.join('') : String(children ?? '');
  const isBlockCode =
    Boolean(className && /language-/i.test(className)) || text.includes('\n');

  if (isBlockCode) {
    const isThreeSceneFence = /(?:^|\s)language-(?:threejs-scene|3d-scene|three-pbr)\b/i.test(
      className || ''
    );
    if (isThreeSceneFence) {
      const sceneSpec = parseProcedural3DSceneCodeFence(text);
      return (
        <React.Suspense fallback={<ThreeSceneViewerFrame />}>
          <ThreeSceneViewer initialSpec={sceneSpec} />
        </React.Suspense>
      );
    }
    const langMatch = (className || '').match(/language-([a-zA-Z0-9_+-]+)/i);
    if (langMatch && isDiagramCodeLanguage(langMatch[1])) {
      return <TechnicalDiagramBlock code={text} language={langMatch[1]} />;
    }
    const meta = typeof node?.data?.meta === 'string' ? node.data.meta : undefined;
    const isThisBlockGenerating =
      streamingCtx.isGeneratingCodeBlock &&
      streamingCtx.activeCodeText !== null &&
      normalizeCodeTail(text) === normalizeCodeTail(streamingCtx.activeCodeText);
    return (
      <CodeBlock
        code={text}
        className={className}
        meta={meta}
        isStreaming={streamingCtx.isStreaming}
        isGenerating={isThisBlockGenerating}
      />
    );
  }

  return (
    <code
      className={cn('manus-inline-code-pill', className)}
      {...rest}
    >
      {children}
    </code>
  );
}

function MarkdownTable({
  children,
  node: _node,
  ...props
}: React.TableHTMLAttributes<HTMLTableElement> & { node?: unknown }) {
  return (
    <div
      className="manus-markdown-table-scroll w-full max-w-full min-w-0 overflow-x-auto"
      role="region"
      aria-label="Scrollable table"
      tabIndex={0}
    >
      <table {...props}>{children}</table>
    </div>
  );
}

function extractPlainTextFromReactNode(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractPlainTextFromReactNode).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractPlainTextFromReactNode(node.props?.children);
  }
  return '';
}

function MarkdownParagraph({
  children,
  node,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement> & { node?: any }) {
  // 1. Detect multi-image paragraph (`![a](...) ![b](...)`) and upgrade to EditorialImageMosaic
  const hastChildren: any[] = Array.isArray(node?.children) ? node.children : [];
  if (hastChildren.length >= 2) {
    const imageNodes = hastChildren.filter((c) => c?.type === 'element' && c?.tagName === 'img');
    const hasOnlyImagesAndSpace =
      imageNodes.length >= 2 &&
      hastChildren.every(
        (c) =>
          (c?.type === 'element' && c?.tagName === 'img') ||
          (c?.type === 'text' && !String(c?.value || '').trim())
      );

    if (hasOnlyImagesAndSpace) {
      const mosaicItems: EditorialMosaicItem[] = imageNodes
        .map((imgNode, idx) => {
          const src = String(imgNode?.properties?.src || '').trim();
          const alt = String(imgNode?.properties?.alt || '').trim();
          return {
            id: `md-img-${idx}-${src.slice(-16)}`,
            url: src,
            thumbnailUrl: src,
            title: alt || undefined,
          };
        })
        .filter((item) => Boolean(item.url));

      if (mosaicItems.length >= 2) {
        return <EditorialImageMosaic images={mosaicItems} />;
      }
    }
  }

  // 2. Detect dedicated Visual Status Badge row (e.g. `🟢 CONFIRMED · 🔵 LATEST`)
  const plainText = extractPlainTextFromReactNode(children).trim();
  if (plainText && /[🟢🟡🔵🔴⚪]/u.test(plainText)) {
    const parsedBadges = parseStatusBadgesFromLine(plainText);
    if (parsedBadges && parsedBadges.length > 0) {
      return <StatusBadgeRow badges={parsedBadges} />;
    }
  }

  return <p {...props}>{children}</p>;
}

function MarkdownBlockquote({
  children,
  node: _node,
  className,
  ...props
}: React.BlockquoteHTMLAttributes<HTMLQuoteElement> & { node?: unknown }) {
  const plain = extractPlainTextFromReactNode(children).trim();
  const isGrammarNote = /^Grammar\s*&\s*Hindi\s*:/i.test(plain);

  return (
    <blockquote
      data-callout-type={isGrammarNote ? 'grammar-hindi' : 'editorial'}
      className={cn(
        isGrammarNote
          ? 'manus-callout-grammar not-italic'
          : 'manus-callout-editorial not-italic',
        className
      )}
      {...props}
    >
      {children}
    </blockquote>
  );
}

function MarkdownLink({
  href,
  children,
  node: _node,
  className,
  ...props
}: React.AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) {
  const safeHref = safeMarkdownUrlTransform(href || '');
  const isExternal = /^https?:\/\//i.test(safeHref);
  if (!safeHref) {
    return <span>{children}</span>;
  }
  return (
    <a
      href={safeHref}
      target={isExternal ? '_blank' : undefined}
      rel={isExternal ? 'noopener noreferrer' : undefined}
      className={cn(
        'inline-flex items-baseline gap-0.5 font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground transition-colors',
        className
      )}
      {...props}
    >
      <span>{children}</span>
      {isExternal && (
        <span aria-hidden="true" className="text-[11px] opacity-65 select-none">
          ↗
        </span>
      )}
    </a>
  );
}

const MARKDOWN_COMPONENTS = {
  img: UltraLiteMarkdownImage,
  pre: MarkdownPreBlock,
  code: MarkdownCodeElement,
  table: MarkdownTable,
  p: MarkdownParagraph,
  blockquote: MarkdownBlockquote,
  a: MarkdownLink,
};

/**
 * Safe URL transform for ReactMarkdown that preserves `data:image/*` URLs for AI-generated images
 * alongside standard web protocols (`http:`, `https:`, `mailto:`, `tel:`, and relative paths),
 * while blocking unsafe schemes (`javascript:`, `vbscript:`, `data:text/html`).
 */
export function safeMarkdownUrlTransform(url: string): string {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (/^data:image\/(?:png|jpe?g|webp|gif|bmp|avif|svg\+xml);(?:base64|utf8),/i.test(raw)) {
    return raw;
  }
  const colonIdx = raw.indexOf(':');
  const slashIdx = raw.indexOf('/');
  const questionIdx = raw.indexOf('?');
  const hashIdx = raw.indexOf('#');

  if (
    colonIdx === -1 ||
    (slashIdx !== -1 && colonIdx > slashIdx) ||
    (questionIdx !== -1 && colonIdx > questionIdx) ||
    (hashIdx !== -1 && colonIdx > hashIdx)
  ) {
    return raw;
  }

  const protocol = raw.slice(0, colonIdx).toLowerCase();
  if (protocol === 'http' || protocol === 'https' || protocol === 'mailto' || protocol === 'tel') {
    return raw;
  }
  return '';
}

/**
 * Ensures typewriter slicing never cuts through the middle of a multi-kilobyte
 * `![alt](data:image/...)` token (which would briefly display raw base64 text).
 */
export function snapVisibleLengthPastDataImages(text: string, targetLength: number): number {
  if (!text || targetLength <= 0 || !text.includes('data:image/')) {
    return targetLength;
  }
  const imgPattern = /!\[[^\]]*\]\(data:image\/[^)]+\)/g;
  let match: RegExpExecArray | null;
  let adjusted = targetLength;
  while ((match = imgPattern.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (adjusted > start && adjusted < end) {
      adjusted = end;
    }
  }
  return Math.min(text.length, adjusted);
}

/**
 * Normalizes fenced code block headers that include a filename on the fence line
 * (e.g. ```tsx LongMessage.tsx or ```tsx title="LongMessage.tsx") into `lang:filename`
 * so ReactMarkdown passes the filename reliably via `className="language-tsx:LongMessage.tsx"`.
 * Skips attaching the filename if the markdown line immediately above the fence already displays it.
 */
export function normalizeFenceFilenames(markdown: string): string {
  if (!markdown || !markdown.includes('```')) return markdown || '';

  const lines = markdown.split('\n');
  let insideFence = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('```')) continue;

    if (!insideFence) {
      insideFence = true;
      const info = trimmed.slice(3).trim();
      if (!info || info.includes(':')) continue;

      // Match e.g. `tsx LongMessage.tsx` or `tsx title="LongMessage.tsx"` or `tsx filename="LongMessage.tsx"`
      const attrMatch = info.match(
        /^([a-zA-Z0-9_+-]+)\s+(?:(?:title|filename|file|name)\s*=\s*["']([^"']+)["']|([a-zA-Z0-9_@.-]+(?:\/[a-zA-Z0-9_@.-]+)*\.[a-zA-Z0-9]{1,10}))/i
      );
      if (attrMatch) {
        const lang = attrMatch[1];
        const file = (attrMatch[2] || attrMatch[3] || '').trim();
        if (file) {
          // Check if the preceding non-empty markdown line already mentions this filename
          let prevNonEmpty = '';
          for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
            if (lines[j].trim()) {
              prevNonEmpty = lines[j].trim();
              break;
            }
          }
          if (!prevNonEmpty.includes(file)) {
            const leadingIndent = lines[i].match(/^\s*/)?.[0] ?? '';
            lines[i] = `${leadingIndent}\`\`\`${lang}:${file}`;
          } else {
            const leadingIndent = lines[i].match(/^\s*/)?.[0] ?? '';
            lines[i] = `${leadingIndent}\`\`\`${lang}`;
          }
        }
      }
    } else {
      insideFence = false;
    }
  }

  return lines.join('\n');
}

export type TypingSequencePhase = 'lead-in' | 'typing' | 'settled';

export interface TypingSequenceState {
  phase: TypingSequencePhase;
  visibleLength: number;
  progress: number;
  isComplete: boolean;
}

/**
 * Pure helper that computes the current typing animation phase and adaptive step progression.
 */
export function computeTypingSequenceState(options: {
  totalLength: number;
  displayedLength: number;
  animateTypewriter: boolean;
  inLeadIn?: boolean;
  isStreaming?: boolean;
  prefersReducedMotion?: boolean;
}): TypingSequenceState {
  const {
    totalLength,
    displayedLength,
    animateTypewriter,
    inLeadIn = false,
    isStreaming = false,
    prefersReducedMotion = false,
  } = options;

  const safeTotal = Math.max(0, totalLength);
  if (prefersReducedMotion || (!animateTypewriter && !isStreaming) || (safeTotal === 0 && !isStreaming)) {
    return {
      phase: 'settled',
      visibleLength: safeTotal,
      progress: 1,
      isComplete: true,
    };
  }

  const clampedDisplayed = Math.max(0, Math.min(displayedLength, safeTotal));
  if (inLeadIn && clampedDisplayed <= 16) {
    return {
      phase: 'lead-in',
      visibleLength: clampedDisplayed,
      progress: safeTotal > 0 ? clampedDisplayed / safeTotal : 0,
      isComplete: false,
    };
  }

  if (clampedDisplayed < safeTotal || isStreaming) {
    return {
      phase: 'typing',
      visibleLength: clampedDisplayed,
      progress: safeTotal > 0 ? clampedDisplayed / safeTotal : 0,
      isComplete: false,
    };
  }

  return {
    phase: 'settled',
    visibleLength: safeTotal,
    progress: 1,
    isComplete: true,
  };
}

interface MarkdownRendererProps {
  content: string;
  className?: string;
  animateTypewriter?: boolean;
  /** True while the assistant message is actively streaming tokens from the server */
  isStreaming?: boolean;
  onTypewriterComplete?: () => void;
  onTypewriterTick?: () => void;
}

export const MarkdownRenderer = memo(function MarkdownRenderer({ 
  content, 
  className, 
  animateTypewriter = false,
  isStreaming = false,
  onTypewriterComplete,
  onTypewriterTick
}: MarkdownRendererProps) {
  // Pre-process content to remove internal chart data JSON blocks & normalize fence filenames
  const processedContent = useMemo(() => {
    if (!content) return '';
    let working = content;
    if (working.includes('```json')) {
      working = working.replace(/```json\n([\s\S]*?)\n```/g, (match, p1) => {
        try {
          const parsed = JSON.parse(p1);
          const chartData = parsed.data || parsed;
          if (chartData.labels && chartData.datasets) {
            return ''; // Hide chart data JSON
          }
        } catch (e) {
          // Not valid JSON or not chart data, keep it
        }
        return match;
      });
    }
    return normalizeFenceFilenames(sanitizeAssistantResponse(working) || working);
  }, [content]);

  // Statically memoize plugins so remark unified pipeline is never rebuilt across frames
  const remarkPlugins = useMemo(() => [remarkGfm], []);

  const [displayedLength, setDisplayedLength] = useState(() =>
    getInitialTypewriterLength(processedContent, animateTypewriter)
  );
  const displayedLengthRef = useRef(displayedLength);
  displayedLengthRef.current = displayedLength;

  const [isTyping, setIsTyping] = useState(
    (animateTypewriter || isStreaming) && processedContent.length > 0
  );
  const [inLeadIn, setInLeadIn] = useState(animateTypewriter && processedContent.length > 0);
  const [inPunctuationPause, setInPunctuationPause] = useState(false);
  const [justSettled, setJustSettled] = useState(false);
  const animationRef = useRef<number | null>(null);
  const leadInTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTickRef = useRef<number>(0);
  const carryRef = useRef<number>(0);
  const pauseRemainingRef = useRef<number>(0);
  const hasCompletedRef = useRef<boolean>(false);
  const wasActivelyStreamingRef = useRef<boolean>(Boolean(animateTypewriter || isStreaming));
  const processedContentRef = useRef<string>(processedContent);
  processedContentRef.current = processedContent;
  const isStreamingRef = useRef<boolean>(Boolean(isStreaming));
  isStreamingRef.current = Boolean(isStreaming);
  const animateTypewriterRef = useRef<boolean>(Boolean(animateTypewriter));
  animateTypewriterRef.current = Boolean(animateTypewriter);
  const onCompleteRef = useRef(onTypewriterComplete);
  const onTickRef = useRef(onTypewriterTick);

  useEffect(() => {
    onCompleteRef.current = onTypewriterComplete;
  }, [onTypewriterComplete]);

  useEffect(() => {
    onTickRef.current = onTypewriterTick;
  }, [onTypewriterTick]);

  // Reset completion latch when a new stream or animation starts
  useEffect(() => {
    if (isStreaming || animateTypewriter) {
      hasCompletedRef.current = false;
      wasActivelyStreamingRef.current = true;
      setJustSettled(false);
    }
  }, [isStreaming, animateTypewriter]);

  // Cancel any active RAF or timers only on unmount so incoming SSE chunks never drop animation frames
  useEffect(() => {
    return () => {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
        animationRef.current = null;
      }
      if (leadInTimerRef.current) {
        clearTimeout(leadInTimerRef.current);
        leadInTimerRef.current = null;
      }
      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    };
  }, []);

  // Brief subtle lead-in pulse (~150ms) when typewriter starts so responses morph from typing dots into text
  useEffect(() => {
    if (!animateTypewriter || processedContent.length === 0) {
      setInLeadIn(false);
      return;
    }
    setInLeadIn(true);
    leadInTimerRef.current = setTimeout(() => {
      setInLeadIn(false);
    }, 150);
    return () => {
      if (leadInTimerRef.current) {
        clearTimeout(leadInTimerRef.current);
        leadInTimerRef.current = null;
      }
    };
  }, [animateTypewriter]);

  // Allow user to click to immediately finish typing (never interrupt active text selection)
  const handleSkip = () => {
    if (hasActiveTextSelection()) {
      return;
    }
    if (isTyping) {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
        animationRef.current = null;
      }
      if (leadInTimerRef.current) {
        clearTimeout(leadInTimerRef.current);
        leadInTimerRef.current = null;
      }
      carryRef.current = 0;
      pauseRemainingRef.current = 0;
      setInPunctuationPause(false);
      setInLeadIn(false);
      displayedLengthRef.current = processedContent.length;
      setDisplayedLength(processedContent.length);
      setIsTyping(false);
      if (!isStreaming && !hasCompletedRef.current) {
        hasCompletedRef.current = true;
        onCompleteRef.current?.();
      }
    }
  };

  useEffect(() => {
    const perfMode = typeof document !== 'undefined' ? document.documentElement.dataset.perfMode : undefined;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      ((typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) ||
        perfMode === 'saver' ||
        perfMode === 'ultra-lite');

    if (!animateTypewriter || prefersReducedMotion) {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
        animationRef.current = null;
      }
      carryRef.current = 0;
      pauseRemainingRef.current = 0;
      setInPunctuationPause(false);
      setInLeadIn(false);
      displayedLengthRef.current = processedContent.length;
      setDisplayedLength(processedContent.length);
      if (isTyping || (animateTypewriter && !isStreaming)) {
        setIsTyping(false);
        if (!isStreaming && !hasCompletedRef.current) {
          hasCompletedRef.current = true;
          onCompleteRef.current?.();
        }
      }
      return;
    }

    if (displayedLengthRef.current > processedContent.length) {
      displayedLengthRef.current = processedContent.length;
      setDisplayedLength(processedContent.length);
    }

    if (displayedLengthRef.current >= processedContent.length) {
      setInLeadIn(false);
      setInPunctuationPause(false);
      if (
        shouldCompleteTypewriter({
          animateTypewriter,
          isStreaming,
          displayedLength: displayedLengthRef.current,
          totalLength: processedContent.length,
          prefersReducedMotion,
        })
      ) {
        setIsTyping(false);
        if (!hasCompletedRef.current) {
          hasCompletedRef.current = true;
          onCompleteRef.current?.();
        }
      } else {
        // Still waiting for incoming SSE chunks — pause RAF loop until new text arrives
        setIsTyping(false);
      }
      return;
    }

    setIsTyping(true);

    // Frame-continuous RAF: if a frame loop is already running, let it smoothly consume
    // the updated `processedContentRef.current` on the very next vsync without dropping a frame.
    if (animationRef.current !== null) {
      return;
    }

    lastTickRef.current = 0;

    const animate = (timestamp: number) => {
      if (!lastTickRef.current) {
        lastTickRef.current = timestamp;
        animationRef.current = requestAnimationFrame(animate);
        return;
      }

      const elapsed = timestamp - lastTickRef.current;
      lastTickRef.current = timestamp;

      const latestContent = processedContentRef.current;
      const latestIsStreaming = isStreamingRef.current;
      const latestAnimate = animateTypewriterRef.current;
      const prev = displayedLengthRef.current;
      const remaining = latestContent.length - prev;

      if (remaining <= 0) {
        animationRef.current = null;
        setIsTyping(false);
        setInLeadIn(false);
        setInPunctuationPause(false);
        if (
          shouldCompleteTypewriter({
            animateTypewriter: latestAnimate,
            isStreaming: latestIsStreaming,
            displayedLength: prev,
            totalLength: latestContent.length,
          }) &&
          !hasCompletedRef.current
        ) {
          hasCompletedRef.current = true;
          onCompleteRef.current?.();
        }
        return;
      }

      const step = computeTypewriterFrameStep({
        remaining,
        elapsedMs: elapsed,
        isStreaming: latestIsStreaming,
        lastChar: prev > 0 ? latestContent[prev - 1] : undefined,
        nextChar: latestContent[prev],
        carry: carryRef.current,
        pauseRemainingMs: pauseRemainingRef.current,
      });

      carryRef.current = step.nextCarry;
      pauseRemainingRef.current = step.nextPauseRemainingMs;
      setInPunctuationPause(step.charsToAdvance === 0 && step.nextPauseRemainingMs > 0);

      if (step.charsToAdvance > 0) {
        const next = advanceTypewriterIndex(latestContent, prev, step.charsToAdvance);
        displayedLengthRef.current = next;
        setDisplayedLength(next);
        onTickRef.current?.();

        const remainingAfter = latestContent.length - next;
        if (remainingAfter > 0) {
          const nextPauseMs = getPunctuationPauseMs(
            latestContent[next - 1],
            latestContent[next],
            remainingAfter
          );
          pauseRemainingRef.current = nextPauseMs;
          setInPunctuationPause(nextPauseMs > 0);
        } else {
          pauseRemainingRef.current = 0;
          carryRef.current = 0;
          animationRef.current = null;
          setIsTyping(false);
          setInLeadIn(false);
          setInPunctuationPause(false);
          if (
            shouldCompleteTypewriter({
              animateTypewriter: latestAnimate,
              isStreaming: latestIsStreaming,
              displayedLength: next,
              totalLength: latestContent.length,
            }) &&
            !hasCompletedRef.current
          ) {
            hasCompletedRef.current = true;
            onCompleteRef.current?.();
          }
          return;
        }
      }

      if (displayedLengthRef.current < processedContentRef.current.length) {
        animationRef.current = requestAnimationFrame(animate);
      } else {
        animationRef.current = null;
      }
    };

    animationRef.current = requestAnimationFrame(animate);
  }, [processedContent, animateTypewriter, isStreaming]);

  // Trigger completion effect ONLY once streaming has finished and all buffered characters are revealed
  useEffect(() => {
    if (
      shouldCompleteTypewriter({
        animateTypewriter,
        isStreaming,
        displayedLength,
        totalLength: processedContent.length,
      }) &&
      !hasCompletedRef.current
    ) {
      setIsTyping(false);
      setInLeadIn(false);
      hasCompletedRef.current = true;
      onCompleteRef.current?.();
    }
  }, [animateTypewriter, isStreaming, displayedLength, processedContent.length]);

  const sequenceState = computeTypingSequenceState({
    totalLength: processedContent.length,
    displayedLength,
    animateTypewriter,
    inLeadIn,
    isStreaming,
  });

  const snappedVisibleLength = animateTypewriter
    ? snapVisibleLengthPastDataImages(processedContent, sequenceState.visibleLength)
    : processedContent.length;

  const visibleContent = animateTypewriter
    ? processedContent.slice(0, snappedVisibleLength)
    : processedContent;

  const isActivelyStreaming =
    (isTyping && snappedVisibleLength < processedContent.length) || Boolean(isStreaming);
  const remainingChars = Math.max(0, processedContent.length - snappedVisibleLength);
  const streamCadence: StreamCadenceState = resolveStreamCadenceState({
    isActivelyStreaming,
    remainingChars,
    isInPunctuationPause: inPunctuationPause,
  });

  // Trigger a brief, calm spring-settle micro-interaction right as streaming transitions to complete
  useEffect(() => {
    if (isActivelyStreaming) {
      wasActivelyStreamingRef.current = true;
      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
      setJustSettled(false);
      return;
    }
    if (wasActivelyStreamingRef.current && processedContent.length > 0) {
      wasActivelyStreamingRef.current = false;
      setJustSettled(true);
      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current);
      }
      settleTimerRef.current = setTimeout(() => {
        setJustSettled(false);
        settleTimerRef.current = null;
      }, 380);
    }
  }, [isActivelyStreaming, processedContent.length]);

  const codeStreamState = useMemo(
    () => detectStreamingCodeBlockState(visibleContent, isActivelyStreaming),
    [visibleContent, isActivelyStreaming]
  );
  const showStreamingCaret =
    isActivelyStreaming &&
    !codeStreamState.isGeneratingCodeBlock &&
    snappedVisibleLength > 0 &&
    (Boolean(isStreaming) || snappedVisibleLength < processedContent.length);

  const renderedMarkdown = useMemo(
    () => normalizeMarkdownForRender(visibleContent, { isStreaming: isActivelyStreaming }),
    [visibleContent, isActivelyStreaming]
  );

  const streamingContextValue = useMemo<MarkdownStreamingContextValue>(
    () => ({
      isStreaming: isActivelyStreaming,
      isGeneratingCodeBlock: codeStreamState.isGeneratingCodeBlock,
      activeCodeText: codeStreamState.isGeneratingCodeBlock ? codeStreamState.openFenceCode : null,
    }),
    [isActivelyStreaming, codeStreamState.isGeneratingCodeBlock, codeStreamState.openFenceCode]
  );

  return (
    <MarkdownStreamingContext.Provider value={streamingContextValue}>
      <div
        data-typing-phase={isActivelyStreaming && sequenceState.phase === 'settled' ? 'typing' : sequenceState.phase}
        data-typewriter-active={isActivelyStreaming ? 'true' : 'false'}
        data-stream-cadence={streamCadence}
        data-stream-just-settled={justSettled ? 'true' : 'false'}
        data-code-streaming={codeStreamState.isGeneratingCodeBlock ? 'true' : 'false'}
        className={cn(
          "manus-markdown relative select-text caret-transparent w-full min-w-0",
          isActivelyStreaming
            ? "manus-markdown-typing"
            : justSettled
              ? "manus-markdown-settled manus-markdown-stream-complete"
              : "manus-markdown-settled",
          isTyping && "cursor-pointer",
          className
        )}
        onClick={handleSkip}
        title={isTyping ? "Click to reveal complete text" : undefined}
      >
        {sequenceState.phase === 'lead-in' && (
          <div
            data-testid="typing-lead-in"
            className="manus-typing-sequence-lead mb-2"
            aria-live="polite"
          >
            <span className="manus-typing-dots-wave" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span>Deku is typing</span>
          </div>
        )}
        <ReactMarkdown
          remarkPlugins={remarkPlugins}
          components={MARKDOWN_COMPONENTS}
          urlTransform={safeMarkdownUrlTransform}
        >
          {renderedMarkdown}
        </ReactMarkdown>
        {showStreamingCaret && (
          <span
            data-stream-cadence={streamCadence}
            className="manus-stream-caret-group inline-flex items-center gap-1.5 align-baseline ml-1"
            aria-hidden="true"
          >
            <span
              data-testid="typewriter-cursor"
              data-stream-cadence={streamCadence}
              className="ultra-smooth-caret"
            />
            <span className="manus-typing-dots-wave opacity-75">
              <span />
              <span />
              <span />
            </span>
          </span>
        )}
      </div>
    </MarkdownStreamingContext.Provider>
  );
});
