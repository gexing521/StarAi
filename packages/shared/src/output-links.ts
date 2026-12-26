import { resolvePreviewMediaMime } from "./preview-media.js";

/** Untrusted provider mounts are aliases, never protocols for native navigation. */
const MOUNT = /^(?:sandbox:\/(?:\/\/)?mnt\/data\/|computer:\/\/\/mnt\/user-data\/outputs\/|qw-file:\/\/workspace\/)/i;
const OUTPUT_FILE = /\.(?:html?|pdf|docx|xlsx|pptx|md|txt|csv|tsv|json|svg|png|jpe?g|gif|webp|zip)$/i;

export function safeOutputPath(path: string): boolean {
  return path.length <= 512 && (OUTPUT_FILE.test(path) || !!resolvePreviewMediaMime(path)) &&
    !/[\\:\p{Cc}]/u.test(path) && !path.startsWith("~") &&
    path.split("/").every(part => part && part === part.trim() && part !== "." && part !== "..");
}

/** Decode once, after isolating the mount. Never normalize a traversal into a valid target. */
export function virtualOutputPath(url: string): string | undefined {
  const prefix = MOUNT.exec(url);
  if (!prefix || /[?#]|%2f|%5c/i.test(url)) return;
  try {
    const path = decodeURIComponent(url.slice(prefix[0].length));
    return safeOutputPath(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

/** Conservative delivery evidence, not a Markdown renderer. Ignore examples,
 * line jumps, web URLs and unreferenced definitions. Bound work on long replies. */
export function linkedOutputs(text: string, includeRelative = false): string[] {
  const refs = new Set<string>();
  if (!text.includes("]") || (!includeRelative && !text.includes(":/"))) return [];
  function collect(url: string) {
    const mounted = virtualOutputPath(url);
    if (mounted) refs.add(mounted);
    if (mounted || !includeRelative || /[?#:]|%2f|%5c/i.test(url)) return;
    try {
      const relative = decodeURIComponent(url.replace(/^\.\//, ""));
      if (safeOutputPath(relative)) refs.add(relative);
    } catch {
      // An invalid URI supplies no output evidence.
    }
  }
  const labels = new Set<string>();
  const definitions = new Map<string, string>();
  let fence = "";
  for (const line of text.slice(0, 128_000).split("\n")) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = "";
      continue;
    }
    if (fence || /^(?: {4}|\t)/.test(line)) continue;
    const prose = line.replace(/`[^`\n]*`/g, "");
    const definition = /^ {0,3}\[([^\]]{1,128})\]:\s*(?:<([^>]+)>|(\S+))/.exec(prose);
    if (definition) {
      definitions.set(definition[1].toLowerCase(), definition[2] ?? definition[3]);
      continue;
    }
    for (const link of prose.matchAll(/\]\(\s*(?:<([^>]{1,2048})>|([^\s)]{1,2048}))(?:\s+"[^"\n]*")?\s*\)/g)) {
      collect(link[1] ?? link[2]);
      if (refs.size >= 64) return [...refs];
    }
    for (const link of prose.matchAll(/\]\[([^\]]{1,128})\]/g)) labels.add(link[1].toLowerCase());
  }
  for (const label of labels) {
    collect(definitions.get(label) ?? "");
    if (refs.size >= 64) break;
  }
  return [...refs];
}
