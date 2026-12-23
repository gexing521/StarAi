/**
 * Adapted from Valen-Team/open-skydive, desktop/ocr.mjs (Apache-2.0),
 * 752c021c1925e1715545ac5c176bc69e6d76a9f5. See the desktop licenses directory.
 * Modified for typed accessibility + native OCR observations and grant checks.
 */
import type { ComputerNode, ComputerRect } from "@pi-desktop/shared";
import type { Observation } from "./prompt.js";

export function isOcrNode(node: ComputerNode): boolean {
  return node.source === "ocr" || node.uid.startsWith("ocr:");
}

// Match names only, never editable values or substrings. Include disabled
// matches in the ambiguity check so a different control cannot win by default.
export function matchingLabels(label: string, nodes: readonly ComputerNode[]): ComputerNode[] {
  const clean = (text: string) => text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  const name = clean(label);
  return name ? nodes.filter((node) => node.label && clean(node.label) === name) : [];
}

function sameBounds(a: ComputerRect, b: ComputerRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** Compare the bound window independently of permission to share pixels. */
export function matchesScope(frame: Observation, original: Observation): boolean {
  const { grant, inspection } = frame;
  return grant.state === "active" && !grant.paused && grant.appKey === original.grant.appKey
    && !!grant.grantId && !!grant.targetId
    && grant.grantId === original.grant.grantId && grant.sessionId === original.grant.sessionId
    && grant.targetId === original.grant.targetId && grant.revision === original.inspection.revision
    && inspection.grantId === grant.grantId && inspection.revision === grant.revision
    && !inspection.secureInput && sameBounds(inspection.bounds, original.inspection.bounds)
    && sameBounds(grant.bounds, inspection.bounds);
}

export function matchesFrame(frame: Observation, original: Observation): boolean {
  return frame.grant.capture === "a11y-and-pixels" && !!frame.capture?.base64 && matchesScope(frame, original);
}

/** Re-read the full window, never the zoom cache. OCR uids are frame-local. */
export async function verifyOcrTarget(
  node: ComputerNode,
  original: Observation,
  observe: () => Promise<Observation>,
): Promise<boolean> {
  if (!node.label || !node.bounds || !matchesFrame(original, original)) return false;
  if (matchingLabels(node.label, original.inspection.nodes).length !== 1) return false;
  const fresh = await observe();
  if (fresh.zoomRect || !matchesFrame(fresh, original)) return false;
  const matches = matchingLabels(node.label, fresh.inspection.nodes);
  if (matches.length !== 1 || !isOcrNode(matches[0]) || !matches[0].enabled) return false;
  const box = matches[0].bounds;
  if (!box) return false;
  // Open Skydive allows two units of rounding on the 0..1000 grid. Also
  // require that the original point remains inside the fresh text box.
  const { width, height } = original.inspection.bounds;
  const x = node.bounds.x + node.bounds.width / 2;
  const y = node.bounds.y + node.bounds.height / 2;
  return x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height
    && Math.abs(x - (box.x + box.width / 2)) <= width * 0.002
    && Math.abs(y - (box.y + box.height / 2)) <= height * 0.002;
}
