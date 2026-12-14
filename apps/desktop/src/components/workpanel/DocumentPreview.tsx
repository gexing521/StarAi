import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DocumentRead } from "@pi-desktop/shared";
import type { Block, ParsedDocument, PreviewError } from "../../lib/documents/parse";
import type { Sheet } from "../../lib/documents/tables";
import { Button, Select, TooltipButton } from "../ui";
import { IconChevronLeft, IconChevronRight, IconFileText } from "../icons";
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

function Table({ rows, start }: { rows: string[][]; start?: number }) {
  return <div className="document-table"><table><tbody>
    {rows.map((row, i) => <tr key={i}>
      {start !== undefined && <th scope="row">{start + i + 1}</th>}
      {row.map((value, j) => <td key={j}>{value}</td>)}
    </tr>)}
  </tbody></table></div>;
}

function Workbook({ sheets }: { sheets: Sheet[] }) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const [page, setPage] = useState(0);
  const { rows } = sheets[index];
  const start = page * 100;
  return <>
    <div className="document-toolbar">
      {sheets.length > 1 ? <Select aria-label={t("panel.files.sheet")} value={index}
        onChange={(event) => { setIndex(Number(event.target.value)); setPage(0); }}>
        {sheets.map((sheet, i) => <option key={i} value={i}>{sheet.name}</option>)}
      </Select> : <span>{sheets[0].name}</span>}
      <PageControls page={page} count={Math.ceil(rows.length / 100)} change={setPage} />
    </div>
    <Table key={`${index}:${page}`} rows={rows.slice(start, start + 100)} start={start} />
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

export function DocumentPreview({ file, onOpen }: {
  file: Extract<DocumentRead, { kind: "document" }>; onOpen: () => void;
}) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<ParsedDocument>();
  const [page, setPage] = useState(0);
  const [pdfError, setPdfError] = useState<PreviewError>();
  useEffect(() => {
    if (file.format === "pdf") return;
    let worker: Worker;
    let timer: ReturnType<typeof setTimeout>;
    let done = false;
    function dispose() {
      done = true;
      clearTimeout(timer);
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
      worker.postMessage([file.format, file.bytes]);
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
  if (file.format === "pdf") return <PdfPreview bytes={file.bytes} onError={setPdfError} controls={PageControls} />;
  if (!preview || preview.kind === "error") return <div role="status" className="file-tree-note">{t("panel.files.loading")}</div>;
  if (preview.kind === "tables") return <Workbook sheets={preview.sheets} />;
  return <>
    <div className="document-toolbar">
      <span>{t("panel.files.readingView")}</span>
      {preview.kind === "slides" && <PageControls page={page} count={preview.slides.length} change={setPage} />}
    </div>
    <Page key={page} blocks={preview.kind === "word" ? preview.blocks : preview.slides[page]} images={preview.images} />
  </>;
}
