import type { ReviewChange, UiMessage } from "@pi-desktop/shared";
import { isHtmlFilePath } from "./chat-links";
import { reviewChangeFromMessage } from "./workspace-review";

export type TurnFiles = {
  changes: readonly ReviewChange[];
  preview?: { ref: string; root: string; path: string };
};

// A provider may advertise a synthetic version instead of the page it opened.
// Only pair a single version URL with the final successful write/preview pair.
export function turnFiles(tools: readonly UiMessage[], answer: string): TurnFiles {
  const changes: ReviewChange[] = [];
  let page: ReviewChange | undefined;
  let previewed = false;
  for (const message of tools) {
    const change = reviewChangeFromMessage(message);
    if (change) changes.push(change);
    if (change && isHtmlFilePath(change.path)) {
      page = change;
      previewed = false;
    }
    if (message.role !== "tool" || message.toolName !== "BrowserPreview") continue;
    const args = message.toolArgs;
    previewed = Boolean(page && message.toolStatus === "success" && args && typeof args === "object" &&
      "path" in args && args.path === page.path);
  }
  if (!previewed || !page?.root || page.state !== "active" || page.status === "deleted" ||
      /[\\:\p{Cc}]/u.test(page.path) || page.path.split("/").some(p => !p || p === "." || p === "..")) return { changes };
  const link = /\]\(qw-file:\/\/workspace\/(artifacts\/\.versions\/[\p{L}\p{N}_.-]+_\d+\.html?)\)/iu.exec(answer);
  if (!link || answer.indexOf("](") !== link.index || answer.indexOf("](", link.index + 2) !== -1) return { changes };
  return { changes, preview: { ref: link[1], root: page.root.replaceAll("\\", "/"), path: page.path } };
}
