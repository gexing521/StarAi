import type { FsPreviewRequest, FsPreviewResult } from "@pi-desktop/shared";

export type PreviewSource = {
  size: number;
  read: (offset: number, length: number) => Promise<Uint8Array>;
};

export const TEXT_PAGE_BYTES = 128 * 1024;
const IPC_CHUNK = 1024 * 1024;

/** A source belongs to one resolved file revision, even across a workspace change. */
export function previewSource(
  request: FsPreviewRequest,
  descriptor: Extract<FsPreviewResult, { kind: "paged" }>,
  invoke: (input: FsPreviewRequest) => Promise<FsPreviewResult>,
): PreviewSource {
  const { size, revision } = descriptor;
  return {
    size,
    async read(offset, length) {
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
          offset < 0 || offset > size || length < 0 || length > 8 * IPC_CHUNK) throw new Error("Invalid preview read");
      const count = Math.min(length, size - offset);
      const bytes = new Uint8Array(count);
      for (let i = 0; i < count; i += IPC_CHUNK) {
        const n = Math.min(IPC_CHUNK, count - i);
        const part = await invoke({ ...request, revision, offset: offset + i, length: n });
        if (part.kind !== "chunk" || part.bytes.length !== n) throw new Error("Preview file changed");
        bytes.set(part.bytes, i);
      }
      return bytes;
    },
  };
}

/** A split UTF-8 code point belongs to the page on which its first byte occurs. */
export async function decodeTextPage(source: PreviewSource, page: number): Promise<string> {
  const offset = page * TEXT_PAGE_BYTES;
  const data = await source.read(offset, Math.min(source.size - offset, TEXT_PAGE_BYTES + 3));
  const boundary = (i: number) => {
    while (i < data.length && (data[i] & 0xc0) === 0x80) i++;
    return i;
  };
  const start = offset ? boundary(0) : 0;
  const end = boundary(TEXT_PAGE_BYTES);
  return new TextDecoder("utf-8", { ignoreBOM: offset > 0 }).decode(data.subarray(start, end));
}
