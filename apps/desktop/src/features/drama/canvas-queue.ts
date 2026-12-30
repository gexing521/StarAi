import { canvasFileKind, canvasSourceIds, normalizeCanvasMediaOutput, type CanvasOwner } from "@pi-desktop/shared";
import { api } from "../../lib/api";
import type { Card } from "./canvas-graph";
import { canvasReason } from "./canvas-feedback";

type Queue = {
  owner: CanvasOwner;
  live: () => boolean;
  find: (id: string) => Card | undefined;
  patch: (id: string, change: Partial<Card>) => void;
  persist: () => Promise<void>;
};

/** Resolve dependencies at dispatch time. A failed frame must never become a text-only clip. */
export async function runCanvasJobs(cards: Card[], queue: Queue) {
  const { owner, patch, live } = queue;
  let completed = 0;
  for (const card of cards) {
    const { id, job } = card;
    if (!job) continue;
    const skip = () => patch(id, { status: "skipped", problem: "skipped", startedAt: undefined });
    if (!live()) { skip(); continue; }
    const sources = canvasSourceIds(job).map(queue.find);
    if (!sources.every((source): source is Card => source?.status === "ready" &&
      (job.sources ? !!source.path : !!(source.text || source.path)))) {
      patch(id, { status: "failed", problem: "reference", startedAt: undefined });
      continue;
    }
    const { kind, prompt, model, ratio, seconds, instrumental } = job;
    const inputs = job.sources ? { references: sources.map(source => source.path!) } : { reference: sources[0]?.path };
    let submitted = false;
    let path: string;
    let cost: number | undefined;
    try {
      if (kind === "image") {
        patch(id, { status: "running", startedAt: Date.now() });
        submitted = true;
        const out = normalizeCanvasMediaOutput(
          await api.canvasImage({ ...owner, prompt, model, aspectRatio: ratio!, ...inputs }),
        );
        path = out.path;
        cost = out.cost;
      } else {
        const quote = await api.canvasQuote({ ...owner, kind, model, prompt, ...inputs,
          ...(kind === "video" ? { ratio, seconds } : kind === "music" ? { instrumental } : {}) });
        if (!live()) { skip(); continue; }
        const quotedCost = quote.unit === "request"
          ? quote.price
          : quote.seconds
            ? Number((quote.price * quote.seconds).toFixed(6))
            : undefined;
        patch(id, {
          status: "running",
          startedAt: Date.now(),
          ...(quotedCost !== undefined ? { cost: quotedCost } : {}),
        });
        submitted = true;
        const out = normalizeCanvasMediaOutput(await api.canvasRender({ ...owner, token: quote.token }));
        path = out.path;
        cost = out.cost ?? quotedCost;
      }
      if (canvasFileKind(path) !== kind) throw Error("Unexpected media result");
    } catch (error) {
      const code = (error as { code?: string })?.code;
      const problem = code === "CANVAS_VIDEO_IMAGE_COUNT" ? "imageCount" : code === "CANVAS_REFERENCE_UNAVAILABLE" ? "reference"
        : submitted && code !== "CANVAS_QUOTE_EXPIRED" ? "failed" : "quote";
      patch(id, {
        status: "failed",
        startedAt: undefined,
        problem,
        reason: canvasReason(error, submitted ? "generation" : "quote"),
      });
      continue;
    }
    patch(id, {
      status: "ready",
      path,
      startedAt: undefined,
      ...(cost !== undefined ? { cost } : {}),
      problem: undefined,
      reason: undefined,
    });
    completed++;
    await queue.persist();
  }
  return completed;
}
