import {
  CANVAS_DEFAULT_MODELS, canvasFileKind, canvasInputIssue, canvasModel, canvasSourceIds as sourceIds,
  validCanvasBatch, validCanvasDocument,
  type CanvasAction, type CanvasAttachment, type CanvasDocument, type CanvasEdge,
  type CanvasGenerate, type CanvasImportedItem, type CanvasNode, type StudioTurnModels,
} from "@pi-desktop/shared";

export type Card = CanvasNode & {
  status: "ready" | "queued" | "running" | "review" | "failed" | "skipped";
  job?: CanvasGenerate & { model: string };
  reason?: string;
  problem?: "reference" | "imageCount" | "quote" | "failed" | "skipped" | "missing";
};
export type Graph = { nodes: Card[]; edges: CanvasEdge[]; selection: string[]; hidden: string[] };

export const CANVAS_STEP_X = 440;
export const CANVAS_STEP_Y = 330;

export function vacantAt(nodes: Card[], startX = 0, startY = 0, parent?: Card) {
  let x = parent ? parent.x : Math.round(startX);
  let y = parent ? parent.y + CANVAS_STEP_Y : Math.round(startY);
  const originX = x;
  while (nodes.some(n => Math.abs(n.x - x) < 416 && Math.abs(n.y - y) < 306)) {
    if (parent) y += CANVAS_STEP_Y;
    else if (x >= originX + CANVAS_STEP_X * 2) { x = originX; y += CANVAS_STEP_Y; }
    else x += CANVAS_STEP_X;
  }
  return { x, y };
}

function freshSortKey(path: string) {
  const match = /^Canvas\/[a-z]+-(\d{13})-(.+)$/u.exec(path);
  return match ? `${match[1]}:${match[2]}` : `9999999999999:${path}`;
}

function defaultCardTitle(path: string, index: number): string {
  const file = path.split("/").pop() ?? path;
  const generated = /^(image|video|voice|music)-(\d{13})-[0-9a-f-]{36}\.([a-z0-9]+)$/iu.exec(file);
  if (!generated) return file.slice(0, 120);
  const [, kind] = generated;
  const label = kind === "image" ? "Image" : kind === "video" ? "Video" : kind === "voice" ? "Voice" : "Music";
  return `${label} ${String(index + 1).padStart(2, "0")}`;
}

export function restoreCanvas(doc: CanvasDocument | undefined, files: string[]): Graph {
  if (doc && !validCanvasDocument(doc)) throw Error("Invalid canvas");
  const hidden = doc?.hidden ?? [];
  const known = new Set([...hidden, ...(doc?.nodes.map(n => n.path) ?? [])]);
  const available = new Set(files);
  const nodes: Card[] = (doc?.nodes ?? []).map(n => n.path && !available.has(n.path)
    ? { ...n, status: "failed", problem: "missing" } : { ...n, status: "ready" });
  const fresh = [...available].filter(path => !known.has(path) && canvasFileKind(path))
    .sort((a, b) => freshSortKey(a).localeCompare(freshSortKey(b)));
  for (const [idx, path] of fresh.slice(Math.max(0, fresh.length + nodes.length - 200)).entries()) {
    const kind = canvasFileKind(path)!;
    const id = `n${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const title = defaultCardTitle(path, nodes.filter(n => n.kind === kind).length + idx);
    nodes.push({ id, path, kind, title, ...vacantAt(nodes), status: "ready" });
  }
  return { nodes, edges: doc?.edges ?? [], hidden, selection: [] };
}

/** Only writing and completed file bindings survive restart, never a dispatch or approval. */
export function savedCanvas(graph: Graph): CanvasDocument {
  const nodes = graph.nodes.filter(n => n.text || n.path).map(({ id, title, kind, x, y, text, path }) =>
    ({ id, title, kind, x, y, ...(text ? { text } : {}), ...(path ? { path } : {}) }));
  const ids = new Set(nodes.map(n => n.id));
  return { version: 1, nodes, hidden: graph.hidden, edges: graph.edges.filter(e => ids.has(e.from) && ids.has(e.to)) };
}

function requireValid(value: unknown): asserts value {
  if (!value) throw Object.assign(Error("Invalid canvas operation"), { code: "CANVAS_INVALID_PLAN" });
}

function validateSources(action: CanvasGenerate, model: string, sources: Card[]) {
  if (sources.some(source => source.status !== "ready" && source.status !== "queued")) {
    throw Object.assign(Error("Unavailable canvas source"), { code: "CANVAS_REFERENCE_UNAVAILABLE" });
  }
  requireValid(!action.sources || sources.every(source => !source.text));
  requireValid(action.kind === "video" || action.seconds === undefined);
  requireValid(action.kind === "music" || action.instrumental === undefined);
  const code = canvasInputIssue(action.kind, model, sources.map(n => n.kind));
  if (code) throw Object.assign(Error("Incompatible canvas source"), { code });
}

export function freshCardId(existing: Iterable<string>, prefix = "c"): string {
  const used = new Set(existing);
  for (let i = 0; i < 64; i++) {
    const candidate = `${prefix}${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${prefix}${Date.now()}`;
}

export function mergeImportedItems(
  graph: Graph,
  items: CanvasImportedItem[],
  options: { anchor?: { x: number; y: number }; pinTextToCanvas?: boolean } = {},
): { graph: Graph; createdIds: string[]; attachments: (CanvasAttachment & { truncated?: boolean })[] } {
  const nodes = [...graph.nodes];
  const createdIds: string[] = [];
  const attachments: (CanvasAttachment & { truncated?: boolean })[] = [];
  const startX = options.anchor?.x ?? 0;
  const startY = options.anchor?.y ?? 0;

  for (const item of items) {
    if (item.kind === "text" && !options.pinTextToCanvas) {
      attachments.push({ name: item.title, text: item.text, ...(item.truncated ? { truncated: true } : {}) });
      continue;
    }
    if (nodes.length >= 200) {
      throw Object.assign(Error("Canvas capacity reached"), { code: "CANVAS_CAPACITY" });
    }
    const id = freshCardId(nodes.map(n => n.id), item.kind === "text" ? "t" : "m");
    const pos = vacantAt(nodes, startX, startY);
    if (item.kind === "text") {
      nodes.push({ id, kind: "text", title: item.title, text: item.text, ...pos, status: "ready" });
    } else {
      nodes.push({ id, kind: item.kind, title: item.title, path: item.path, ...pos, status: "ready" });
    }
    createdIds.push(id);
  }
  const next: Graph = {
    nodes,
    edges: graph.edges,
    hidden: graph.hidden,
    selection: createdIds.length ? createdIds : graph.selection,
  };
  requireValid(nodes.length <= 200 && validCanvasDocument(savedCanvas(next)));
  return { graph: next, createdIds, attachments };
}

/** Preflight the complete batch on a private copy, including references to earlier outputs. */
export function planCanvas(
  graph: Graph,
  actions: CanvasAction[],
  models: StudioTurnModels = { ...CANVAS_DEFAULT_MODELS, providerId: "local" },
  ratio = "16:9",
): Graph {
  requireValid(validCanvasBatch({ actions }));
  const map = new Map(graph.nodes.map(n => [n.id, { ...n }]));
  const ids = new Set(map.keys());
  const hidden = [...graph.hidden];
  let edges = [...graph.edges];
  let selection = graph.selection;
  const lookup = (id: string) => {
    const node = map.get(id);
    if (!node) throw Object.assign(Error("Unknown canvas source"), { code: "CANVAS_REFERENCE_UNAVAILABLE" });
    return node;
  };
  const link = (from: string, to: string, connect: boolean) => {
    requireValid(from !== to && map.has(from) && map.has(to));
    const index = edges.findIndex(e => e.from === from && e.to === to);
    if (connect && index < 0) edges.push({ from, to });
    if (!connect) { requireValid(index >= 0); edges.splice(index, 1); }
  };
  const created: string[] = [];
  let explicit = false;
  for (const action of actions) {
    switch (action.op) {
      case "create": case "generate": {
        const { id, kind, title } = action;
        requireValid(!ids.has(id) && title.trim());
        const sources = action.op === "generate" ? sourceIds(action).map(lookup) : [];
        const base = { id, kind, title, ...vacantAt([...map.values()], 0, 0, sources[0]) };
        if (action.op === "create") {
          requireValid(action.text.trim());
          map.set(id, { ...base, text: action.text, status: "ready" });
        } else {
          requireValid(action.prompt.trim());
          const model = canvasModel(action.kind, models);
          validateSources(action, model, sources);
          map.set(id, { ...base, status: "queued", job: { ...action, model, ratio: action.ratio ?? ratio } });
          for (const source of sources) link(source.id, id, true);
        }
        ids.add(id);
        created.push(id);
        break;
      }
      case "update": {
        const card = lookup(action.id);
        requireValid(action.text !== undefined || action.title !== undefined);
        if (action.text !== undefined) { requireValid(card.text && action.text.trim()); card.text = action.text; }
        if (action.title !== undefined) { requireValid(action.title.trim()); card.title = action.title; }
        if (!explicit) selection = [card.id];
        break;
      }
      case "move": {
        const card = lookup(action.id);
        card.x = action.x; card.y = action.y;
        if (!explicit) selection = [card.id];
        break;
      }
      case "layout": {
        const targets = action.ids.map(lookup);
        const x = Math.min(...targets.map(n => n.x)), y = Math.min(...targets.map(n => n.y));
        const cols = action.direction === "row" ? targets.length : action.direction === "column" ? 1 : Math.ceil(Math.sqrt(targets.length));
        targets.forEach((n, i) => { n.x = x + i % cols * CANVAS_STEP_X; n.y = y + Math.floor(i / cols) * CANVAS_STEP_Y; });
        if (!explicit) selection = action.ids;
        break;
      }
      case "connect": case "disconnect":
        link(action.from, action.to, action.op === "connect");
        break;
      case "remove":
        for (const id of action.ids) {
          const card = lookup(id);
          requireValid(!created.includes(id));
          if (card.path && !hidden.includes(card.path)) hidden.push(card.path);
          map.delete(id);
        }
        edges = edges.filter(e => map.has(e.from) && map.has(e.to));
        selection = selection.filter(id => map.has(id));
        break;
      case "select":
        action.ids.forEach(lookup);
        selection = action.ids;
        explicit = true;
        break;
    }
  }
  const nodes = [...map.values()];
  const next = { nodes, edges, hidden, selection: !explicit && created.length ? created : selection };
  requireValid(nodes.length <= 200 && edges.length <= 600 && validCanvasDocument(savedCanvas(next)));
  for (const n of nodes) {
    requireValid(Number.isFinite(n.x) && Number.isFinite(n.y) && Math.abs(n.x) <= 1e6 && Math.abs(n.y) <= 1e6);
    if (n.status === "queued" && n.job) sourceIds(n.job).forEach(lookup);
  }
  return next;
}
