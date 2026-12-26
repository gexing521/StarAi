import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFWorker, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PreviewSource } from "../../lib/documents/range-source";
import type { PreviewError } from "../../lib/documents/parse";
import type { PageControls } from "./DocumentPreview";

export function PdfPreview({ bytes, onError, controls: Controls }: {
  bytes: Uint8Array | PreviewSource; onError: (reason: PreviewError) => void; controls: typeof PageControls;
}) {
  const { t } = useTranslation();
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(0);
  const [ready, setReady] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let disposed = false;
    let task: PDFDocumentLoadingTask | undefined;
    let port: Worker | undefined;
    let worker: PDFWorker | undefined;
    const timer = setTimeout(() => onError("limit"), 15000);
    void import("pdfjs-dist").then(async (pdfjs) => {
      if (disposed) return;
      // Supplying a real port prevents PDF.js from silently falling back to
      // parsing on the UI thread when running under file://.
      port = new Worker(workerUrl, { type: "module" });
      port.onerror = () => { if (!disposed) onError("invalid"); };
      worker = pdfjs.PDFWorker.create({ port, verbosity: 0 });
      const range = bytes instanceof Uint8Array ? null : new pdfjs.PDFDataRangeTransport(bytes.size, null);
      if (range && !(bytes instanceof Uint8Array)) {
        range.requestDataRange = (begin, end) => {
          void bytes.read(begin, end - begin).then(data => {
            if (!disposed) range.onDataRange(begin, data);
          }).catch(() => { if (!disposed) onError("invalid"); });
        };
      }
      task = pdfjs.getDocument({
        ...(bytes instanceof Uint8Array ? { data: bytes.slice() } : {
          range: range!, length: bytes.size, rangeChunkSize: 256 * 1024, disableStream: true, disableAutoFetch: true,
        }),
        worker, useWorkerFetch: false, useWasm: false, enableXfa: false,
        cMapUrl: new URL("./document-assets/cmaps/", document.baseURI).href,
        standardFontDataUrl: new URL("./document-assets/standard_fonts/", document.baseURI).href,
        maxImageSize: 16000000, canvasMaxAreaInBytes: 64000000, verbosity: 0,
      });
      task.onPassword = () => { if (!disposed) onError("encrypted"); };
      const loaded = await task.promise;
      if (!disposed) setPdf(loaded);
    }).catch(() => {
      if (!disposed) onError("invalid");
    }).finally(() => clearTimeout(timer));
    return () => {
      disposed = true;
      clearTimeout(timer);
      void task?.destroy().catch(() => { /* The parser port may already be gone. */ });
      worker?.destroy();
      port?.terminate();
    };
  }, [bytes, onError]);

  useEffect(() => {
    const target = canvas.current;
    if (!pdf || !target) return;
    let disposed = false;
    let drawing: RenderTask | undefined;
    const timer = setTimeout(() => onError("limit"), 15000);
    void pdf.getPage(page + 1).then(async (sheet) => {
      if (disposed) return;
      const { width, height } = sheet.getViewport({ scale: 1 });
      const scale = Math.min(2.5, 2800 / Math.max(width, height));
      const viewport = sheet.getViewport({ scale });
      if (!(viewport.width >= 1 && viewport.height >= 1)) throw new Error("Invalid PDF page");
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      drawing = sheet.render({ canvas: target, viewport, annotationMode: 0 });
      await drawing.promise;
      sheet.cleanup();
      if (!disposed) setReady(true);
    }).catch(() => {
      if (!disposed) onError("invalid");
    }).finally(() => clearTimeout(timer));
    return () => {
      disposed = true;
      clearTimeout(timer);
      drawing?.cancel();
    };
  }, [pdf, page, onError]);
  return <>
    {pdf && <Controls page={page} count={pdf.numPages} change={(next) => { setReady(false); setPage(next); }} />}
    {!ready && <div role="status" className="file-tree-note">{t("panel.files.loading")}</div>}
    <div className="document-scroll" key={page}>
      <canvas hidden={!ready} ref={canvas} aria-label={t("panel.files.preview")} />
    </div>
  </>;
}
