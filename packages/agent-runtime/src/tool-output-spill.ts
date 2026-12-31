import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Bound non-builtin (MCP, plugin, extension) tool outputs before they enter
 * the model transcript. Built-in Rust tools already enforce `BUDGET_SEARCH`
 * (128 KB) and `BUDGET_SHELL` (32 KB + 512 KB scratch spill), while MCP/plugin
 * transports allow up to 4 MB per response.
 */
export const MAX_EXTERNAL_TOOL_RESULT_BYTES = 48 * 1024;
export const MAX_EXTERNAL_TOOL_RESULT_LINES = 800;
export const EXTERNAL_TOOL_SPILL_MAX_BYTES = 4 * 1024 * 1024;
const HEAD_RATIO = 0.35;

let spillSequence = 0;

function safeToolFilenameSegment(toolName: string): string {
  const cleaned = toolName
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "external-tool";
}

function sliceUtf8Start(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  // Walk back to avoid splitting a multi-byte UTF-8 sequence.
  let end = maxBytes;
  while (end > 0 && (buf[end]! & 0b1100_0000) === 0b1000_0000) {
    end -= 1;
  }
  return buf.subarray(0, end).toString("utf8");
}

function sliceUtf8End(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start]! & 0b1100_0000) === 0b1000_0000) {
    start += 1;
  }
  return buf.subarray(start).toString("utf8");
}

function headTailExcerpt(
  text: string,
  maxBytes: number,
  maxLines: number,
): string {
  const headBytes = Math.max(256, Math.floor(maxBytes * HEAD_RATIO));
  const tailBytes = Math.max(256, maxBytes - headBytes);
  const lines = text.split("\n");

  if (lines.length > 1) {
    const headMaxLines = Math.max(1, Math.floor(maxLines * HEAD_RATIO));
    const tailMaxLines = Math.max(1, maxLines - headMaxLines);

    const headParts: string[] = [];
    let usedHeadBytes = 0;
    for (let i = 0; i < lines.length && headParts.length < headMaxLines; i += 1) {
      const line = lines[i]!;
      const cost = Buffer.byteLength(line, "utf8") + (headParts.length > 0 ? 1 : 0);
      if (usedHeadBytes + cost > headBytes) {
        if (headParts.length === 0) {
          headParts.push(sliceUtf8Start(line, headBytes));
        }
        break;
      }
      headParts.push(line);
      usedHeadBytes += cost;
    }

    const tailParts: string[] = [];
    let usedTailBytes = 0;
    for (
      let i = lines.length - 1;
      i >= headParts.length && tailParts.length < tailMaxLines;
      i -= 1
    ) {
      const line = lines[i]!;
      const cost = Buffer.byteLength(line, "utf8") + (tailParts.length > 0 ? 1 : 0);
      if (usedTailBytes + cost > tailBytes) {
        if (tailParts.length === 0) {
          tailParts.push(sliceUtf8End(line, tailBytes));
        }
        break;
      }
      tailParts.push(line);
      usedTailBytes += cost;
    }
    tailParts.reverse();

    const omittedLines = Math.max(0, lines.length - headParts.length - tailParts.length);
    const marker =
      omittedLines > 0
        ? `\n... [${omittedLines} lines omitted] ...\n`
        : "\n... [output truncated] ...\n";
    return `${headParts.join("\n")}${marker}${tailParts.join("\n")}`;
  }

  return `${sliceUtf8Start(text, headBytes)}\n... [output truncated] ...\n${sliceUtf8End(text, tailBytes)}`;
}

export type BoundedExternalToolOutput = {
  text: string;
  truncated: boolean;
  totalBytes: number;
  totalLines: number;
  spillPath?: string;
};

export async function boundExternalToolOutput(opts: {
  text: string;
  toolName: string;
  scratchDir?: string;
  remoteWorkspace?: boolean;
  maxBytes?: number;
  maxLines?: number;
}): Promise<BoundedExternalToolOutput> {
  const maxBytes = opts.maxBytes ?? MAX_EXTERNAL_TOOL_RESULT_BYTES;
  const maxLines = opts.maxLines ?? MAX_EXTERNAL_TOOL_RESULT_LINES;
  const totalBytes = Buffer.byteLength(opts.text, "utf8");
  const totalLines = opts.text.length === 0 ? 0 : opts.text.split("\n").length;

  if (totalBytes <= maxBytes && totalLines <= maxLines) {
    return {
      text: opts.text,
      truncated: false,
      totalBytes,
      totalLines,
    };
  }

  let spillPath: string | undefined;
  if (opts.scratchDir && !opts.remoteWorkspace) {
    try {
      const outDir = join(opts.scratchDir, "tool-output");
      await mkdir(outDir, { recursive: true });
      spillSequence += 1;
      const filename = `${safeToolFilenameSegment(opts.toolName)}-${Date.now()}-${spillSequence}.log`;
      const candidate = join(outDir, filename);
      const toWrite =
        totalBytes > EXTERNAL_TOOL_SPILL_MAX_BYTES
          ? sliceUtf8Start(opts.text, EXTERNAL_TOOL_SPILL_MAX_BYTES)
          : opts.text;
      await writeFile(candidate, toWrite, "utf8");
      spillPath = candidate;
    } catch {
      // Spill is best-effort; still enforce the in-context output cap.
      spillPath = undefined;
    }
  }

  const excerpt = headTailExcerpt(opts.text, maxBytes, maxLines);
  const shownBytes = Buffer.byteLength(excerpt, "utf8");
  const notice = spillPath
    ? `\n\n[Output truncated: showing ${shownBytes} of ${totalBytes} bytes (${totalLines} lines). Full output saved to ${spillPath} — Grep it, or Read it with offset/limit.]`
    : `\n\n[Output truncated: showing ${shownBytes} of ${totalBytes} bytes (${totalLines} lines).]`;

  return {
    text: `${excerpt}${notice}`,
    truncated: true,
    totalBytes,
    totalLines,
    ...(spillPath ? { spillPath } : {}),
  };
}
