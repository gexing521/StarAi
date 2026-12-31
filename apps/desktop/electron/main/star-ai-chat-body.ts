import { promisify } from "node:util";
import { constants, gzip } from "node:zlib";

const compress = promisify(gzip);
const minGzipBytes = 64 * 1024;

export type StarAiChatTiming = {
  requestBytes: number;
  wireBytes: number;
  encoding: "identity" | "gzip";
  compressionFailed?: true;
  authMs: number;
  serializeMs: number;
  compressMs: number;
  dispatchedAt: number;
  headersMs: number;
  status: number;
  replay: boolean;
  requestId?: string;
};

/** Only the first-party chat endpoint accepts this encoding. Keep the body reusable for a proven expiry. */
export async function encodeStarAiChat(json: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const requestBytes = Buffer.byteLength(json);
  const plain = { body: json, encoding: "identity" as const, requestBytes, wireBytes: requestBytes };
  if (requestBytes < minGzipBytes) return plain;
  try {
    const options = { level: constants.Z_BEST_SPEED, signal };
    const compressed = await compress(json, options);
    signal.throwIfAborted();
    return compressed.byteLength < requestBytes
      ? { body: compressed, encoding: "gzip" as const, requestBytes, wireBytes: compressed.byteLength }
      : plain;
  } catch {
    signal.throwIfAborted();
    // No network I/O has occurred. Never make a second POST to negotiate encoding.
    return { ...plain, compressionFailed: true as const };
  }
}
