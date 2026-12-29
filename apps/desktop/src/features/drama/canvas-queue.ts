import { canvasFileKind, type CanvasOwner, type CanvasQuote } from "@pi-desktop/shared";
import { api } from "../../lib/api";
import type { Card } from "./canvas-graph";

export type Review = { card: Card; quote: CanvasQuote; referenceTitle?: string; decide: (accepted: boolean) => void };

type Queue = {
  owner: CanvasOwner;
  live: () => boolean;
  find: (id: string) => Card | undefined;
  patch: (id: string, change: Partial<Card>) => void;
  review: (card: Card, quote: CanvasQuote, referenceTitle?: string) => Promise<boolean>;
  persist: () => Promise<void>;
};

/** Resolve dependencies at dispatch time. A failed frame must never become a text-only clip. */
export async function runCanvasJobs(cards: Card[], queue: Queue) {
  const { owner, patch, live } = queue;
  let completed = 0;
  for (const card of cards) {
    const { id, job } = card;
    if (!job) continue;
    const skip = () => patch(id, { status: "skipped", problem: "skipped" });
    if (!live()) { skip(); continue; }
    const source = job.source ? queue.find(job.source) : undefined;
    if (job.source && (source?.status !== "ready" || (!source.text && !source.path))) {
      patch(id, { status: "failed", problem: "reference" });
      continue;
    }
    const { kind, prompt, model, ratio, seconds, instrumental } = job;
    const reference = source?.path;
    let submitted = false;
    let path: string;
    try {
      if (kind === "image") {
        patch(id, { status: "running" });
        submitted = true;
        path = await api.canvasImage({ ...owner, prompt, model, aspectRatio: ratio!, reference });
      } else {
        const quote = await api.canvasQuote({ ...owner, kind, model, prompt, reference,
          ...(kind === "video" ? { ratio, seconds } : kind === "music" ? { instrumental } : {}) });
        if (!live()) { skip(); continue; }
        patch(id, { status: "review" });
        if (!await queue.review(card, quote, source?.title) || !live()) { skip(); continue; }
        patch(id, { status: "running" });
        submitted = true;
        path = await api.canvasRender({ ...owner, token: quote.token });
      }
      if (canvasFileKind(path) !== kind) throw Error("Unexpected media result");
    } catch (error) {
      const expired = (error as { code?: string })?.code === "CANVAS_QUOTE_EXPIRED";
      patch(id, { status: "failed", problem: submitted && !expired ? "failed" : "quote" });
      continue;
    }
    patch(id, { status: "ready", path, problem: undefined });
    completed++;
    await queue.persist();
  }
  return completed;
}
