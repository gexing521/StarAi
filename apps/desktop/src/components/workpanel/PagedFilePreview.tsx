import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { documentFormat, type FsPreviewRequest, type FsPreviewResult } from "@pi-desktop/shared";
import { api } from "../../lib/api";
import { decodeTextPage, previewSource, TEXT_PAGE_BYTES, type PreviewSource } from "../../lib/documents/range-source";
import { SourcePageControls } from "./FileSourceView";
import { DocumentPreview } from "./DocumentPreview";

type PagedFile = {
  kind: "paged";
  size: number;
  source: PreviewSource;
  format?: "pdf" | "xlsx" | "docx" | "pptx";
};

export async function openPagedFile(request: FsPreviewRequest): Promise<
  PagedFile | Extract<FsPreviewResult, { kind: "image" | "binary" }>
> {
  const result = await api.fsReadPreviewRange(request);
  if (result.kind === "chunk") throw new Error("Missing file descriptor");
  if (result.kind !== "paged") return result;
  const format = documentFormat(request.path, request.mimeType);
  const source = previewSource(request, result, api.fsReadPreviewRange);
  return {
    kind: "paged", size: result.size, source,
    format: format === "md" || format === "csv" || format === "tsv" ? undefined : format,
  };
}

export function PagedFilePreview({ file, onOpen }: { file: PagedFile; onOpen: () => void }) {
  const document = useMemo(() => file.format && { ...file, format: file.format }, [file]);
  if (document) return <DocumentPreview file={document} onOpen={onOpen} />;
  return <PagedText source={file.source} />;
}

function PagedText({ source }: { source: PreviewSource }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<{ page: number; text?: string }>();
  const count = Math.ceil(source.size / TEXT_PAGE_BYTES);
  useEffect(() => {
    let active = true;
    void decodeTextPage(source, page).then(
      text => { if (active) setResult({ page, text }); },
      () => { if (active) setResult({ page }); },
    );
    return () => { active = false; };
  }, [page, source]);
  return <>
    <SourcePageControls page={page} count={count} change={setPage} />
    {result?.page === page && result.text !== undefined
      ? <pre key={page} className="file-viewer-paged-text">{result.text}</pre>
      : <div role="status" className="file-tree-note">{t(result?.page === page ? "panel.files.error" : "panel.files.loading")}</div>}
  </>;
}
