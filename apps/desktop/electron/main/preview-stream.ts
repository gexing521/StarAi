import { open, realpath, stat } from "node:fs/promises";
import { relative } from "node:path";
import { parseByteRange } from "@pi-desktop/shared";

const CHUNK_BYTES = 256 * 1024;

export function mediaNotFound(): Response {
  return new Response(null, { status: 404, headers: { "x-content-type-options": "nosniff" } });
}

/** Serve just the requested bytes. Each pull owns at most one bounded read. */
export function previewStream(
  request: Request, size: number, mime: string,
  read: (offset: number, length: number) => Promise<Uint8Array>,
  dispose?: () => Promise<void>,
): Response {
  const header = request.headers.get("range");
  const range = parseByteRange(header, size);
  const headers = new Headers({
    "accept-ranges": "bytes",
    "content-type": mime,
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
  });
  if (header !== null && !range) {
    headers.set("content-range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  let offset = range?.start ?? 0;
  const end = range?.end ?? size - 1;
  headers.set("content-length", String(end - offset + 1));
  if (range) headers.set("content-range", `bytes ${offset}-${end}/${size}`);
  const status = range ? 206 : 200;
  if (request.method === "HEAD") return new Response(null, { status, headers });

  let closed = false;
  let pending: ReadableStreamDefaultController<Uint8Array>;
  const release = async () => {
    if (closed) return;
    closed = true;
    request.signal.removeEventListener("abort", abort);
    await dispose?.();
  };
  const abort = () => {
    if (closed) return;
    // Abort may arrive while a filesystem or plugin range read is in flight.
    // Settle the consumer immediately even if that read cannot be cancelled.
    pending.error(request.signal.reason);
    void release().catch(() => {});
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      pending = controller;
      request.signal.addEventListener("abort", abort, { once: true });
      if (request.signal.aborted) abort();
    },
    async pull(controller) {
      if (closed) return;
      try {
        const length = Math.min(CHUNK_BYTES, end - offset + 1);
        const bytes = await read(offset, length);
        if (closed) return;
        if (!bytes.length || bytes.length > length) throw new Error("File changed during preview");
        offset += bytes.length;
        controller.enqueue(bytes);
        if (offset > end) {
          controller.close();
          await release();
        }
      } catch (error) {
        if (!closed) controller.error(error);
        await release();
      }
    },
    cancel: release,
  });
  return new Response(stream, { status, headers });
}

/** Open the already-authorized real file. A renamed symlink cannot inherit the URL. */
export async function streamPreviewFile(request: Request, target: string, mime: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  }
  try {
    if (relative(target, await realpath(target))) return mediaNotFound();
    const info = await stat(target);
    if (!info.isFile() || info.size <= 0 || !Number.isSafeInteger(info.size)) return mediaNotFound();
    const handle = await open(target, "r");
    let streaming = false;
    try {
      const opened = await handle.stat();
      if (opened.dev !== info.dev || opened.ino !== info.ino || opened.size !== info.size ||
          relative(target, await realpath(target))) return mediaNotFound();
      const result = previewStream(request, info.size, mime, async (offset, length) => {
        const buffer = Buffer.allocUnsafe(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        return buffer.subarray(0, bytesRead);
      }, () => handle.close());
      streaming = result.body !== null;
      return result;
    } finally {
      if (!streaming) await handle.close();
    }
  } catch {
    return mediaNotFound();
  }
}
