import { useTranscriptContentWindow } from "../hooks/use-transcript-content-window";
import { useTranscriptTurnWindow } from "../hooks/use-transcript-turn-window";
import {
  MEDIA_PROXIMITY_IMAGE_SCREENS,
  useTranscriptMediaProximity,
} from "../lib/transcript-media-lifecycle";
import {
  MARKDOWN_LARGE_BLOCK_THRESHOLD,
  partitionMarkdownBlocks,
  type MarkdownBlockSlice,
} from "../lib/transcript-turn-window";
import {
  TurnRetentionContext,
  useRetainTranscriptTurn,
} from "../lib/turn-retention-context";
import { useChatSessionCapability } from "../hooks/use-chat-session-capability";
import {
  createContext,
  Fragment,
  isValidElement,
  memo,
  Profiler,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ComponentProps,
  type RefObject,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import { resolvePreviewMediaMime } from "@pi-desktop/shared";
import { LocalMediaPreview, MarkdownMediaTag } from "./LocalMediaPreview";
import { OfflineMarkdown } from "./MarkdownMedia";
import { rehypePlugins } from "../lib/markdown-rehype";
import { FilenameChecks, useFilenameConfirmed, useMessageFilenameChecks } from "../hooks/use-message-filename-checks";
import {
  advanceMarkdownBlocks,
  emptyMarkdownBlockCache,
  markdownRemarkPlugins,
} from "../lib/markdown-blocks";
import {
  MAX_STREAMING_MARKDOWN_TAIL_CODE_UNITS,
  MAX_SYNC_MARKDOWN_CODE_UNITS,
} from "../lib/render-content-limits";
import {
  beginRenderDiagnostic,
  recordRenderDiagnostic,
} from "../lib/render-diagnostics";
import { useTranslation } from "react-i18next";
import type { ThemedToken } from "shiki";
import "katex/dist/katex.min.css";
import {
  IconCheck,
  IconCircleAlert,
  IconCode,
  IconCopy,
  IconExternal,
  IconGlobe,
  IconImage,
  IconWorkflow,
} from "./icons";
import { TooltipButton } from "./ui";
import { ContextMenu, useContextMenu } from "./ContextMenu";
import { MarkdownTable } from "./MarkdownTable";
import { MermaidSvgActions } from "./MermaidSvgActions";
import { markdownTableData } from "../lib/markdown-table";
import { PluginBlockRenderer } from "./PluginBlockRenderer";
import { blockRendererCandidate } from "../lib/block-renderer";
import { useSlotEntryForKey } from "../plugins/renderer-slots/use-slots";
import { api } from "../lib/api";
import { openHttpUrl } from "../lib/open-http-url";
import {
  rehypeSourcePositions,
  sourcePositionProps,
  type SourcePositionProps,
} from "../lib/markdown-source";
import {
  normalizeLatexMathDelimiters,
  remarkLatexBracketDisplay,
} from "../lib/latex-math";
import { useAppStore } from "../stores/app-store";
import {
  getCachedReferencedImageMimeType,
  useReferencedImageDataUrl,
} from "../lib/use-referenced-image-data-url";
import { absoluteImagePath, remarkLocalImagePaths } from "../lib/markdown-image-paths";
import { extractMarkdownInlineImages } from "../lib/markdown-inline-images";
import {
  remarkNormalizeWrappedMarkdownLinkDestinations,
  remarkPreserveWindowsLinkBackslashes,
} from "../lib/markdown-link-destinations";
import { useOpenChatFileRef } from "../hooks/use-preview-target";
import { directionAttr } from "../lib/text-direction";
import {
  useChatFileMenuItems,
  type ChatFileMenuTarget,
} from "../hooks/use-chat-file-menu";
import {
  handleMarkdownFileLinkClick,
  markdownLinkFileTarget,
  remarkChatFileLinks,
  markdownSessionId,
  safeDecodeUri,
  toWorkspaceRel,
} from "../lib/chat-links";
import {
  isClosedFencedCodeBlock,
  MAX_MERMAID_SOURCE_LENGTH,
  MermaidSourceTooLargeError,
  renderMermaidSvg,
} from "../lib/mermaid";
import {
  ensureLang,
  getHighlightVersion,
  resolveLang,
  subscribeHighlighter,
  themeForMode,
  tokenizeIncremental,
  type LineCache,
  type ThemeMode,
} from "../lib/shiki";

/*
 * Streaming-optimized chat markdown renderer.
 *
 * The source is split with the rendering grammar, and each block renders
 * through a memoized <ReactMarkdown>. Streaming re-parses the growing tail
 * while retaining the completed prefix; a long unclosed block still has to
 * be parsed in full until its boundary is known. A source carrying link or
 * footnote definitions opts out of splitting altogether — `markdown-blocks`
 * states why, and why that trade is the right one.
 */

export function useCopy() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback((text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    });
  }, []);
  return { copied, copy };
}

/* ---------- theme (follows documentElement[data-theme]) ---------- */

const themeListeners = new Set<() => void>();
let themeObserver: MutationObserver | null = null;

function subscribeTheme(listener: () => void): () => void {
  if (!themeObserver) {
    themeObserver = new MutationObserver(() => {
      for (const cb of themeListeners) cb();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
  }
  themeListeners.add(listener);
  return () => {
    themeListeners.delete(listener);
  };
}

function getThemeSnapshot(): ThemeMode {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function useThemeMode(): ThemeMode {
  return useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeSnapshot);
}

/* ---------- syntax highlighting ---------- */

function tokenStyle(token: ThemedToken): CSSProperties | undefined {
  const fontStyle = token.fontStyle ?? 0;
  if (!token.color && !fontStyle) return undefined;
  const style: CSSProperties = {};
  if (token.color) style.color = token.color;
  if (fontStyle & 1) style.fontStyle = "italic";
  if (fontStyle & 2) style.fontWeight = "bold";
  if (fontStyle & 4) style.textDecoration = "underline";
  return style;
}

/* Rows are cached by reference in the line cache, so settled lines memo-skip. */
const TokenLine = memo(function TokenLine({ line }: { line: ThemedToken[] }) {
  return (
    <>
      {line.map((token, i) => (
        <span key={i} style={tokenStyle(token)}>
          {token.content}
        </span>
      ))}
    </>
  );
});

function useHighlightedTokens(
  code: string,
  lang: string,
): ThemedToken[][] | null {
  const resolved = resolveLang(lang);
  const mode = useThemeMode();
  const version = useSyncExternalStore(
    subscribeHighlighter,
    getHighlightVersion,
    getHighlightVersion,
  );
  useEffect(() => {
    if (resolved) ensureLang(resolved);
  }, [resolved]);
  const cacheRef = useRef<LineCache | null>(null);
  return useMemo(() => {
    if (!resolved) return null;
    const next = tokenizeIncremental(
      cacheRef.current,
      code,
      resolved,
      themeForMode(mode),
    );
    cacheRef.current = next;
    return next?.tokens ?? null;
    // `version` re-runs this once the language finishes lazy-loading.
  }, [code, resolved, mode, version]);
}

/**
 * Tokenized code body (no chrome). Shared with the transcript's tool result
 * blocks so both use the one incremental highlighter cache.
 */
export function HighlightedCode({ code, lang }: { code: string; lang: string }) {
  const tokens = useHighlightedTokens(code, lang);
  if (!tokens) return <>{code}</>;
  return (
    <>
      {tokens.map((line, i) => (
        <Fragment key={i}>
          {i > 0 ? "\n" : null}
          <TokenLine line={line} />
        </Fragment>
      ))}
    </>
  );
}

function CodeBlock({ code, lang, ...position }: { code: string; lang: string } & SourcePositionProps) {
  const { t } = useTranslation();
  const { copied, copy } = useCopy();
  const hasLang = Boolean(resolveLang(lang));
  const { ref: windowRef, snapshot } = useTranscriptContentWindow<HTMLDivElement>(code, hasLang, null);
  const { ref: mediaRef, near } = useTranscriptMediaProximity<HTMLDivElement>(MEDIA_PROXIMITY_IMAGE_SCREENS);
  const setRef = useCallback((node: HTMLDivElement | null) => {
    windowRef.current = node;
    mediaRef.current = node;
  }, [mediaRef, windowRef]);
  const highlightActive = hasLang && near && !snapshot;
  return (
    <div className="code-block" ref={setRef} {...position}>
      <div className="code-block-head">
        <span className="code-block-lang">{lang || "text"}</span>
        <TooltipButton
          className={`code-copy-btn ${copied ? "copied" : ""}`}
          tooltip={copied ? t("chat.copied") : t("chat.copy")}
          ariaLabel={t("chat.copy")}
          onClick={() => copy(code)}
        >
          {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
        </TooltipButton>
      </div>
      <pre><code>{highlightActive ? <HighlightedCode code={code} lang={lang} /> : code}</code></pre>
    </div>
  );
}

function useNearViewport(ref: RefObject<HTMLDivElement | null>): boolean {
  const [nearViewport, setNearViewport] = useState(false);
  useEffect(() => {
    if (nearViewport) return;
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setNearViewport(true);
        observer.disconnect();
      },
      { rootMargin: "240px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [nearViewport, ref]);
  return nearViewport;
}

function MermaidBlock({ code, ...position }: { code: string } & SourcePositionProps) {
  const { t } = useTranslation();
  const theme = useThemeMode();
  const reactId = useId();
  const renderId = useMemo(
    () => `mermaid-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`,
    [reactId],
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const svgPreviewRef = useRef<HTMLDivElement>(null);
  const nearViewport = useNearViewport(rootRef);
  const renderedSourceRef = useRef("");
  const [svg, setSvg] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<"invalid" | "too-large" | null>(null);
  const [showSource, setShowSource] = useState(false);
  useRetainTranscriptTurn(showSource);
  const { copied, copy } = useCopy();

  useEffect(() => {
    setShowSource(false);
  }, [code]);

  useEffect(() => {
    if (!nearViewport) return;
    if (code.length > MAX_MERMAID_SOURCE_LENGTH) {
      setSvg("");
      setLoading(false);
      setError("too-large");
      return;
    }

    let active = true;
    if (renderedSourceRef.current !== code) setSvg("");
    setLoading(true);
    setError(null);
    void renderMermaidSvg({ id: renderId, source: code, theme })
      .then((nextSvg) => {
        if (!active) return;
        renderedSourceRef.current = code;
        setSvg(nextSvg);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setSvg("");
        setLoading(false);
        setError(
          cause instanceof MermaidSourceTooLargeError ? "too-large" : "invalid",
        );
      });
    return () => {
      active = false;
    };
  }, [code, nearViewport, renderId, theme]);

  const sourceVisible = showSource || error !== null;
  const statusLabel =
    error === "too-large"
      ? t("chat.diagramTooLarge")
      : t("chat.diagramUnavailable");

  return (
    <div
      ref={rootRef}
      {...position}
      className={`mermaid-block${error ? " error" : ""}`}
      aria-busy={loading}
    >
      <div className="mermaid-block-head">
        <span className="mermaid-block-title">
          <IconWorkflow size={13} aria-hidden />
          <span>mermaid</span>
        </span>
        <div className="mermaid-block-actions">
          <MermaidSvgActions svg={!error && !loading ? svg : ""} previewRef={svgPreviewRef} />
          {svg && !error ? (
            <TooltipButton
              type="button"
              className={`mermaid-action-btn${showSource ? " active" : ""}`}
              tooltip={
                showSource ? t("chat.showDiagram") : t("chat.showDiagramSource")
              }
              ariaLabel={
                showSource ? t("chat.showDiagram") : t("chat.showDiagramSource")
              }
              aria-pressed={showSource}
              onClick={() => setShowSource((value) => !value)}
            >
              {showSource ? (
                <IconWorkflow size={13} />
              ) : (
                <IconCode size={13} />
              )}
            </TooltipButton>
          ) : null}
          <TooltipButton
            type="button"
            className={`mermaid-action-btn${copied ? " copied" : ""}`}
            tooltip={copied ? t("chat.copied") : t("chat.copyDiagramSource")}
            ariaLabel={t("chat.copyDiagramSource")}
            onClick={() => copy(code)}
          >
            {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
          </TooltipButton>
        </div>
      </div>
      <div className="mermaid-block-body">
        {error ? (
          <div className="mermaid-block-error" role="status">
            <IconCircleAlert size={14} aria-hidden />
            <span>{statusLabel}</span>
          </div>
        ) : null}
        {sourceVisible ? (
          <pre className="mermaid-source">
            <code>{code}</code>
          </pre>
        ) : null}
        {svg && !error ? (
          <div
            ref={svgPreviewRef}
            hidden={sourceVisible}
            className={`mermaid-svg${loading ? " refreshing" : ""}`}
            role="img"
            aria-label={t("chat.mermaidDiagram")}
            // Mermaid strict mode output is sanitized again in renderMermaidSvg.
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        ) : !sourceVisible ? (
          <div
            className="mermaid-loading"
            role="status"
            aria-label={t("chat.diagramRendering")}
          >
            <span aria-hidden />
            <span aria-hidden />
            <span aria-hidden />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/* ---------- react-markdown component overrides ---------- */

const MarkdownBlockContext = createContext({
  closedFence: false,
  renderDiagrams: true,
  originalRaw: "",
});

const MarkdownBaseDirContext = createContext("");

/**
 * File references inside one rendered markdown tree share a single menu.
 *
 * A chip, a link and a local image all name files the same way and offer the
 * same items (`useChatFileMenuItems`), so the tree owns one surface instead of
 * one per reference. The default is `null` for a tree rendered outside
 * `Markdown`; a reference there keeps the platform's own menu rather than
 * offering an action that could not run.
 */
const MarkdownFileMenuContext = createContext<OpenMarkdownFileMenu | null>(null);
const EMPTY_INLINE_IMAGES: ReadonlyMap<string, string> = new Map();
const MarkdownInlineImagesContext = createContext<ReadonlyMap<string, string>>(
  EMPTY_INLINE_IMAGES,
);

type OpenMarkdownFileMenu = (
  event: React.MouseEvent<HTMLElement>,
  target: ChatFileMenuTarget,
) => void;

function extractCode(children: ReactNode): { code: string; lang: string } | null {
  const element = Array.isArray(children)
    ? children.find((child) => isValidElement(child))
    : children;
  if (!isValidElement(element)) return null;
  const props = element.props as { className?: unknown; children?: unknown };
  const className = typeof props.className === "string" ? props.className : "";
  const lang = /language-(\S+)/.exec(className)?.[1] ?? "";
  const raw = props.children;
  const code =
    typeof raw === "string"
      ? raw
      : Array.isArray(raw) && raw.every((part) => typeof part === "string")
        ? raw.join("")
        : null;
  if (code === null) return null;
  return { code: code.replace(/\n$/, ""), lang };
}

function PreBlock({
  node: _node,
  children,
  ...rest
}: ComponentProps<"pre"> & SourcePositionProps & { node?: unknown }) {
  const { closedFence, renderDiagrams } = useContext(MarkdownBlockContext);
  const offline = useContext(OfflineMarkdown);
  const info = extractCode(children);
  // Hooks stay unconditional: the fence language and closed-ness can flip
  // between streaming renders, so the lookup must run on every render.
  const blockEntry = useSlotEntryForKey(
    "blockRenderer",
    !offline && closedFence ? blockRendererCandidate(info?.lang ?? "") : undefined,
  );
  if (!info) return <pre {...rest}>{children}</pre>;
  if (
    renderDiagrams &&
    closedFence &&
    info.lang.toLowerCase() === "mermaid"
  ) {
    return <MermaidBlock code={info.code} {...sourcePositionProps(rest)} />;
  }
  if (blockEntry) {
    return (
      <PluginBlockRenderer
        key={blockEntry.id}
        entry={blockEntry}
        language={info.lang}
        source={info.code}
        sourcePosition={sourcePositionProps(rest)}
        fallback={
          <CodeBlock code={info.code} lang={info.lang} {...sourcePositionProps(rest)} />
        }
      />
    );
  }
  return <CodeBlock code={info.code} lang={info.lang} {...sourcePositionProps(rest)} />;
}

/** Preview-in-panel tooltip for file and URL chat references. */
function usePreviewTitle(kind: "file" | "url"): string {
  const { t } = useTranslation();
  return kind === "file" ? t("chat.previewFile") : t("chat.previewUrl");
}

// Detection belongs to the remark pass. A code label never adds a second action.
function InlineCode({ node: _node, ...props }: ComponentProps<"code"> & { node?: unknown }) {
  return <code {...props} />;
}

const MarkdownLinkLabel = createContext(false);

function Anchor({
  node,
  "data-inferred-filename": inferred,
  children,
  href,
  ...rest
}: ComponentProps<"a"> & SourcePositionProps & {
  node?: { position?: unknown }; "data-inferred-filename"?: string;
}) {
  const { t } = useTranslation();
  const localToolsAllowed = useChatSessionCapability("canUseLocalTools");
  const root = useAppStore((s) => localToolsAllowed ? s.workspace?.path : undefined);
  const baseDir = useContext(MarkdownBaseDirContext);
  const openFileRef = useOpenChatFileRef();
  const openFileMenu = useContext(MarkdownFileMenuContext);
  const openUrl = useAppStore((s) => s.openUrlInWorkPanel);
  const showToast = useAppStore((s) => s.showToast);

  const { contextMenu, openContextMenu, closeContextMenu } = useContextMenu();

  /*
    Copying reports through the toast host: the menu closes the moment the item
    runs, so there is no button left to carry its own copied state.
  */
  const copyLink = async (target: string) => {
    try {
      await navigator.clipboard.writeText(target);
      showToast(t("settings.linkCopied", { defaultValue: "Link copied to clipboard" }), {
        variant: "success",
      });
    } catch {
      showToast(
        t("settings.linkCopyFailed", { defaultValue: "Couldn't copy link address" }),
        { variant: "error" },
      );
    }
  };

  const web = /^https?:\/\//i.test(href ?? "");
  const file = href && !web ? markdownLinkFileTarget(href, root, baseDir) : null;
  // Authored links (including raw HTML) have a source position. Only the
  // generated wrapper may opt into a speculative basename lookup.
  const guess = inferred === "true" && !node?.position;
  const confirmed = useFilenameConfirmed(guess ? file?.path : undefined);
  if (guess && !confirmed) return <>{children}</>;
  const samePage = href?.startsWith("#");
  const external = web || /^(?:mailto|ircs?|xmpp):/i.test(href ?? "");
  // An invalid local ref stays inert, never a relative browser navigation.
  const activeHref = localToolsAllowed && (file || samePage || external) ? href : undefined;
  const onContextMenu = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!href) return;
    if (!web) {
      if (!localToolsAllowed) return;
      const ref = file?.path;
      if (!ref || !openFileMenu) return;
      openFileMenu(event, { path: ref, baseDir });
      return;
    }
    const target = href;
    openContextMenu(event, {
      items: [
        {
          id: "open-external",
          label: t("settings.linkContextMenuOpenExternal", {
            defaultValue: "Open in default browser",
          }),
          icon: <IconExternal size={14} />,
          disabled: !localToolsAllowed,
          onSelect: () => { if (localToolsAllowed) void api.browserOpenExternal(target); },
        },
        {
          id: "open-workpanel",
          label: t("settings.linkContextMenuOpenWorkpanel", {
            defaultValue: "Open in work panel",
          }),
          icon: <IconGlobe size={14} />,
          disabled: !localToolsAllowed,
          onSelect: () => { if (localToolsAllowed) openUrl(target); },
        },
        {
          id: "copy-address",
          label: t("settings.linkContextMenuCopy", {
            defaultValue: "Copy link address",
          }),
          icon: <IconCopy size={14} />,
          separatorBefore: true,
          onSelect: () => void copyLink(target),
        },
      ],
    });
  };

  const onClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!activeHref || !href) {
      e.preventDefault();
      if (localToolsAllowed) showToast(t("chat.fileRefLookupFailed"), { variant: "error" });
      return;
    }
    if (file) { handleMarkdownFileLinkClick(e, href, root, baseDir, openFileRef); return; }
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (web) { e.preventDefault(); openHttpUrl(href); }
  };
  const label = <MarkdownLinkLabel.Provider value={true}>{children}</MarkdownLinkLabel.Provider>;
  const sessionId = href ? markdownSessionId(safeDecodeUri(href)) : null;
  if (sessionId) {
    if (!localToolsAllowed) return <>{label}</>;
    return (
      <button type="button" className="chat-text-link" {...sourcePositionProps(rest)}
        onClick={() => void useAppStore.getState().selectSession(sessionId).catch(() => undefined)}>
        {label}
      </button>
    );
  }
  return (
    <>
      <a
        {...rest}
        href={activeHref}
        onClick={onClick}
        onAuxClick={file ? (e) => e.preventDefault() : undefined}
        onContextMenu={onContextMenu}
        target={activeHref && external ? "_blank" : undefined}
        rel="noopener noreferrer"
      >
        {label}
      </a>
      {file && !guess && resolvePreviewMediaMime(file.path) && <LocalMediaPreview path={file.path} />}
      <ContextMenu state={contextMenu} onClose={closeContextMenu} />
    </>
  );
}

/**
 * Local image references can't load over the renderer origin; the host
 * resolves them into a bounded data URL so they render inline. Missing,
 * escaped, or oversized files fall back to a chip. Remote images render
 * inline and click through to the browser tab.
 */
function MarkdownImage({
  node: _node,
  src,
  alt,
  ...rest
}: ComponentProps<"img"> & SourcePositionProps & { node?: unknown }) {
  const localToolsAllowed = useChatSessionCapability("canUseLocalTools");
  const root = useAppStore((s) => localToolsAllowed ? s.workspace?.path : undefined);
  const baseDir = useContext(MarkdownBaseDirContext);
  const openFileRef = useOpenChatFileRef();
  const openFileMenu = useContext(MarkdownFileMenuContext);
  const offline = useContext(OfflineMarkdown);
  const inlineImages = useContext(MarkdownInlineImagesContext);
  const insideLink = useContext(MarkdownLinkLabel);
  const fileTitle = usePreviewTitle("file");
  const urlTitle = usePreviewTitle("url");
  const source = typeof src === "string" ? src : "";
  const inlineDataUrl = inlineImages.get(source) ?? null;
  const isRemote = !inlineDataUrl && /^https?:/i.test(source);
  const decoded = inlineDataUrl ? "" : safeDecodeUri(source);
  const rel = inlineDataUrl || isRemote ? null : toWorkspaceRel(decoded, root, baseDir);
  const attachmentRef =
    !inlineDataUrl && !isRemote && /^attachments\/[0-9a-f]{64}$/i.test(decoded.replace(/\\/g, "/"))
      ? decoded.replace(/\\/g, "/")
      : null;
  const localRef = (inlineDataUrl || isRemote ? null : absoluteImagePath(source)) ?? rel ?? attachmentRef;
  const media = localRef && resolvePreviewMediaMime(localRef);
  const networkPath = offline && /^(?:[\\/]{2}|file:\/\/[^/])/i.test(decoded);
  const dataUrl = useReferencedImageDataUrl(inlineDataUrl || isRemote || networkPath || media ? null : localRef);
  if (offline && (networkPath || (!inlineDataUrl && !localRef))) return <span {...sourcePositionProps(rest)}>{alt}</span>;
  if (insideLink) {
    const src = inlineDataUrl || (isRemote ? source : dataUrl);
    return src ? <img {...rest} src={src} alt={alt ?? ""} loading={isRemote ? "lazy" : undefined} decoding="async" className={isRemote ? "chat-image-remote" : "chat-image-local"} />
      : <span {...sourcePositionProps(rest)}>{alt || localRef || source}</span>;
  }

  const onLocalContextMenu =
    localToolsAllowed && localRef && openFileMenu
      ? (event: React.MouseEvent<HTMLElement>) =>
          openFileMenu(event, { path: localRef, baseDir, quoteImage: dataUrl && !offline ? { dataUrl, mimeType: getCachedReferencedImageMimeType(localRef) } : undefined })
      : undefined;
  if (inlineDataUrl) {
    return (
      <img
        {...rest}
        src={inlineDataUrl}
        alt={alt ?? ""}
        decoding="async"
        className="chat-image-local"
      />
    );
  }
  if (isRemote) {
    return (
      <img
        {...rest}
        src={source}
        alt={alt ?? ""}
        loading="lazy"
        decoding="async"
        className="chat-image-remote"
        title={urlTitle}
        onClick={localToolsAllowed ? () => openHttpUrl(source) : undefined}
      />
    );
  }
  if (dataUrl) {
    return (
      <img
        {...rest}
        src={dataUrl}
        alt={alt ?? ""}
        decoding="async"
        className="chat-image-local"
        title={rel ? fileTitle : source}
        onClick={localRef ? () => openFileRef(localRef, baseDir) : undefined}
        onContextMenu={onLocalContextMenu}
      />
    );
  }
  if (localRef) {
    const chip = (
      <button
        type="button"
        className="chat-image-chip"
        {...sourcePositionProps(rest)}
        title={fileTitle}
        onClick={() => openFileRef(localRef, baseDir)}
        onContextMenu={onLocalContextMenu}
      >
        <IconImage size={14} aria-hidden />
        <span>{alt || localRef.split("/").pop()}</span>
      </button>
    );
    return media ? <LocalMediaPreview path={localRef} name={alt || undefined} fallback={chip} /> : chip;
  }
  return <img {...rest} src={source} alt={alt ?? ""} loading="lazy" decoding="async" />;
}

function Table({
  node,
  children,
  ...rest
}: ComponentProps<"table"> & { node?: Parameters<typeof markdownTableData>[0] }) {
  const { originalRaw } = useContext(MarkdownBlockContext);
  const data = useMemo(
    () => node ? markdownTableData(node, originalRaw) : null,
    [node, originalRaw],
  );
  const table = (
    <div className="table-wrap">
      <table {...rest}>{children}</table>
    </div>
  );
  return data ? <MarkdownTable {...data}>{table}</MarkdownTable> : table;
}

const markdownComponents: Components = {
  pre: PreBlock,
  code: InlineCode,
  a: Anchor,
  img: MarkdownImage,
  audio: MarkdownMediaTag,
  video: MarkdownMediaTag,
  table: Table,
  p: BidiParagraph,
  li: BidiListItem,
};

// #2388: mixed RTL/LTR paragraphs must not take their base direction from the
// first strong character alone. Each block paragraph picks its direction from
// the whole text (majority strong script), so a Persian paragraph that opens
// with an English word still reads right-to-left while embedded English runs,
// numbers, and code stay left-to-right inside it.
function textOfChildren(node: unknown): string {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOfChildren).join("");
  if (
    node &&
    typeof node === "object" &&
    "props" in node &&
    node.props &&
    typeof node.props === "object" &&
    "children" in node.props
  ) {
    return textOfChildren(node.props.children);
  }
  return "";
}

function BidiParagraph({ children, ...rest }: ComponentProps<"p">) {
  return <p {...rest} dir={directionAttr(textOfChildren(children))}>{children}</p>;
}

function BidiListItem({ children, ...rest }: ComponentProps<"li">) {
  return <li {...rest} dir={directionAttr(textOfChildren(children))}>{children}</li>;
}

// The grammar the block splitter parses with, plus wrapped-link repair.
// Local Windows backslash restoration and image-path encoding run per block
// below so Windows paths like `C:\Users\name\.pi-desktop\...` keep their
// separators before image/link encoders run.
const staticRemarkPlugins = [
  ...markdownRemarkPlugins,
  remarkNormalizeWrappedMarkdownLinkDestinations,
];

/* ---------- block splitting ---------- */

/*
 * Splitting and its streaming reuse live in `markdown-blocks`, which owns the
 * rules a slice has to satisfy before it can be parsed on its own.
 */
function useBlocks(source: string, maxTailCodeUnits: number): string[] {
  const cacheRef = useRef(emptyMarkdownBlockCache);
  return useMemo(() => {
    cacheRef.current = advanceMarkdownBlocks(
      cacheRef.current,
      source,
      maxTailCodeUnits,
    );
    return cacheRef.current.blocks;
  }, [source, maxTailCodeUnits]);
}

const Block = memo(function MarkdownBlock({
  raw,
  originalRaw,
  sourceOffset,
  mapOffset,
  renderDiagrams,
  workspaceRoot,
  baseDir,
}: {
  raw: string;
  originalRaw: string;
  sourceOffset: number;
  mapOffset?: (offset: number) => number;
  renderDiagrams: boolean;
  workspaceRoot?: string | null;
  baseDir?: string;
}) {
  const context = useMemo(
    () => ({
      closedFence: isClosedFencedCodeBlock(raw),
      renderDiagrams,
      originalRaw,
    }),
    [raw, originalRaw, renderDiagrams],
  );
  const remarkPlugins = useMemo(
    () => [
      ...staticRemarkPlugins,
      remarkPreserveWindowsLinkBackslashes(originalRaw),
      remarkLocalImagePaths,
      // `originalRaw` still carries the TeX `\[ … \]` delimiters so the
      // bracket-display plugin can promote them to display math after
      // remark-math parses the pre-normalized `$$ … $$` form.
      remarkLatexBracketDisplay(originalRaw),
      remarkChatFileLinks(workspaceRoot, baseDir),
    ],
    [originalRaw, workspaceRoot, baseDir],
  );
  const positionedRehypePlugins = useMemo(
    () =>
      [...rehypePlugins!, [rehypeSourcePositions, { offset: sourceOffset, mapOffset }]] as Options["rehypePlugins"],
    [sourceOffset, mapOffset],
  );
  return (
    <Profiler
      id="transcript-markdown-block"
      onRender={(_id, phase, actualDuration, baseDuration, startTime, commitTime) => {
        recordRenderDiagnostic("markdown-react-render", {
          sourceLength: raw.length,
          durationMs: actualDuration,
          baseDurationMs: baseDuration,
          startTime,
          commitTime,
          renderPhase: phase,
        });
      }}
    >
      <MarkdownBlockContext.Provider value={context}>
        <ReactMarkdown
          remarkPlugins={remarkPlugins}
          rehypePlugins={positionedRehypePlugins}
          components={markdownComponents}
        >
          {raw}
        </ReactMarkdown>
      </MarkdownBlockContext.Provider>
    </Profiler>
  );
});

const RecyclableMarkdownChunk = memo(function RecyclableMarkdownChunk({
  items,
  excerpt,
  enabled,
  offsetMapper,
  renderDiagrams,
  workspaceRoot,
  baseDir,
}: {
  items: readonly MarkdownBlockSlice[];
  excerpt: string;
  enabled: boolean;
  offsetMapper?: (offset: number) => number;
  renderDiagrams: boolean;
  workspaceRoot?: string | null;
  baseDir?: string;
}) {
  const { ref, snapshot } = useTranscriptTurnWindow<HTMLDivElement>(items, enabled, "");
  return (
    <div
      ref={ref}
      className="markdown-chunk"
      data-markdown-chunk={snapshot ? "placeholder" : "mounted"}
      style={snapshot ? { height: snapshot.height, overflow: "clip" } : undefined}
    >
      {snapshot ? (
        excerpt ? <div className="assistant-turn-placeholder-text">{excerpt}</div> : null
      ) : (
        items.map((item) => (
          <Block
            key={item.index}
            raw={item.raw}
            originalRaw={item.originalRaw}
            sourceOffset={item.start}
            mapOffset={offsetMapper}
            renderDiagrams={renderDiagrams}
            workspaceRoot={workspaceRoot}
            baseDir={baseDir}
          />
        ))
      )}
    </div>
  );
});

export const Markdown = memo(function Markdown({
  source,
  renderDiagrams = true,
  baseDir,
  standalone = baseDir !== undefined,
  streaming = false,
  previewText,
  recyclableBlocks = false,
  maxSyncCodeUnits = MAX_SYNC_MARKDOWN_CODE_UNITS,
}: {
  source: string;
  renderDiagrams?: boolean;
  /** True only while an assistant message is still receiving text. */
  streaming?: boolean;
  /** Measured transcript shells retain preparation and filename checks, not the rich tree. */
  previewText?: string;
  /** Enable per-chunk offscreen recycling for long or mixed code/prose messages. */
  recyclableBlocks?: boolean;
  /** Workspace-relative directory of the source file, for `./` / `../` links. */
  baseDir?: string;
  /** Standalone documents do not initiate chat filename lookups. */
  standalone?: boolean;
  /** Optional override for standalone file previews (non-streaming). */
  maxSyncCodeUnits?: number;
}) {
  const workspaceRoot = useAppStore((s) => s.workspace?.path);
  const offline = useContext(OfflineMarkdown);
  const turnRetention = useContext(TurnRetentionContext);
  const checks = useMessageFilenameChecks(standalone || offline, workspaceRoot);

  /*
    One menu for every file reference in this tree. Its blocks are memoized and
    rendered through the same component map, so the surface is asked for by the
    reference the pointer chose and owned here, where it outlives a block that
    streaming may replace.
  */
  const fileMenuItems = useChatFileMenuItems();
  const {
    contextMenu: fileMenu,
    openContextMenu: openFileMenu,
    closeContextMenu: closeFileMenu,
  } = useContextMenu();
  useRetainTranscriptTurn(Boolean(fileMenu));
  const openMarkdownFileMenu = useCallback<OpenMarkdownFileMenu>(
    (event, target) => openFileMenu(event, { items: fileMenuItems(target) }),
    [fileMenuItems, openFileMenu],
  );
  const { t } = useTranslation();
  const prepared = useMemo(() => extractMarkdownInlineImages(source), [source]);
  const preparedText = prepared.text;
  const fullSourceTooLarge = preparedText.length > maxSyncCodeUnits;
  const markdownTailLimit = streaming
    ? MAX_STREAMING_MARKDOWN_TAIL_CODE_UNITS
    : maxSyncCodeUnits;
  // Keep normalization length-preserving so source anchors and the bracket
  // display plugin still address the original text. Block splitting uses the
  // same math grammar as rendering, including unclosed streaming math blocks.
  const normalizedSource = useMemo(
    () => {
      const finishDiagnostic = beginRenderDiagnostic("markdown-normalize", {
        sourceLength: preparedText.length,
      });
      if (fullSourceTooLarge) {
        finishDiagnostic({ reason: "source-limit" });
        return "";
      }
      const normalized = normalizeLatexMathDelimiters(preparedText);
      finishDiagnostic();
      return normalized;
    },
    [fullSourceTooLarge, preparedText],
  );
  const blocks = useBlocks(fullSourceTooLarge ? "" : normalizedSource, markdownTailLimit);
  const partitioned = useMemo(
    () => (fullSourceTooLarge || streaming ? null : partitionMarkdownBlocks(blocks, preparedText)),
    [blocks, fullSourceTooLarge, preparedText, streaming],
  );
  if (previewText !== undefined && !fileMenu) return <>{previewText}</>;
  const offsetMapper = prepared.images.size > 0 ? prepared.mapOffset : undefined;
  const useChunkedRecycling = Boolean(
    partitioned &&
    recyclableBlocks &&
    !streaming &&
    !standalone &&
    !offline &&
    (blocks.length > MARKDOWN_LARGE_BLOCK_THRESHOLD ||
      (partitioned.hasStateful && partitioned.groups.some((group) => group.kind === "chunk"))),
  );
  let sourceOffset = 0;
  const content = (
    <MarkdownFileMenuContext.Provider value={openMarkdownFileMenu}>
      <MarkdownInlineImagesContext.Provider value={prepared.images}>
        <MarkdownBaseDirContext.Provider value={baseDir ?? ""}>
          {fullSourceTooLarge ? (
            <div
              className="markdown-plain-fallback"
              data-source-start={0}
              data-source-end={source.length}
            >
              <div role="status">{t("chat.markdownPlainTextFallback")}</div>
              <pre>{source}</pre>
            </div>
          ) : useChunkedRecycling && partitioned ? (
            partitioned.groups.map((group) =>
              group.kind === "chunk" ? (
                <RecyclableMarkdownChunk
                  key={group.key}
                  items={group.items}
                  excerpt={group.excerpt}
                  enabled={!fileMenu && !turnRetention?.retained}
                  offsetMapper={offsetMapper}
                  renderDiagrams={renderDiagrams}
                  workspaceRoot={workspaceRoot}
                  baseDir={baseDir}
                />
              ) : (
                <Block
                  key={group.key}
                  raw={group.item.raw}
                  originalRaw={group.item.originalRaw}
                  sourceOffset={group.item.start}
                  mapOffset={offsetMapper}
                  renderDiagrams={renderDiagrams}
                  workspaceRoot={workspaceRoot}
                  baseDir={baseDir}
                />
              ),
            )
          ) : blocks.map((raw, i) => {
            const start = sourceOffset;
            sourceOffset = start + raw.length;
            const originalRaw = preparedText.slice(start, start + raw.length);
            const tailTooLarge = streaming && raw.length > markdownTailLimit;
            if (tailTooLarge) {
              const mappedStart = offsetMapper ? offsetMapper(start) : start;
              const mappedEnd = offsetMapper ? offsetMapper(start + raw.length) : start + raw.length;
              return (
                <div
                  className="markdown-plain-fallback"
                  key={i}
                  data-source-start={mappedStart}
                  data-source-end={mappedEnd}
                >
                  <div role="status">{t("chat.markdownPlainTextFallback")}</div>
                  <pre>{source.slice(mappedStart, mappedEnd)}</pre>
                </div>
              );
            }
            return (
              <Block
                key={i}
                raw={raw}
                originalRaw={originalRaw}
                sourceOffset={start}
                mapOffset={offsetMapper}
                renderDiagrams={renderDiagrams}
                workspaceRoot={workspaceRoot}
                baseDir={baseDir}
              />
            );
          })}
        </MarkdownBaseDirContext.Provider>
      </MarkdownInlineImagesContext.Provider>
      <ContextMenu state={fileMenu} onClose={closeFileMenu} />
    </MarkdownFileMenuContext.Provider>
  );
  return <FilenameChecks.Provider value={checks}>{content}</FilenameChecks.Provider>;
});
