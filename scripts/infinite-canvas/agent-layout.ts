// Applied inside the editor's existing Agent transaction. All coordinates are
// in canvas units, independent of zoom, selection and the current viewport.
type Point = { x: number; y: number };
type Card = {
  id: string;
  type: string;
  position: Point;
  width: number;
  height: number;
  metadata?: { groupId?: string; prompt?: string; storageKey?: string };
};
type Edge = { fromNodeId: string; toNodeId: string };
const columnGap = 120;
export const rowGap = 64;

// Generated files resize around their center. Reserve the same row height for
// a shot and its future video, which can grow to 420 high. A draft can get
// its prompt later via run_generation. Imported media keeps its actual size.
function bounds(node: Card) {
  const generated = !node.metadata?.storageKey || node.metadata.prompt !== undefined;
  const image = generated && node.type === "image";
  const video = generated && node.type === "video";
  const width = Math.max(node.width, image ? 340 : video ? 420 : 0);
  const height = Math.max(node.height, image || video ? 420 : 0);
  const left = node.position.x + (node.width - width) / 2;
  const top = node.position.y + (node.height - height) / 2;
  // Restore the draft's top edge when appending after a result has resized.
  const rowTop = node.position.y + (image ? node.height - 240 : video ? node.height - 236 : 0) / 2;
  return { left, top, right: left + width, bottom: top + height, width, height, rowTop };
}

export function appendOrigin(nodes: readonly Card[]): Point {
  let right = -Infinity;
  let top = Infinity;
  for (const node of nodes) {
    const box = bounds(node);
    if (box.right > right) {
      right = box.right;
      top = box.rowTop;
    } else if (box.right === right) top = Math.min(top, box.rowTop);
  }
  return nodes.length ? { x: right + columnGap, y: top } : { x: 0, y: 0 };
}

export function placeAgentNode(node: Card, nodes: readonly Card[], links: readonly Edge[]): Point {
  const sources = new Set(links.filter(edge => edge.toNodeId === node.id).map(edge => edge.fromNodeId));
  // A shared character reference may be several columns behind the shot.
  // Follow the rightmost inputs so the shot and its video stay on one row.
  const parents = sources.size ? nodes.filter(item => sources.has(item.id)) : [];
  const slot = bounds(node);
  if (!parents.length) {
    const origin = appendOrigin(nodes);
    return { x: origin.x + (slot.width - node.width) / 2, y: origin.y };
  }
  const groups = new Set(parents.map(item => item.metadata?.groupId).filter(Boolean));
  let right = -Infinity;
  let first = Infinity;
  let last = -Infinity;
  for (const parent of parents) {
    const box = bounds(parent);
    const center = parent.position.y + parent.height / 2;
    if (box.right > right) {
      right = box.right;
      first = last = center;
    } else if (box.right === right) {
      first = Math.min(first, center);
      last = Math.max(last, center);
    }
  }
  // A reference inside a group must not place its results inside the frame.
  for (const item of nodes) if (groups.has(item.id)) right = Math.max(right, item.position.x + item.width);

  const left = right + columnGap;
  let top = (first + last - slot.height) / 2;
  // Keep x fixed. Skip only blocked intervals in this column, including
  // groups and earlier additions in the same batch. Never move old nodes.
  const blocked = nodes.map(bounds).filter(box =>
    box.left < left + slot.width + rowGap && box.right + rowGap > left,
  ).sort((a, b) => a.top - b.top);
  for (const box of blocked) {
    if (top + slot.height + rowGap <= box.top) break;
    top = Math.max(top, box.bottom + rowGap);
  }
  return { x: left + (slot.width - node.width) / 2, y: top + (slot.height - node.height) / 2 };
}
