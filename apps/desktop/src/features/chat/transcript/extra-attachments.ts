import { isRenderableAttachment, splitInlineContent, type MessageAttachment } from "@pi-desktop/shared";
import { pastedFileName, splitChatText } from "../../../lib/chat-links.ts";

type Renderable = MessageAttachment & { kind: "file" | "image" };

function legacyPasteName(path: string, sessionId?: string) {
  const normalized = path.replaceAll("\\", "/");
  if (!/^(?:\/|[A-Za-z]:\/)/u.test(normalized)) return;
  const old = /^\/scratch\/pasted\/([^/]+)$/u.exec(normalized);
  if (old) return pastedFileName(old[1]);
  const paste = /\/scratch\/([\w-]+)\/pasted\/([^/]+)$/u.exec(normalized);
  if (!paste || (sessionId && paste[1] !== sessionId)) return;
  const name = pastedFileName(paste[2]);
  // A custom data directory also uses the composer's generated prefix.
  if (name !== paste[2] || normalized.includes("/.pi-desktop/scratch/")) return name;
}

/** Older messages kept the paste path in prose but only the blob in metadata.
 * Keep the blob as the preview target even if scratch has since been cleared. */
export function splitMessageAttachments(
  content: string,
  attachments: readonly MessageAttachment[] | undefined,
  workspaceRoot?: string | null,
  options: { sessionId?: string; command?: boolean } = {},
) {
  const files = attachments?.filter(isRenderableAttachment) ?? [];
  const layout = splitInlineContent(content, files);
  if (!layout.trailing.length) return layout;

  // Never infer a position from hidden command expansion or override a
  // recorded placement. An unmatched inlinePath stays in the trailing list.
  const legacy = !options.command && !files.some(file => file.inlinePath) && files.some(file => file.kind === "image");
  const names = new Map<string, Renderable | null>();
  if (legacy) {
    for (const file of files) names.set(file.name, names.has(file.name) ? null : file);
  }
  const paths = new Set<string>();
  const markers = new Map<Renderable, string | null>();
  let offset = 0;
  for (const segment of splitChatText(content, workspaceRoot)) {
    const start = offset;
    offset += segment.text.length;
    if (segment.kind !== "target" || segment.target.kind !== "file") continue;
    const { path, line, directory } = segment.target;
    if (directory) continue;
    paths.add(path);
    if (!legacy || line || !segment.text.startsWith("@")) continue;
    const name = legacyPasteName(path, options.sessionId);
    if (!name || files.some(file => file.ref === path)) continue;
    const file = names.get(name);
    if (file?.kind !== "image" || !/^attachments\/[0-9a-f]{64}$/i.test(file.ref)) continue;
    // The placement helper searches by literal text. An earlier substring
    // or a second matching token makes the intended position ambiguous.
    markers.set(file, markers.has(file) || content.indexOf(segment.text) !== start ? null : segment.text);
  }
  // Match in marker order even when an older row lists the blobs in a
  // different order. Keep unmatched attachments in their stored order.
  const recovered: Renderable[] = [];
  for (const [file, inlinePath] of markers) {
    if (inlinePath && !paths.has(file.ref)) recovered.push({ ...file, inlinePath });
  }
  const placed = recovered.length
    ? splitInlineContent(content, [...recovered, ...files.filter(file => !markers.get(file))])
    : layout;
  return { parts: placed.parts, trailing: placed.trailing.filter(file => !paths.has(file.ref)) };
}

/** The trailing-only projection for callers that do not render inline parts. */
export function getExtraMessageAttachments(
  content: string,
  attachments: readonly MessageAttachment[] | undefined,
  workspaceRoot?: string | null,
) {
  return splitMessageAttachments(content, attachments, workspaceRoot).trailing;
}
