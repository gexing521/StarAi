import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DocumentRead } from "@pi-desktop/shared";
import type { Block, ParsedDocument, PreviewError } from "../../lib/documents/parse";
import type { PreviewSource } from "../../lib/documents/range-source";
import { sendDocumentSource } from "../../lib/documents/worker-source";
import type { Sheet } from "../../lib/documents/tables";
import { Button, Select, TooltipButton, cx } from "../ui";
import { IconArrowUpDown, IconChevronLeft, IconChevronRight, IconFileText } from "../icons";
import { isNumericColumn, sortTableBodyRows } from "./file-viewer-helpers";
import { WorkTabEmpty } from "./WorkTabEmpty";
import { PdfPreview } from "./PdfPreview";

export function PageControls({ page, count, change }: {
  page: number; count: number; change: (index: number) => void;
}) {
  const { t } = useTranslation();
  if (count < 2) return null;
  return <div className="document-pages">
    <TooltipButton type="button" className="icon-btn icon-btn-square" disabled={!page}
      tooltip={t("panel.files.previousPage")} ariaLabel={t("panel.files.previousPage")} onClick={() => change(page - 1)}>
      <IconChevronLeft size={14} />
    </TooltipButton>
    <span aria-live="polite">{page + 1} / {count}</span>
    <TooltipButton type="button" className="icon-btn icon-btn-square" disabled={page >= count - 1}
      tooltip={t("panel.files.nextPage")} ariaLabel={t("panel.files.nextPage")} onClick={() => change(page + 1)}>
      <IconChevronRight size={14} />
    </TooltipButton>
  </div>;
}

function renderHighlightedCell(value: string, needle: string) {
  if (!needle) return value;
  const lower = value.toLowerCase();
  const idx = lower.indexOf(needle);
  if (idx === -1) return value;
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let pos = idx;
  let key = 0;
  while (pos !== -1) {
    if (pos > cursor) parts.push(value.slice(cursor, pos));
    parts.push(<mark key={key++} className="file-viewer-match">{value.slice(pos, pos + needle.length)}</mark>);
    cursor = pos + needle.length;
    pos = lower.indexOf(needle, cursor);
  }
  if (cursor < value.length) parts.push(value.slice(cursor));
  return parts;
}

function Table({
  rows,
  start,
  headerRow,
  numericCols,
  sort,
  onToggleSort,
  searchNeedle = "",
}: {
  rows: string[][];
  start?: number;
  headerRow?: boolean;
  numericCols?: ReadonlySet<number>;
  sort?: { col: number; dir: "asc" | "desc" } | null;
  onToggleSort?: (col: number) => void;
  searchNeedle?: string;
}) {
  return <div className="document-table"><table><tbody>
    {rows.map((row, i) => {
      const isHeader = Boolean(headerRow && i === 0);
      return <tr key={i} className={cx(isHeader && "is-header-row")}>
        {start !== undefined && <th scope="row">{start + i + 1}</th>}
        {row.map((value, j) => {
          const sorted = isHeader && sort?.col === j ? sort.dir : null;
          return <td
            key={j}
            className={cx(!isHeader && numericCols?.has(j) && "is-numeric", isHeader && onToggleSort && "is-sortable")}
            title={value.length > 40 ? value : undefined}
            onClick={isHeader && onToggleSort ? () => onToggleSort(j) : undefined}
          >
            {isHeader && onToggleSort ? (
              <span className="document-table-header-cell">
                <span>{renderHighlightedCell(value, searchNeedle)}</span>
                <span className={cx("document-table-sort-glyph", sorted && "is-active")} aria-hidden>
                  {sorted === "asc" ? "↑" : sorted === "desc" ? "↓" : <IconArrowUpDown size={11} />}
                </span>
              </span>
            ) : renderHighlightedCell(value, searchNeedle)}
          </td>;
        })}
      </tr>;
    })}
  </tbody></table></div>;
}

export function Workbook({
  sheets,
  searchQuery = "",
}: {
  sheets: Sheet[];
  searchQuery?: string;
}) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<{ col: number; dir: "asc" | "desc" } | null>(null);
  const activeSheet = sheets[index] ?? sheets[0];
  const rawRows = activeSheet?.rows ?? [];
  const needle = searchQuery.trim().toLowerCase();

  const colCount = useMemo(() => {
    let max = 0;
    const sample = Math.min(rawRows.length, 200);
    for (let i = 0; i < sample; i++) max = Math.max(max, rawRows[i].length);
    return max;
  }, [rawRows]);

  const numericCols = useMemo(() => {
    const set = new Set<number>();
    if (rawRows.length < 2) return set;
    for (let c = 0; c < colCount; c++) {
      if (isNumericColumn(rawRows, c, 1)) set.add(c);
    }
    return set;
  }, [rawRows, colCount]);

  const processedRows = useMemo(() => {
    if (!rawRows.length) return [];
    const hasHeader = rawRows.length > 1;
    const head = hasHeader ? rawRows[0] : null;
    let body = hasHeader ? rawRows.slice(1) : rawRows;
    if (needle) {
      body = body.filter((row) => row.some((cell) => cell.toLowerCase().includes(needle)));
    }
    if (sort) {
      body = sortTableBodyRows(body, sort.col, sort.dir, numericCols.has(sort.col));
    }
    return head ? [head, ...body] : body;
  }, [rawRows, needle, sort, numericCols]);

  // Reset before painting the new results so a fast first click cannot be
  // undone by a pending mount effect.
  useLayoutEffect(() => {
    setPage(0);
  }, [needle]);

  const pageCount = Math.max(1, Math.ceil(processedRows.length / 100));
  const safePage = Math.min(page, pageCount - 1);
  const start = safePage * 100;

  const toggleSort = (col: number) => {
    setSort((prev) => {
      if (!prev || prev.col !== col) return { col, dir: "asc" };
      if (prev.dir === "asc") return { col, dir: "desc" };
      return null;
    });
  };

  return <>
    <div className="document-toolbar">
      <div className="document-toolbar-left">
        {sheets.length > 1 ? <Select aria-label={t("panel.files.sheet")} value={index}
          onChange={(event) => { setIndex(Number(event.target.value)); setPage(0); setSort(null); }}>
          {sheets.map((sheet, i) => <option key={i} value={i}>{sheet.name}</option>)}
        </Select> : activeSheet?.name ? <span>{activeSheet.name}</span> : null}
        <span className="document-toolbar-stats">
          {needle
            ? t("panel.files.tableFilteredStats", {
                matched: Math.max(0, processedRows.length - (rawRows.length > 1 ? 1 : 0)),
                total: Math.max(0, rawRows.length - (rawRows.length > 1 ? 1 : 0)),
                cols: colCount,
              })
            : t("panel.files.tableStats", { rows: rawRows.length, cols: colCount })}
        </span>
      </div>
      <PageControls page={safePage} count={pageCount} change={setPage} />
    </div>
    <Table
      key={`${index}:${safePage}:${sort?.col ?? ""}:${sort?.dir ?? ""}`}
      rows={processedRows.slice(start, start + 100)}
      start={start}
      headerRow={safePage === 0 && rawRows.length > 1}
      numericCols={numericCols}
      sort={sort}
      onToggleSort={rawRows.length > 1 ? toggleSort : undefined}
      searchNeedle={needle}
    />
  </>;
}

function ImageBlock({ blob }: { blob: Blob }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return src ? <img src={src} alt="" loading="lazy" /> : null;
}

function Page({ blocks, images }: { blocks: Block[]; images: Blob[] }) {
  return <div className="document-scroll"><article className="document-paper">
    {blocks.map((block, i) => {
      if (block.kind === "image") return <ImageBlock key={i} blob={images[block.index]} />;
      if (block.kind === "table") return <Table key={i} rows={block.rows} />;
      return <p key={i} data-heading={block.heading || undefined} role={block.heading ? "heading" : undefined}
        aria-level={block.heading || undefined} style={{ textAlign: block.centered ? "center" : undefined }}>
        {block.list && "• "}{block.runs.map((run, j) => <span key={j} style={{
          fontWeight: run.bold ? "bold" : undefined, fontStyle: run.italic ? "italic" : undefined,
          textDecoration: run.underline ? "underline" : undefined,
        }}>{run.text}</span>)}
      </p>;
    })}
  </article></div>;
}

export function DocumentPreview({ file, onOpen, searchQuery = "" }: {
  file: Extract<DocumentRead, { kind: "document" }> | { kind: "paged"; format: "pdf" | "docx" | "pptx" | "xlsx"; source: PreviewSource };
  onOpen: () => void;
  searchQuery?: string;
}) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<ParsedDocument>();
  const [page, setPage] = useState(0);
  const [pdfError, setPdfError] = useState<PreviewError>();
  useEffect(() => {
    if (file.format === "pdf") return;
    let worker: Worker;
    let timer: ReturnType<typeof setTimeout>;
    let disconnect: (() => void) | undefined;
    let done = false;
    function dispose() {
      done = true;
      clearTimeout(timer);
      disconnect?.();
      worker?.terminate();
    }
    function finish(result: ParsedDocument) {
      if (done) return;
      dispose();
      setPreview(result);
    }
    try {
      worker = new Worker(new URL("../../lib/documents/preview.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<ParsedDocument>) => finish(data);
      worker.onerror = worker.onmessageerror = () => finish({ kind: "error", reason: "invalid" });
      timer = setTimeout(() => finish({ kind: "error", reason: "limit" }), 12000);
      if (file.kind === "paged") disconnect = sendDocumentSource(worker, file.format, file.source);
      else worker.postMessage([file.format, file.bytes]);
    } catch {
      finish({ kind: "error", reason: "invalid" });
    }
    return dispose;
  }, [file]);
  const error = preview?.kind === "error" ? preview.reason : pdfError;
  if (error) return <WorkTabEmpty icon={IconFileText} title={error === "limit" ? t("panel.files.tooLarge")
    : error === "encrypted" ? t("panel.files.encrypted") : t("panel.files.invalidDocument")}>
    <Button type="button" onClick={onOpen}>{t("chat.openFile")}</Button>
  </WorkTabEmpty>;
  if (file.format === "pdf") return <PdfPreview bytes={file.kind === "paged" ? file.source : file.bytes} onError={setPdfError} controls={PageControls} />;
  if (!preview || preview.kind === "error") return <div role="status" className="file-tree-note">{t("panel.files.loading")}</div>;
  if (preview.kind === "tables") return <Workbook sheets={preview.sheets} searchQuery={searchQuery} />;
  return <>
    <div className="document-toolbar">
      <span>{t("panel.files.readingView")}</span>
      {preview.kind === "slides" && <PageControls page={page} count={preview.slides.length} change={setPage} />}
    </div>
    <Page key={page} blocks={preview.kind === "word" ? preview.blocks : preview.slides[page]} images={preview.images} />
  </>;
}
