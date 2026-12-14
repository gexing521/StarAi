import { parseDocument, type ParsedDocument } from "./parse.ts";

self.onmessage = async ({ data }: MessageEvent<Parameters<typeof parseDocument>>) => {
  let result: ParsedDocument;
  try {
    result = await parseDocument(...data);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    result = { kind: "error", reason: message === "limit" || message === "encrypted" ? message : "invalid" };
  }
  self.postMessage(result);
};
