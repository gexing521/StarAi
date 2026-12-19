import type { Api, Model } from "@earendil-works/pi-ai";
import { isStarAiProviderId } from "@pi-desktop/shared";
import { isRecord } from "./agent-messages.js";

const SUMMARY_LIMIT = 16_384;

/** Keep the newest summaries bounded even on an employee with many tool rounds. */
export function joinSummaries(previous: string, current: string) {
  const value = previous && current ? `${previous}\n\n${current}` : previous || current;
  if (value.length <= SUMMARY_LIMIT) return value;
  const tail = value.slice(-SUMMARY_LIMIT);
  const boundary = tail.indexOf("\n\n");
  return boundary >= 0 ? tail.slice(boundary + 2) : tail.replace(/^[\uDC00-\uDFFF]/, "");
}

/**
 * A normalized thinking block can mix public summaries, private reasoning and
 * opaque replay data. Accept only the adapter's explicit summary channels,
 * never a generic reasoning delta, raw signature or a redacted block.
 */
export function publicSummaryObserver(model: Model<Api>, providerId: string, publish: (summary: string) => void) {
  const responses = ["openai-responses", "azure-openai-responses", "openai-codex-responses"].includes(model.api);
  const summarizedClaude = /(?:^|\/)claude-(?:(?:opus|sonnet|haiku)-)?(?:[4-9]|\d{2,})(?:[.-]|$)/i.test(model.id);
  const claude = model.api === "anthropic-messages" && summarizedClaude;
  const chat = model.api === "openai-completions";
  // The managed Claude converter maps the returned thinking summary to this
  // field. The same field on an arbitrary compatible endpoint is not a summary.
  const relayClaude = chat && summarizedClaude && isStarAiProviderId(providerId) &&
    /^http:\/\/127\.0\.0\.1:\d+\/v1\/?$/.test(model.baseUrl);
  if (!responses && !claude && !chat) return undefined;
  const blocks = new Map<number, Map<number, string>>();
  let previous = "";
  const update = (index: number, part: number, text: string, append = false) => {
    let parts = blocks.get(index);
    if (!parts) {
      if (blocks.size >= 64) return;
      parts = new Map();
      blocks.set(index, parts);
    }
    if (parts.size >= 64 && !parts.has(part)) return;
    parts.set(part, ((append ? parts.get(part) ?? "" : "") + text).slice(0, SUMMARY_LIMIT));
    const summary = Array.from(blocks.values(), block => [...block.values()].filter(Boolean).join("\n\n"))
      .filter(Boolean).join("\n\n").slice(0, SUMMARY_LIMIT);
    if (summary === previous) return;
    previous = summary;
    try { publish(summary); } catch { /* Observers never fail a request. */ }
  };
  return (event: unknown) => {
    if (!isRecord(event)) return;
    if (chat) {
      const choice = Array.isArray(event.choices) ? event.choices[0] : undefined;
      if (!isRecord(choice) || (choice.index !== undefined && choice.index !== 0) || !isRecord(choice.delta)) return;
      const delta = choice.delta;
      if (relayClaude && typeof delta.reasoning_content === "string") {
        update(0, 0, delta.reasoning_content, true);
      } else if (Array.isArray(delta.reasoning_details)) {
        for (const detail of delta.reasoning_details) {
          if (isRecord(detail) && detail.type === "reasoning.summary" && typeof detail.summary === "string") {
            update(0, 0, detail.summary, true);
          }
        }
      }
      return;
    }
    const index = claude ? event.index : event.output_index;
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) return;
    if (claude) {
      const block = event.content_block;
      if (event.type === "content_block_start" && isRecord(block) && block.type === "thinking" && !block.redacted) {
        update(index, 0, typeof block.thinking === "string" ? block.thinking : "");
      } else if (event.type === "content_block_delta" && blocks.has(index) && isRecord(event.delta) &&
          event.delta.type === "thinking_delta" && typeof event.delta.thinking === "string") {
        update(index, 0, event.delta.thinking, true);
      }
      return;
    }
    if (event.type === "response.output_item.done" && isRecord(event.item) && event.item.type === "reasoning" && Array.isArray(event.item.summary)) {
      const summary = event.item.summary.filter(isRecord).flatMap(part =>
        part.type === "summary_text" && typeof part.text === "string" ? [part.text] : []).join("\n\n");
      blocks.get(index)?.clear();
      update(index, 0, summary);
      return;
    }
    const part = event.summary_index;
    if (typeof part !== "number" || !Number.isSafeInteger(part) || part < 0) return;
    if (event.type === "response.reasoning_summary_text.delta" && typeof event.delta === "string") {
      update(index, part, event.delta, true);
    } else if (event.type === "response.reasoning_summary_text.done" && typeof event.text === "string") {
      update(index, part, event.text);
    }
  };
}
