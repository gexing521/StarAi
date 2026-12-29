import {
  canvasFileKind, canvasModel, STUDIO_VOICE_MODELS, validCanvasBatch, validCanvasDocument,
  type CanvasAction, type CanvasDocument, type CanvasEdge, type CanvasGenerate, type CanvasNode, type StudioTurnModels,
} from "@pi-desktop/shared";

export type Card = CanvasNode & {
  status: "ready" | "queued" | "running" | "review" | "failed" | "skipped";
  job?: CanvasGenerate & { model: string };
  problem?: "reference" | "imageCount" | "quote" | "failed" | "skipped" | "missing";
};
export type Graph = { nodes: Card[]; edges: CanvasEdge[]; selection: string[]; hidden: string[] };

const stepX = 440, stepY = 330;
function vacant(nodes: Card[], parent?: Card) {
  let x = parent?.x ?? 0, y = parent ? parent.y + stepY : 0;
  while (nodes.some(n => Math.abs(n.x - x) < 416 && Math.abs(n.y - y) < 306)) {
    if (parent) y += stepY;
    else if (x === stepX * 2) { x = 0; y += stepY; }
    else x += stepX;
  }
  return { x, y };
}

export function restoreCanvas(doc: CanvasDocument | undefined, files: string[]): Graph {
  if (doc && !validCanvasDocument(doc)) throw Error("Invalid canvas");
  const hidden = doc?.hidden ?? [];
  const known = new Set([...hidden, ...doc?.nodes.map(n => n.path) ?? []]);
  const available = new Set(files);
  const nodes: Card[] = (doc?.nodes ?? []).map(n => n.path && !available.has(n.path)
    ? { ...n, status: "failed", problem: "missing" } : { ...n, status: "ready" });
  const fresh = [...available].filter(path => !known.has(path) && canvasFileKind(path)).sort((a, b) => a.split("-")[1]!.localeCompare(b.split("-")[1]!));
  for (const path of fresh.slice(Math.max(0, fresh.length + nodes.length - 200))) {
    const kind = canvasFileKind(path)!;
    const id = `n${crypto.randomUUID()}`;
    const title = path.split("/").pop()!;
    nodes.push({ id, path, kind, title, ...vacant(nodes), status: "ready" });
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
  if (!value) throw Error("Invalid canvas operation");
}

export function sourceIds(job: CanvasGenerate) {
  return job.sources ?? (job.source ? [job.source] : []);
}

function validateSources(action: CanvasGenerate, model: string, sources: Card[]) {
  requireValid(sources.every(source => source.status === "ready" || source.status === "queued"));
  if (action.sources) requireValid(sources.every(source => source.kind === "image"));
  const source = sources[0];
  const media = source && !source.text ? source.kind : undefined;
  requireValid(action.kind === "video" || action.seconds === undefined);
  requireValid(action.kind === "music" || action.instrumental === undefined);
  if (action.kind === "voice" && model === STUDIO_VOICE_MODELS[0]) {
    if (media !== "image" && media !== "voice") throw Object.assign(Error("Voice reference required"), { code: "VOICE_REFERENCE" });
  } else if (action.kind === "video" || action.kind === "image") requireValid(!media || media === "image");
  else requireValid(!media);
}

/** Preflight the complete batch on a private copy, including references to earlier outputs. */
export function planCanvas(graph: Graph, actions: CanvasAction[], models: StudioTurnModels, ratio: string): Graph {
  requireValid(validCanvasBatch({ actions }));
  const map = new Map(graph.nodes.map(n => [n.id, { ...n }]));
  const ids = new Set(map.keys());
  const hidden = [...graph.hidden];
  let edges = [...graph.edges];
  let selection = graph.selection;
  const lookup = (id: string) => {
    const node = map.get(id);
    requireValid(node);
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
        const base = { id, kind, title, ...vacant([...map.values()], sources[0]) };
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
        targets.forEach((n, i) => { n.x = x + i % cols * stepX; n.y = y + Math.floor(i / cols) * stepY; });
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
          if (card.path) hidden.push(card.path);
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
