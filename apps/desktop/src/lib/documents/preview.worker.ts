import { parseDocument, type ParsedDocument } from "./parse.ts";

import { receiveDocumentSource, type WorkerSource } from "./worker-source";

self.onmessage = async ({ data }: MessageEvent<[Parameters<typeof parseDocument>[0], Uint8Array | WorkerSource]>) => {
  let result: ParsedDocument;
  try {
    const [format, input] = data;
    result = await parseDocument(format, input instanceof Uint8Array ? input : receiveDocumentSource(input));
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    result = { kind: "error", reason: message === "limit" || message === "encrypted" ? message : "invalid" };
  }
  self.postMessage(result);
};
