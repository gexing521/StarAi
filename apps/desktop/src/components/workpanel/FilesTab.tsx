import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { useTranslation } from "react-i18next";
import {
  documentFormat,
  safeOutputPath,
  type DocumentRead,
  type FsEntry,
  type FsReadMediaUrlResult,
  type FsReadResult,
} from "@pi-desktop/shared";
import { DocumentPreview, Workbook } from "./DocumentPreview";
import { JsonTreeViewer } from "./JsonTreeViewer";
import {
  buildBreadcrumbSegments,
  classifyFileView,
  findTextSearchMatches,
  supportsDualMode,
  utf8ToBase64,
  type FileDualMode,
  type TextSearchMatch,
} from "./file-viewer-helpers";
import { delimited } from "../../lib/documents/tables";
import { useAppStore } from "../../stores/app-store";
import { api } from "../../lib/api";
import { Markdown } from "../Markdown";
import { OfflineMarkdown } from "../MarkdownMedia";
import { fileDirOf } from "../../lib/chat-links";
import {
  findMarkdownElementForOffset,
  lineStartOffset,
} from "../../lib/markdown-inline-images";
import { MAX_FILE_PREVIEW_MARKDOWN_CODE_UNITS } from "../../lib/render-content-limits";
import {
  useAddChatFileRef,
  useDownloadChatFileRef,
} from "../../hooks/use-preview-target";
import {
  BROWSER_PLUGIN_TAB,
  FILE_MANAGER_PLUGIN_TAB,
  fileManagerPluginTab,
  hasPluginView,
} from "../../lib/work-panel-tabs";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "../ContextMenu";
import { Button, TooltipButton, cx } from "../ui";
import {
  ensureLang,
  getHighlightVersion,
  resolveLang,
  subscribeHighlighter,
  themeForMode,
  tokenizeIncremental,
  type LineCache,
} from "../../lib/shiki";
import {
  IconAudio,
  IconBrowser,
  IconChat,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronUp,
  IconClose,
  IconCode,
  IconCopy,
  IconDownload,
  IconExternal,
  IconFileText,
  IconFolder,
  IconFolderOpen,
  IconGlobe,
  IconImage,
  IconMinus,
  IconMore,
  IconPlus,
  IconSearch,
  IconSheet,
  IconSidebar,
  IconVideo,
} from "../icons";
import { WorkTabEmpty } from "./WorkTabEmpty";

const VIEWER_LINE_CAP = 5000;

const EXT_LANG: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "jsonc",
  json5: "json",
  jsonl: "json",
  ndjson: "json",
  css: "css",
  scss: "scss",
  less: "less",
  html: "html",
  htm: "html",
  xhtml: "html",
  xml: "xml",
  svg: "xml",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  rs: "rust",
  py: "python",
  go: "go",
  rb: "ruby",
  php: "php",
  lua: "lua",
  sh: "shellscript",
  zsh: "shellscript",
  bash: "shellscript",
  ps1: "powershell",
  bat: "bat",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  ini: "ini",
  properties: "properties",
  sql: "sql",
  swift: "swift",
  kt: "kotlin",
  java: "java",
  cs: "csharp",
  c: "c",
  h: "c",
  cpp: "cpp",
  hpp: "cpp",
  vue: "vue",
  svelte: "svelte",
  graphql: "graphql",
  gql: "graphql",
  diff: "diff",
  patch: "diff",
};

function langForPath(path: string): string | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const lang = EXT_LANG[ext] ?? ext;
  return resolveLang(lang);
}

function isMp4(path: string, mimeType?: string): boolean {
  return /\.mp4$/i.test(path) || (
    /(?:^|[\\/])attachments[\\/][0-9a-f]{64}$/i.test(path) &&
    mimeType?.toLowerCase() === "video/mp4"
  );
}

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function isExternalFilePath(path: string): boolean {
  return (
    path.startsWith("attachments/") ||
    path.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(path) ||
    path.startsWith("\\\\")
  );
}

function fileEntryIcon(name: string) {
  const category = classifyFileView(name);
  if (category === "csv" || category === "tsv" || category === "workbook") return IconSheet;
  if (category === "image" || category === "svg") return IconImage;
  if (category === "video") return IconVideo;
  if (category === "audio") return IconAudio;
  if (category === "html") return IconGlobe;
  if (category === "json" || langForPath(name)) return IconCode;
  return IconFileText;
}

function useThemeMode(): "light" | "dark" {
  return useSyncExternalStore(
    (notify) => {
      const observer = new MutationObserver(notify);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
      return () => observer.disconnect();
    },
    () => (document.documentElement.dataset.theme === "light" ? "light" : "dark"),
  );
}

function renderLineWithSearch(
  lineText: string,
  lineMatches: readonly TextSearchMatch[],
  activeMatch: TextSearchMatch | undefined,
) {
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < lineMatches.length; i++) {
    const hit = lineMatches[i];
    if (hit.start > cursor) parts.push(lineText.slice(cursor, hit.start));
    const isCurrent =
      activeMatch &&
      activeMatch.line === hit.line &&
      activeMatch.start === hit.start;
    parts.push(
      <mark
        key={i}
        className={cx("file-viewer-match", isCurrent && "is-current")}
      >
        {lineText.slice(hit.start, hit.end)}
      </mark>,
    );
    cursor = hit.end;
  }
  if (cursor < lineText.length) parts.push(lineText.slice(cursor));
  return parts.length ? parts : "\n";
}

function HighlightedText({
  path,
  content,
  activeLine,
  wordWrap = false,
  matches = [],
  activeMatch,
}: {
  path: string;
  content: string;
  activeLine?: number;
  wordWrap?: boolean;
  matches?: readonly TextSearchMatch[];
  activeMatch?: TextSearchMatch;
}) {
  const mode = useThemeMode();
  const highlightVersion = useSyncExternalStore(
    subscribeHighlighter,
    getHighlightVersion,
  );
  const lang = langForPath(path);
  const lines = useMemo(() => content.split("\n"), [content]);
  const capped = lines.length > VIEWER_LINE_CAP;
  const visibleLines = useMemo(
    () => (capped ? lines.slice(0, VIEWER_LINE_CAP) : lines),
    [capped, lines],
  );
  const visible = useMemo(
    () => (capped ? visibleLines.join("\n") : content),
    [capped, visibleLines, content],
  );

  const matchesByLine = useMemo(() => {
    const map = new Map<number, TextSearchMatch[]>();
    for (const match of matches) {
      const list = map.get(match.line);
      if (list) list.push(match);
      else map.set(match.line, [match]);
    }
    return map;
  }, [matches]);

  const tokens = useMemo<LineCache | null>(() => {
    void highlightVersion;
    if (!lang) return null;
    ensureLang(lang);
    return tokenizeIncremental(null, visible, lang, themeForMode(mode));
  }, [lang, visible, mode, highlightVersion]);

  const gutterChars = Math.max(2, String(visibleLines.length).length);

  return (
    <pre
      className={cx("file-viewer-code", wordWrap && "is-wrap")}
      style={{ "--file-gutter-ch": `${gutterChars}ch` } as React.CSSProperties}
    >
      {visibleLines.map((line, i) => {
        const lineNo = i + 1;
        const lineMatches = matchesByLine.get(lineNo);
        const rowTokens = tokens?.tokens[i];
        const isActive = activeLine === lineNo || activeMatch?.line === lineNo;
        return (
          <div
            className={cx("file-viewer-line", isActive && "is-active-line")}
            data-line={i + 1}
            key={i}
          >
            <span className="file-viewer-gutter" aria-hidden="true">
              {lineNo}
            </span>
            <span className="file-viewer-line-content">
              {lineMatches?.length
                ? renderLineWithSearch(line, lineMatches, activeMatch)
                : rowTokens
                  ? rowTokens.length === 0
                    ? "\n"
                    : rowTokens.map((token, j) => (
                        <span key={j} style={{ color: token.color }}>
                          {token.content}
                        </span>
                      ))
                  : line || "\n"}
            </span>
          </div>
        );
      })}
      {capped && <div className="file-viewer-cap">…</div>}
    </pre>
  );
}

function ImageStage({ src, alt, size }: { src: string; alt: string; size?: number }) {
  const { t } = useTranslation();
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);

  const stepZoom = (delta: number) => {
    setZoom((prev) => {
      const current = prev === "fit" ? 1 : prev;
      return Math.min(4, Math.max(0.25, Math.round((current + delta) * 4) / 4));
    });
  };

  return (
    <div className="file-viewer-image-wrap">
      <div className={cx("file-viewer-image", zoom !== "fit" && "is-zoomed")}>
        <img
          src={src}
          alt={alt}
          style={
            zoom === "fit"
              ? undefined
              : {
                  width: dims ? `${Math.round(dims.w * zoom)}px` : `${Math.round(zoom * 100)}%`,
                  maxWidth: "none",
                  maxHeight: "none",
                }
          }
          onLoad={(event) => {
            const img = event.currentTarget;
            if (img.naturalWidth && img.naturalHeight) {
              setDims({ w: img.naturalWidth, h: img.naturalHeight });
            }
          }}
        />
      </div>
      <div className="file-viewer-media-bar">
        <span className="file-viewer-media-meta">
          {[
            dims ? `${dims.w} × ${dims.h}` : "",
            size !== undefined ? formatSize(size) : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <div className="file-viewer-zoom-controls">
          <TooltipButton
            type="button"
            className="icon-btn icon-btn-square"
            tooltip={t("panel.files.zoomOut")}
            ariaLabel={t("panel.files.zoomOut")}
            onClick={() => stepZoom(-0.25)}
          >
            <IconMinus size={13} />
          </TooltipButton>
          <button
            type="button"
            className={cx("file-viewer-inline-btn", zoom === "fit" && "active")}
            onClick={() => setZoom("fit")}
          >
            {zoom === "fit" ? t("panel.files.zoomFit") : `${Math.round(zoom * 100)}%`}
          </button>
          <TooltipButton
            type="button"
            className="icon-btn icon-btn-square"
            tooltip={t("panel.files.zoomIn")}
            ariaLabel={t("panel.files.zoomIn")}
            onClick={() => stepZoom(0.25)}
          >
            <IconPlus size={13} />
          </TooltipButton>
          {zoom !== 1 && (
            <button
              type="button"
              className="file-viewer-inline-btn"
              onClick={() => setZoom(1)}
            >
              100%
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function MediaStage({
  media,
  name,
  onOpenExternally,
  onDownload,
  canOpenExternally,
}: {
  media: Extract<FsReadMediaUrlResult, { kind: "media" }>;
  name: string;
  onOpenExternally: () => void;
  onDownload: () => void;
  canOpenExternally: boolean;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [duration, setDuration] = useState<number | null>(null);

  const formattedDuration =
    duration && Number.isFinite(duration)
      ? `${Math.floor(duration / 60)}:${String(Math.floor(duration % 60)).padStart(2, "0")}`
      : "";

  if (failed) {
    return (
      <WorkTabEmpty
        icon={media.mediaKind === "video" ? IconVideo : IconAudio}
        title={t("panel.files.mediaPlaybackFailed")}
      >
        <div className="file-viewer-empty-actions">
          {canOpenExternally && (
            <Button type="button" onClick={onOpenExternally}>
              {t("chat.openFile")}
            </Button>
          )}
          <Button type="button" onClick={onDownload}>
            {t("chat.downloadFile")}
          </Button>
        </div>
      </WorkTabEmpty>
    );
  }

  return (
    <div className="file-viewer-media-wrap">
      <div className="file-viewer-media-stage">
        {media.mediaKind === "video" ? (
          <video
            className="file-viewer-video"
            src={media.url}
            controls
            preload="metadata"
            onLoadedMetadata={(event) => {
              const el = event.currentTarget;
              if (el.videoWidth && el.videoHeight) {
                setDims({ w: el.videoWidth, h: el.videoHeight });
              }
              if (Number.isFinite(el.duration) && el.duration > 0) {
                setDuration(el.duration);
              }
            }}
            onError={() => setFailed(true)}
          />
        ) : (
          <div className="file-viewer-audio-card">
            <div className="file-viewer-audio-icon" aria-hidden>
              <IconAudio size={28} />
            </div>
            <div className="file-viewer-audio-name" title={name}>
              {name}
            </div>
            <audio
              className="file-viewer-audio"
              src={media.url}
              controls
              preload="metadata"
              onLoadedMetadata={(event) => {
                const el = event.currentTarget;
                if (Number.isFinite(el.duration) && el.duration > 0) {
                  setDuration(el.duration);
                }
              }}
              onError={() => setFailed(true)}
            />
          </div>
        )}
      </div>
      <div className="file-viewer-media-bar">
        <span className="file-viewer-media-meta">
          {[
            dims ? `${dims.w} × ${dims.h}` : "",
            formattedDuration,
            formatSize(media.size),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
    </div>
  );
}

type DirState = { entries: FsEntry[]; error?: boolean };
type LoadedFile = FsReadResult | DocumentRead | FsReadMediaUrlResult;

// Module-level so a chat preview request fires once, not again on every
// files-tab remount (the tab unmounts when another tool is selected).
let handledFileRequestSeq = 0;

export function FilesTab() {
  const { t } = useTranslation();
  const workspace = useAppStore((s) => s.workspace);
  const fileRequest = useAppStore((s) => s.workPanelFileRequest);
  const pluginViews = useAppStore((s) => s.pluginViews);
  const openTab = useAppStore((s) => s.openWorkPanelTab);
  const openUrl = useAppStore((s) => s.openUrlInWorkPanel);
  const showToast = useAppStore((s) => s.showToast);
  const sessionId = useAppStore((state) => state.activeSessionId);
  const addFileRef = useAddChatFileRef();
  const downloadFileRef = useDownloadChatFileRef();
  const { contextMenu, openContextMenu, closeContextMenu } = useContextMenu();
  const remote = workspace?.remote;
  const root = workspace?.path ?? null;
  const scopeRef = useRef({ root, sessionId });
  scopeRef.current = { root, sessionId };

  const [dirs, setDirs] = useState<Record<string, DirState>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedMimeType, setSelectedMimeType] = useState<string | undefined>();
  const [selectedLine, setSelectedLine] = useState<number | undefined>();
  const [dualMode, setDualMode] = useState<FileDualMode>("rich");
  const [wordWrap, setWordWrap] = useState(false);
  const [treeRailOpen, setTreeRailOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [fileError, setFileError] = useState(false);
  const viewerBodyRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const fileGeneration = useRef(0);
  const selectedPathRef = useRef<string | null>(null);
  selectedPathRef.current = selected;

  // A new session can have the same root (notably null in scratch sessions).
  const previousScope = useRef({ root, sessionId });
  useEffect(() => {
    if (previousScope.current.root === root && previousScope.current.sessionId === sessionId) return;
    previousScope.current = { root, sessionId };
    fileGeneration.current++;
    setDirs({});
    setExpanded(new Set());
    setSelected(null);
    setSelectedMimeType(undefined);
    setSelectedLine(undefined);
    setDualMode("rich");
    setSearchOpen(false);
    setSearchQuery("");
    setActiveMatchIndex(0);
    setFile(null);
    setFileError(false);
  }, [root, sessionId]);

  const loadDir = useCallback(
    async (rel: string) => {
      if (!root) return;
      try {
        const res = await api.fsList(rel, sessionId);
        if (scopeRef.current.root !== root || scopeRef.current.sessionId !== sessionId) return;
        setDirs((prev) => ({ ...prev, [rel]: { entries: res.entries } }));
      } catch {
        if (scopeRef.current.root !== root || scopeRef.current.sessionId !== sessionId) return;
        setDirs((prev) => ({ ...prev, [rel]: { entries: [], error: true } }));
      }
    },
    [root, sessionId],
  );

  useEffect(() => {
    if (root && !dirs[""]) void loadDir("");
  }, [root, dirs, loadDir]);

  const toggleDir = useCallback(
    (rel: string) => {
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(rel)) {
          next.delete(rel);
        } else {
          next.add(rel);
        }
        return next;
      });
      if (!dirs[rel]) void loadDir(rel);
    },
    [dirs, loadDir],
  );

  const openFile = useCallback(
    async (rel: string, mimeType?: string, position?: { line?: number; column?: number }) => {
      const request = ++fileGeneration.current;
      const category = classifyFileView(rel, mimeType);
      const isPositioned = position?.line != null;
      if (selectedPathRef.current !== rel) {
        setDualMode(
          isPositioned && (category === "csv" || category === "tsv" || category === "json" || category === "svg")
            ? "source"
            : "rich",
        );
        setSearchQuery("");
        setActiveMatchIndex(0);
      } else if (isPositioned && (category === "csv" || category === "tsv" || category === "json" || category === "svg")) {
        setDualMode("source");
      }
      setSelected(rel);
      setSelectedMimeType(mimeType);
      setSelectedLine(position?.line);
      setFile(null);
      setFileError(false);
      try {
        if (!remote && (category === "video" || category === "audio") && typeof api.fsReadMediaUrl === "function") {
          const mediaResult = await api.fsReadMediaUrl(rel, mimeType, sessionId);
          if (request !== fileGeneration.current || scopeRef.current.root !== root || scopeRef.current.sessionId !== sessionId) return;
          if (mediaResult.kind === "media" || mediaResult.kind === "tooLarge") {
            setFile(mediaResult);
            return;
          }
        }
        const format = !remote && documentFormat(rel, mimeType);
        const positionedText = (format === "csv" || format === "tsv") && isPositioned;
        const result = format && format !== "md" && !positionedText
          ? await api.fsReadDocument(rel, mimeType, sessionId)
          : await api.fsRead(rel, mimeType, sessionId);
        if (request !== fileGeneration.current || scopeRef.current.root !== root || scopeRef.current.sessionId !== sessionId) return;
        setFile(result);
      } catch {
        if (request !== fileGeneration.current || scopeRef.current.root !== root || scopeRef.current.sessionId !== sessionId) return;
        setFileError(true);
      }
    },
    [root, sessionId, remote],
  );

  const category = selected ? classifyFileView(selected, selectedMimeType) : null;
  const format = selected && documentFormat(selected, selectedMimeType);
  const isCsvOrTsv = category === "csv" || category === "tsv";
  const isMarkdownFile = file?.kind === "text" && category === "markdown";
  const isJsonFile = file?.kind === "text" && category === "json";
  const isSvgFile = file?.kind === "text" && category === "svg";
  const isHtmlFile = file?.kind === "text" && category === "html";

  // Decode UTF-8 source text for CSV/TSV loaded via fsReadDocument so switching
  // between Table and Source requires zero extra IPC round-trips.
  const sourceText = useMemo(() => {
    if (file?.kind === "text") return file.content ?? "";
    if (file?.kind === "document" && (file.format === "csv" || file.format === "tsv")) {
      try {
        return new TextDecoder("utf-8", { fatal: false }).decode(file.bytes);
      } catch {
        return "";
      }
    }
    return null;
  }, [file]);

  // Parse delimited sheets on demand when a CSV/TSV was loaded as plain text
  // (e.g. via a :line link or remote workspace) and the user switches to Table.
  const inlineDelimitedSheets = useMemo(() => {
    if (!isCsvOrTsv || dualMode !== "rich" || file?.kind !== "text") return null;
    try {
      const bytes = new TextEncoder().encode(file.content ?? "");
      return delimited(bytes, category === "tsv" ? "\t" : ",");
    } catch {
      return null;
    }
  }, [isCsvOrTsv, dualMode, file, category]);

  const canSwitchMode =
    category !== null &&
    supportsDualMode(category) &&
    ((isCsvOrTsv && (file?.kind === "document" || file?.kind === "text")) ||
      isMarkdownFile ||
      isJsonFile ||
      isSvgFile);

  const isMarkdownPreview = isMarkdownFile && dualMode === "rich";
  const isSourceView =
    (file?.kind === "text" && (!canSwitchMode || dualMode === "source")) ||
    (file?.kind === "document" && isCsvOrTsv && dualMode === "source");
  const isTableSearchable =
    (file?.kind === "document" && (file.format === "csv" || file.format === "tsv" || file.format === "xlsx")) ||
    Boolean(inlineDelimitedSheets);
  const canSearch =
    Boolean(selected) &&
    (isSourceView || isTableSearchable || (isJsonFile && dualMode === "rich"));

  const textLines = useMemo(
    () => (isSourceView && sourceText !== null ? sourceText.split("\n") : []),
    [isSourceView, sourceText],
  );
  const textMatches = useMemo(
    () => (isSourceView && searchOpen ? findTextSearchMatches(textLines, searchQuery) : []),
    [isSourceView, searchOpen, textLines, searchQuery],
  );
  const clampedMatchIndex = textMatches.length
    ? ((activeMatchIndex % textMatches.length) + textMatches.length) % textMatches.length
    : 0;
  const activeMatch = textMatches[clampedMatchIndex];

  useEffect(() => {
    if (!isSourceView || !activeMatch) return;
    const frame = requestAnimationFrame(() => {
      viewerBodyRef.current
        ?.querySelector(`[data-line="${activeMatch.line}"]`)
        ?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [isSourceView, activeMatch]);

  useEffect(() => {
    if (file?.kind !== "text" || selectedLine == null) return;
    const textForOffset = file.content ?? "";
    const frame = requestAnimationFrame(() => {
      const targetNode = isMarkdownPreview
        ? viewerBodyRef.current
          ? findMarkdownElementForOffset(
              viewerBodyRef.current,
              lineStartOffset(textForOffset, selectedLine),
            )
          : null
        : viewerBodyRef.current?.querySelector(`[data-line="${selectedLine}"]`);
      targetNode?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [file, selectedLine, isMarkdownPreview, isSourceView]);

  const openExternally = useCallback(async () => {
    if (!selected || remote) return;
    try {
      await api.fsOpen(selected, selectedMimeType, sessionId);
    } catch {
      showToast(t("panel.files.openFailed"), { variant: "error" });
    }
  }, [selected, selectedMimeType, sessionId, remote, showToast, t]);

  const copyText = useCallback(
    async (value: string) => {
      try {
        await navigator.clipboard.writeText(value);
        showToast(t("chat.copied"), { variant: "success" });
      } catch {
        showToast(t("chat.copyFailed"), { variant: "error" });
      }
    },
    [showToast, t],
  );

  // Chat-initiated previews: open the file and expand its ancestor folders
  // so "back" lands on a tree that reveals it. Attachment blobs and absolute
  // scratch paths live outside the workspace tree.
  useEffect(() => {
    if (!fileRequest) return;
    if (fileRequest.seq === handledFileRequestSeq) return;
    handledFileRequestSeq = fileRequest.seq;
    const path = fileRequest.path;
    if (root && !isExternalFilePath(path)) {
      const parts = path.split("/").slice(0, -1);
      const ancestors: string[] = [];
      let acc = "";
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        ancestors.push(acc);
      }
      setExpanded((prev) => new Set([...prev, ...ancestors]));
      for (const dir of ancestors) void loadDir(dir);
    }
    void openFile(path, fileRequest.mimeType, {
      line: fileRequest.line,
      column: fileRequest.column,
    });
  }, [fileRequest, root, loadDir, openFile]);

  const onViewerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f" && canSearch) {
      event.preventDefault();
      setSearchOpen(true);
      requestAnimationFrame(() => searchInputRef.current?.focus());
    } else if (event.key === "Escape" && searchOpen) {
      event.preventDefault();
      setSearchOpen(false);
      setSearchQuery("");
    }
  };

  const openMoreMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (!selected) return;
    const leaf = selected.split(/[\\/]/).at(-1) ?? selected;
    const isExt = isExternalFilePath(selected);
    const fullPath = !isExt && root ? `${root.replace(/[\\/]+$/, "")}/${selected}` : selected;
    const canEditInManager = Boolean(root && !remote && hasPluginView(pluginViews, FILE_MANAGER_PLUGIN_TAB));
    const canOpenBrowser = Boolean(!remote && isHtmlFile && hasPluginView(pluginViews, BROWSER_PLUGIN_TAB));
    const canOpenDefault = Boolean(!remote && safeOutputPath(leaf));

    const items: ContextMenuItem[] = [
      ...(!remote && sessionId && !sessionId.startsWith("remote:") && !sessionId.startsWith("native-pi:")
        ? [{
            id: "viewer-add-to-chat",
            label: t("chat.addToChat"),
            icon: <IconChat size={14} />,
            onSelect: () => addFileRef(selected),
          }]
        : []),
      ...(canOpenBrowser
        ? [{
            id: "viewer-open-browser",
            label: t("chat.openWithBuiltInBrowser"),
            icon: <IconBrowser size={14} />,
            onSelect: () => openUrl(fullPath),
          }]
        : []),
      ...(canEditInManager
        ? [{
            id: "viewer-open-manager",
            label: t("chat.openWithFileManager"),
            icon: <IconFolderOpen size={14} />,
            onSelect: () => openTab(fileManagerPluginTab(selected)),
          }]
        : []),
      ...(canOpenDefault
        ? [{
            id: "viewer-open-default",
            label: t("chat.openFile"),
            icon: <IconExternal size={14} />,
            onSelect: () => void openExternally(),
          }]
        : []),
      ...(!remote
        ? [{
            id: "viewer-reveal",
            label: t("panel.files.reveal"),
            icon: <IconFolder size={14} />,
            onSelect: () => void api.fsReveal(selected, sessionId),
          }]
        : []),
      {
        id: "viewer-copy-full",
        label: t("chat.copyFullPath"),
        icon: <IconCopy size={14} />,
        separatorBefore: true,
        onSelect: () => void copyText(fullPath),
      },
      ...(!isExt && root
        ? [{
            id: "viewer-copy-rel",
            label: t("chat.copyRelativePath"),
            icon: <IconCopy size={14} />,
            onSelect: () => void copyText(selected),
          }]
        : []),
      ...(!remote
        ? [{
            id: "viewer-download",
            label: t("chat.downloadFile"),
            icon: <IconDownload size={14} />,
            separatorBefore: true,
            onSelect: () => downloadFileRef(selected, undefined, selectedMimeType),
          }]
        : []),
      ...(isSourceView
        ? [{
            id: "viewer-word-wrap",
            label: t(wordWrap ? "panel.files.disableWordWrap" : "panel.files.enableWordWrap"),
            separatorBefore: true,
            onSelect: () => setWordWrap((prev) => !prev),
          }]
        : []),
    ];
    openContextMenu(event, { items });
  };

  const renderDir = (rel: string, depth: number): React.ReactNode => {
    const state = dirs[rel];
    if (!state) {
      return (
        <div
          className="file-tree-note"
          style={{ paddingLeft: 12 + depth * 14 }}
          key={`${rel}:loading`}
        >
          {t("panel.files.loading")}
        </div>
      );
    }
    if (state.entries.length === 0) {
      return (
        <div
          className="file-tree-note"
          style={{ paddingLeft: 12 + depth * 14 }}
          key={`${rel}:empty`}
        >
          {state.error ? t("panel.files.error") : t("panel.files.empty")}
        </div>
      );
    }
    return state.entries.map((entry) => {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.kind === "dir") {
        const open = expanded.has(childRel);
        return (
          <div key={childRel}>
            <button
              type="button"
              className="file-tree-row"
              style={{ paddingLeft: 12 + depth * 14 }}
              onClick={() => toggleDir(childRel)}
            >
              <span className={cx("file-tree-caret", open && "open")} aria-hidden>
                <IconChevronRight size={12} />
              </span>
              <IconFolder size={14} />
              <span className="file-tree-name">{entry.name}</span>
            </button>
            {open && renderDir(childRel, depth + 1)}
          </div>
        );
      }
      const RowIcon = fileEntryIcon(entry.name);
      return (
        <button
          key={childRel}
          type="button"
          className={cx("file-tree-row", selected === childRel && "active")}
          style={{ paddingLeft: 12 + depth * 14 + 16 }}
          onClick={() => void openFile(childRel)}
          title={childRel}
        >
          <RowIcon size={14} />
          <span className="file-tree-name">{entry.name}</span>
        </button>
      );
    });
  };

  if (selected !== null) {
    const breadcrumbs = buildBreadcrumbSegments(selected, root);
    const leafName = selected.split(/[\\/]/).at(-1) ?? selected;
    const richLabel =
      isCsvOrTsv
        ? t("panel.files.table")
        : isJsonFile
          ? t("panel.files.tree")
          : t("panel.files.preview");
    const svgDataUrl =
      isSvgFile && dualMode === "rich" && file?.kind === "text"
        ? `data:image/svg+xml;base64,${utf8ToBase64(file.content ?? "")}`
        : null;
    const fileSize = file && "size" in file ? file.size : undefined;
    const canOpenDefault = Boolean(!remote && (format || isMp4(selected, selectedMimeType) || safeOutputPath(leafName)));

    return (
      <div className="file-viewer" tabIndex={-1} onKeyDown={onViewerKeyDown}>
        <div className="file-viewer-header">
          <TooltipButton
            type="button"
            className="icon-btn icon-btn-square"
            tooltip={t("panel.files.back")}
            ariaLabel={t("panel.files.back")}
            onClick={() => {
              fileGeneration.current++;
              setSelected(null);
              setSelectedMimeType(undefined);
              setSelectedLine(undefined);
              setDualMode("rich");
              setSearchOpen(false);
              setSearchQuery("");
              setFile(null);
            }}
          >
            <IconChevronLeft size={14} />
          </TooltipButton>

          <nav className="file-viewer-breadcrumbs file-viewer-path" aria-label={selected} title={selected}>
            {breadcrumbs.map((segment, index) => (
              <span className="file-viewer-crumb-group" key={`${segment.label}-${index}`}>
                {index > 0 && (
                  <span className="file-viewer-crumb-sep" aria-hidden>
                    <IconChevronRight size={11} />
                  </span>
                )}
                {segment.workspaceDir ? (
                  <button
                    type="button"
                    className="file-viewer-crumb is-clickable"
                    onClick={() => {
                      setTreeRailOpen(true);
                      setExpanded((prev) => new Set([...prev, segment.workspaceDir!]));
                      if (!dirs[segment.workspaceDir!]) void loadDir(segment.workspaceDir!);
                    }}
                  >
                    {segment.label}
                  </button>
                ) : (
                  <span className={cx("file-viewer-crumb", segment.isLast && "is-leaf")}>
                    {segment.label}
                  </span>
                )}
              </span>
            ))}
          </nav>

          {fileSize !== undefined && (
            <span className="file-viewer-size">{formatSize(fileSize)}</span>
          )}

          {canSwitchMode ? (
            <div
              className="file-viewer-mode-toggle"
              role="tablist"
              aria-label={
                isMarkdownFile
                  ? t("panel.files.markdownView")
                  : t("panel.files.viewMode")
              }
            >
              <button
                type="button"
                role="tab"
                aria-selected={dualMode === "rich"}
                className={cx(
                  "file-viewer-mode-btn",
                  dualMode === "rich" && "active",
                )}
                onClick={() => setDualMode("rich")}
              >
                {richLabel}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={dualMode === "source"}
                className={cx(
                  "file-viewer-mode-btn",
                  dualMode === "source" && "active",
                )}
                onClick={() => setDualMode("source")}
              >
                {t("panel.files.source")}
              </button>
            </div>
          ) : null}

          {isHtmlFile && !remote && hasPluginView(pluginViews, BROWSER_PLUGIN_TAB) ? (
            <button
              type="button"
              className="file-viewer-inline-btn"
              onClick={() => {
                const target =
                  !isExternalFilePath(selected) && root
                    ? `${root.replace(/[\\/]+$/, "")}/${selected}`
                    : selected;
                openUrl(target);
              }}
            >
              {t("panel.files.preview")}
            </button>
          ) : null}

          {canSearch ? (
            <TooltipButton
              type="button"
              className={cx("icon-btn icon-btn-square", searchOpen && "is-active")}
              tooltip={t("panel.files.findInFile")}
              ariaLabel={t("panel.files.findInFile")}
              onClick={() => {
                setSearchOpen((prev) => {
                  const next = !prev;
                  if (next) requestAnimationFrame(() => searchInputRef.current?.focus());
                  else setSearchQuery("");
                  return next;
                });
              }}
            >
              <IconSearch size={14} />
            </TooltipButton>
          ) : null}

          {!remote && format && (
            <TooltipButton
              type="button"
              className="icon-btn icon-btn-square"
              tooltip={t("chat.openFile")}
              ariaLabel={t("chat.openFile")}
              onClick={() => void openExternally()}
            >
              <IconExternal size={14} />
            </TooltipButton>
          )}

          {!remote ? (
            <TooltipButton
              type="button"
              className="icon-btn icon-btn-square"
              tooltip={t("panel.files.reveal")}
              ariaLabel={t("panel.files.reveal")}
              onClick={() => void api.fsReveal(selected, sessionId)}
            >
              <IconFolder size={14} />
            </TooltipButton>
          ) : null}

          <TooltipButton
            type="button"
            className="icon-btn icon-btn-square"
            tooltip={t("chat.actionSlotMore")}
            ariaLabel={t("chat.actionSlotMore")}
            onClick={openMoreMenu}
          >
            <IconMore size={14} />
          </TooltipButton>

          {root ? (
            <TooltipButton
              type="button"
              className={cx("icon-btn icon-btn-square", treeRailOpen && "is-active")}
              tooltip={t("panel.files.toggleTree")}
              ariaLabel={t("panel.files.toggleTree")}
              onClick={() => setTreeRailOpen((prev) => !prev)}
            >
              <IconSidebar size={14} />
            </TooltipButton>
          ) : null}
        </div>

        {searchOpen && canSearch && (
          <div className="file-viewer-searchbar">
            <IconSearch size={13} className="file-viewer-search-icon" />
            <input
              ref={searchInputRef}
              type="search"
              className="file-viewer-search-input"
              value={searchQuery}
              placeholder={t("panel.files.findPlaceholder")}
              aria-label={t("panel.files.findInFile")}
              onChange={(event) => {
                setSearchQuery(event.target.value);
                setActiveMatchIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && textMatches.length) {
                  event.preventDefault();
                  setActiveMatchIndex((prev) =>
                    event.shiftKey ? prev - 1 : prev + 1,
                  );
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setSearchOpen(false);
                  setSearchQuery("");
                }
              }}
            />
            {isSourceView && searchQuery.trim() ? (
              <span className="file-viewer-search-count">
                {textMatches.length
                  ? `${clampedMatchIndex + 1} / ${textMatches.length}`
                  : t("panel.files.noMatches")}
              </span>
            ) : null}
            {isSourceView && textMatches.length > 1 ? (
              <>
                <TooltipButton
                  type="button"
                  className="icon-btn icon-btn-square"
                  tooltip={t("panel.files.previousMatch")}
                  ariaLabel={t("panel.files.previousMatch")}
                  onClick={() => setActiveMatchIndex((prev) => prev - 1)}
                >
                  <IconChevronUp size={13} />
                </TooltipButton>
                <TooltipButton
                  type="button"
                  className="icon-btn icon-btn-square"
                  tooltip={t("panel.files.nextMatch")}
                  ariaLabel={t("panel.files.nextMatch")}
                  onClick={() => setActiveMatchIndex((prev) => prev + 1)}
                >
                  <IconChevronDown size={13} />
                </TooltipButton>
              </>
            ) : null}
            <TooltipButton
              type="button"
              className="icon-btn icon-btn-square"
              tooltip={t("common.close")}
              ariaLabel={t("common.close")}
              onClick={() => {
                setSearchOpen(false);
                setSearchQuery("");
              }}
            >
              <IconClose size={13} />
            </TooltipButton>
          </div>
        )}

        <div className="file-viewer-split">
          <div className="file-viewer-body" ref={viewerBodyRef}>
            {fileError ? (
              <WorkTabEmpty icon={IconFileText} title={t("panel.files.error")} />
            ) : !file ? (
              <div className="file-tree-note">{t("panel.files.loading")}</div>
            ) : file.kind === "media" ? (
              <MediaStage
                key={fileGeneration.current}
                media={file}
                name={leafName}
                canOpenExternally={canOpenDefault}
                onOpenExternally={() => void openExternally()}
                onDownload={() => downloadFileRef(selected, undefined, selectedMimeType)}
              />
            ) : file.kind === "document" && !(isCsvOrTsv && dualMode === "source") ? (
              <DocumentPreview
                key={fileGeneration.current}
                file={file}
                searchQuery={searchOpen ? searchQuery : ""}
                onOpen={openExternally}
              />
            ) : inlineDelimitedSheets && dualMode === "rich" ? (
              <Workbook
                sheets={inlineDelimitedSheets}
                searchQuery={searchOpen ? searchQuery : ""}
              />
            ) : isMarkdownPreview && file.kind === "text" ? (
              <div className="file-viewer-markdown prose-chat">
                <OfflineMarkdown.Provider value={!remote}>
                  <Markdown
                    source={file.content ?? ""}
                    baseDir={fileDirOf(selected)}
                    maxSyncCodeUnits={MAX_FILE_PREVIEW_MARKDOWN_CODE_UNITS}
                  />
                </OfflineMarkdown.Provider>
              </div>
            ) : isJsonFile && dualMode === "rich" && file.kind === "text" ? (
              <JsonTreeViewer
                content={file.content ?? ""}
                path={selected}
                searchQuery={searchOpen ? searchQuery : ""}
                onSwitchToSource={() => setDualMode("source")}
                onCopyValue={(val) => void copyText(val)}
              />
            ) : svgDataUrl ? (
              <ImageStage src={svgDataUrl} alt={leafName} size={fileSize} />
            ) : isSourceView && sourceText !== null ? (
              <HighlightedText
                path={selected}
                content={sourceText}
                activeLine={selectedLine}
                wordWrap={wordWrap}
                matches={textMatches}
                activeMatch={activeMatch}
              />
            ) : file.kind === "image" ? (
              <ImageStage src={file.dataUrl ?? ""} alt={leafName} size={file.size} />
            ) : (
              <WorkTabEmpty
                icon={IconFileText}
                title={
                  file.kind === "tooLarge"
                    ? t("panel.files.tooLarge")
                    : t("panel.files.binary")
                }
              >
                <div className="file-viewer-empty-actions">
                  {canOpenDefault && (
                    <Button type="button" onClick={() => void openExternally()}>
                      {t("chat.openFile")}
                    </Button>
                  )}
                  {!remote && (
                    <Button
                      type="button"
                      onClick={() => downloadFileRef(selected, undefined, selectedMimeType)}
                    >
                      {t("chat.downloadFile")}
                    </Button>
                  )}
                </div>
              </WorkTabEmpty>
            )}
          </div>

          {root && treeRailOpen ? (
            <aside className="file-viewer-workspace-rail" aria-label={workspace?.name ?? root}>
              <div className="file-viewer-rail-head" title={root}>
                <span>{workspace?.name || root.split(/[\\/]/).filter(Boolean).at(-1) || root}</span>
              </div>
              <div className="file-tree">{renderDir("", 0)}</div>
            </aside>
          ) : null}
        </div>
        <ContextMenu state={contextMenu} onClose={closeContextMenu} />
      </div>
    );
  }

  if (!root) {
    return (
      <WorkTabEmpty
        icon={IconFolder}
        title={t("panel.files.noWorkspace")}
        body={t("panel.files.noWorkspaceHint")}
      />
    );
  }

  return <div className="file-tree">{renderDir("", 0)}</div>;
}
