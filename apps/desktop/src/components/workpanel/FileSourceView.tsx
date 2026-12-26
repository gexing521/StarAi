import { useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { MAX_HIGHLIGHT_LINES, inspectHighlightLimits } from "../../lib/render-content-limits";
import type { TextSearchMatch } from "./file-viewer-helpers";
import { PageControls } from "./DocumentPreview";
import { Input, cx } from "../ui";
import {
  ensureLang,
  getHighlightVersion,
  resolveLang,
  subscribeHighlighter,
  themeForMode,
  tokenizeIncremental,
  type LineCache,
} from "../../lib/shiki";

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

export function langForPath(path: string): string | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const lang = EXT_LANG[ext] ?? ext;
  return resolveLang(lang);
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

export function FileSourceView({
  path,
  lines,
  activeLine,
  wordWrap = false,
  matches = [],
  activeMatch,
}: {
  path: string;
  lines: readonly string[];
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
  const count = Math.max(1, Math.ceil(lines.length / MAX_HIGHLIGHT_LINES));
  // Resolve a search jump synchronously so the parent's scroll target exists
  // on the first frame, even when the match is beyond the current page.
  const line = activeMatch?.line ?? activeLine ?? 1;
  const [manual, setManual] = useState<{ page: number; match?: TextSearchMatch; line: number }>();
  const requested = manual && manual.match === activeMatch && manual.line === line
    ? manual.page : Math.floor((line - 1) / MAX_HIGHLIGHT_LINES);
  const page = Math.max(0, Math.min(requested, count - 1));
  const first = page * MAX_HIGHLIGHT_LINES;
  const visibleLines = useMemo(() => lines.slice(first, first + MAX_HIGHLIGHT_LINES), [first, lines]);
  const visible = useMemo(() => visibleLines.join("\n"), [visibleLines]);
  const change = (page: number) => setManual({ page, match: activeMatch, line });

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
    if (!lang || !inspectHighlightLimits(visible).within) return null;
    ensureLang(lang);
    return tokenizeIncremental(null, visible, lang, themeForMode(mode));
  }, [lang, visible, mode, highlightVersion]);

  const gutterChars = Math.max(2, String(lines.length).length);

  return (
    <>
      {count > 1 && <SourcePageControls page={page} count={count} change={change} />}
      <div className="file-source-viewport" key={page}>
        <pre
          className={cx("file-viewer-code", wordWrap && "is-wrap")}
          style={{ "--file-gutter-ch": `${gutterChars}ch` } as React.CSSProperties}
        >
          {visibleLines.map((line, i) => {
            const lineNo = first + i + 1;
            const lineMatches = matchesByLine.get(lineNo);
            const rowTokens = tokens?.tokens[i];
            const isActive = activeLine === lineNo || activeMatch?.line === lineNo;
            return (
              <div
                className={cx("file-viewer-line", isActive && "is-active-line")}
                data-line={lineNo}
                key={lineNo}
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
        </pre>
      </div>
    </>
  );
}

export function SourcePageControls({ page, count, change }: {
  page: number; count: number; change: (page: number) => void;
}) {
  const { t } = useTranslation();
  return <div className="document-toolbar">
    <Input type="range" min={0} max={count - 1} value={page} aria-label={t("panel.files.preview")}
      onChange={event => change(Number(event.currentTarget.value))} />
    <PageControls page={page} count={count} change={change} />
  </div>;
}
