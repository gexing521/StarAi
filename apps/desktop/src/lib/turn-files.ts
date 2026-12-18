import { linkedOutputs, safeOutputPath, type ReviewChange, type UiMessage } from "@pi-desktop/shared";
import { reviewChangeFromMessage } from "./workspace-review";

type OutputFile = { root: string; path: string };
type Output = { ref: string; candidate?: OutputFile; previewed: boolean };
export type TurnFiles = {
  changes: readonly ReviewChange[];
  outputs: readonly Output[];
  evidenceFor?: (ref: string) => string[];
  hasDeliveries?: boolean;
};

const leaf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const extension = (path: string) => path.slice(path.lastIndexOf(".")).toLowerCase();

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function clean(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 512 || /[\p{Cc}]/u.test(value)) return;
  const path = value.replaceAll("\\", "/").replace(/^\.\//, "");
  const body = path.replace(/^(?:[a-z]:)?\//i, "");
  if (body.includes(":") || body.startsWith("~") || body.split("/").some(p => !p || p === "." || p === "..")) return;
  return path;
}

/** Rebuild on history load from durable tool rows, never command text or stdout.
 * Observations help locate an existing file but do not prove a delivery. */
function collectEvidence(tools: readonly UiMessage[], changes: ReviewChange[]) {
  const paths = new Set<string>();
  const delivered = new Set<string>();
  function add(value: unknown, produced: boolean) {
    const path = clean(value);
    if (!path) return;
    paths.add(path);
    if (produced) delivered.add(path);
  }
  for (const message of tools) {
    if (message.role !== "tool" || message.toolStatus !== "success" || message.isError || message.parentToolCallId) continue;
    const change = reviewChangeFromMessage(message);
    const result = record(message.toolResult);
    const details = record(result?.details) ?? result;
    if (change) {
      changes.push(change);
      const path = clean(change.path);
      if (!path) continue;
      const full = change.root && !/^(?:[a-z]:)?\//i.test(path)
        ? clean(`${change.root.replace(/[\\/]+$/, "")}/${path}`) : path;
      if (!full) continue;
      if (change.state === "active" && change.status !== "deleted") add(full, true);
      else {
        paths.delete(full);
        paths.delete(path);
        delivered.delete(full);
      }
    } else if (message.toolName === "Read" || message.toolName === "BrowserPreview") {
      const args = record(message.toolArgs);
      const requested = args?.path ?? args?.file_path;
      const absolute = typeof requested === "string" && /^(?:[a-z]:)?[\\/]/i.test(requested);
      add(absolute ? requested : details?.path ?? requested, false);
    } else if (message.toolName === "GenerateImages" && details?.kind === "generated-images" && Array.isArray(details.results)) {
      for (const item of details.results) if (record(item)?.status === "succeeded") add(record(item)?.path, true);
    } else if (message.toolName === "GenerateVideo" && details?.kind === "generated-video") {
      const video = record(details.result);
      if (video?.status === "succeeded") add(video.path, true);
    } else if (message.toolName === "GenerateAudio" && details?.kind === "generated-audio" && Array.isArray(details.files)) {
      for (const item of details.files) add(record(item)?.path, true);
    } else if (Array.isArray(details?.outputFiles) && (details.exitCode == null || details.exitCode === 0)) {
      for (const item of details.outputFiles.slice(0, 64)) add(record(item)?.path ?? item, true);
    }
  }
  return {
    hasDeliveries: delivered.size > 0,
    evidenceFor(ref: string) {
      const tail = clean(ref);
      if (!tail || /^(?:[a-z]:)?\//i.test(tail)) return [];
      const matches = [...paths].filter(path => path === tail || path.endsWith(`/${tail}`));
      return matches.length <= 32 ? matches : [];
    },
  };
}

/** Reconcile only recorded mutations. A virtual destination or its label is
 * never write evidence. A candidate still needs a fresh host lookup on click. */
export function turnFiles(tools: readonly UiMessage[], answer: string): TurnFiles {
  const changes: ReviewChange[] = [];
  const evidence = collectEvidence(tools, changes);
  const refs = linkedOutputs(answer, true);
  const files = new Map<string, OutputFile>();
  let latest: OutputFile | undefined;
  let preview: OutputFile | undefined;
  for (const message of tools) {
    if (!refs.length) break;
    if (message.parentToolCallId || message.isError) continue;
    const change = reviewChangeFromMessage(message);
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
  return { changes, outputs, ...evidence };
}
