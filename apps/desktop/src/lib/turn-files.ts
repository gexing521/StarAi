import { linkedOutputs, safeOutputPath, type ReviewChange, type UiMessage } from "@pi-desktop/shared";
import { reviewChangeFromMessage } from "./workspace-review";

type OutputFile = { root: string; path: string };
type Output = { ref: string; candidate?: OutputFile; previewed: boolean };
export type TurnFiles = { changes: readonly ReviewChange[]; outputs: readonly Output[] };

const leaf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const extension = (path: string) => path.slice(path.lastIndexOf(".")).toLowerCase();

/** Reconcile only recorded mutations. A virtual destination or its label is
 * never write evidence. A candidate still needs a fresh host lookup on click. */
export function turnFiles(tools: readonly UiMessage[], answer: string): TurnFiles {
  const changes: ReviewChange[] = [];
  const refs = linkedOutputs(answer, true);
  const files = new Map<string, OutputFile>();
  let latest: OutputFile | undefined;
  let preview: OutputFile | undefined;
  for (const message of tools) {
    const change = reviewChangeFromMessage(message);
    if (change) changes.push(change);
    if (!refs.length) continue;
    if (change?.root) {
      const root = change.root.replaceAll("\\", "/").replace(/\/+$/, "");
      const written = change.path.replaceAll("\\", "/");
      const path = written.startsWith(`${root}/`) ? written.slice(root.length + 1) : written;
      if (!safeOutputPath(path)) continue;
      const key = `${root}/${path}`;
      files.delete(key);
      latest = undefined;
      preview = undefined;
      if (change.state === "active" && change.status !== "deleted") {
        latest = { root, path };
        files.set(key, latest);
      }
    }
    if (message.role !== "tool" || message.toolName !== "BrowserPreview") continue;
    const args = message.toolArgs;
    preview = latest && message.toolStatus === "success" && args && typeof args === "object" &&
      "path" in args && args.path === latest.path ? latest : undefined;
  }
  const active = [...files.values()];
  const outputs = refs.map(ref => {
    const named = active.filter(file => leaf(file.path) === leaf(ref));
    const compatible = active.filter(file => extension(file.path) === extension(ref));
    const single = refs.length === 1;
    const previewed = single && !!preview && compatible.includes(preview) && linkedOutputs(answer).includes(ref) &&
      (!named.length || (named.length === 1 && named[0] === preview));
    const candidate = previewed ? preview : named.length === 1 ? named[0]
      : single && compatible.length === 1 ? compatible[0] : undefined;
    return { ref, candidate, previewed };
  });
  return { changes, outputs };
}
