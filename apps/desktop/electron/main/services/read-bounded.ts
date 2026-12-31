// Shared by the generation transports and the authenticated canvas export path.
export async function readBounded(response: Response, maxBytes: number): Promise<Uint8Array> {
  function tooLarge() {
    return Object.assign(new Error("Generated media exceeds the size limit."), { errorCode: "MEDIA_TOO_LARGE" });
  }
  const length = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(length) && length > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) throw Object.assign(new Error("Empty media response."), { errorCode: "MEDIA_INVALID_RESPONSE" });
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}
