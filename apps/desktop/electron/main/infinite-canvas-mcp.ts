import { McpServerClient } from "./plugin-mcp.ts";
import type { CanvasOwner, CanvasProcess, CanvasTarget } from "./infinite-canvas-cli.ts";
import { callWithCanvasMedia, desktopCanvasSchema, type MediaRoots } from "./infinite-canvas-media.ts";

// User MCP IDs must start with a letter. Keep a disjoint namespace so a
// configured server can never accidentally receive a retired canvas call.
const serverId = "0canvas";
const prefix = `mcp_${serverId}_`;
const tools = new Set([
  "canvas_get_state", "canvas_get_nodes", "canvas_list_models", "canvas_apply_ops",
  "canvas_list_references", "canvas_insert_media", "canvas_view_image", "canvas_create_text_nodes",
  "canvas_create_generation_flow", "generation_get_status", "prompts_search", "assets_list", "assets_add",
]);

type Binding = CanvasOwner & CanvasTarget & { service: CanvasProcess; visible: () => boolean };
type Call = { sessionId?: string; turnId?: string; toolName: string; args: unknown; mode?: string };
export const isCanvasTool = (name: string) => name.startsWith(prefix);

function clientFor(target: Binding) {
  const url = `${target.service.url}/mcp`;
  return new McpServerClient({
    rootPath: "", server: { id: serverId, transport: "http", url },
    values: { authorization: `Bearer ${target.service.token}`, "x-canvas-client-id": target.clientId,
      "x-canvas-project-id": target.projectId },
    assertUrlAllowed: value => { if (value !== url) throw new Error("Canvas redirects are disabled"); },
    connectTimeoutMs: 3_000, discoveryTimeoutMs: 3_000, callTimeoutMs: 35_000,
  });
}

export class CanvasMcp {
  private target?: Binding;
  private viewSession?: string | null;
  private opening?: { ready: Promise<Binding | undefined>; finish: (binding?: Binding) => void };
  private turn?: { id: string; client: McpServerClient; names: Set<string>; roots?: MediaRoots; controller: AbortController };

  /** Probe discovery only. All editor reads and writes still require an admitted turn. */
  async connect(binding: Binding) {
    this.beginOpening(binding.sessionId);
    const opening = this.opening;
    const client = clientFor(binding);
    try {
      const catalog = await client.connect();
      if (this.opening !== opening || !binding.visible() || !catalog.some(tool => tool.name === "canvas_get_state")) return false;
      this.present(binding);
      return true;
    } catch {
      console.warn("Canvas MCP connection check failed");
      return false;
    } finally {
      if (this.opening === opening) this.finishOpening();
      client.close();
    }
  }

  /** A prompt sent during startup may wait for this entry, never the next one. */
  beginOpening(sessionId: string | null) {
    this.present(undefined, sessionId);
    if (!sessionId) return;
    const { promise, resolve } = Promise.withResolvers<Binding | undefined>();
    const timeout = setTimeout(() => this.finishOpening(), 20_000);
    timeout.unref();
    this.opening = { ready: promise, finish: target => { clearTimeout(timeout); resolve(target); } };
  }

  private finishOpening(target?: Binding) {
    this.opening?.finish(target);
    this.opening = undefined;
  }

  present(binding?: Binding, viewSession: string | null = binding?.sessionId ?? null) {
    this.finishOpening(binding?.sessionId === this.viewSession ? binding : undefined);
    this.viewSession = viewSession;
    const last = this.target;
    if (last && binding && last.service === binding.service && last.sessionId === binding.sessionId &&
      last.clientId === binding.clientId && last.projectId === binding.projectId && last.projectPath === binding.projectPath) return;
    this.endTurn();
    this.target = binding;
  }

  cancel(sessionId: string) {
    if (this.viewSession === sessionId) this.finishOpening();
    if (this.target?.sessionId === sessionId) this.endTurn();
  }

  private endTurn() {
    this.turn?.controller.abort();
    this.turn?.client.close();
    this.turn = undefined;
  }

  /** A visible library or an expired target must not silently re-enable standalone generators. */
  preparePrompt(sessionId: string) {
    if (!sessionId || this.viewSession !== sessionId) return;
    const captured = this.capture(sessionId);
    const startup = this.opening?.ready;
    return async (turnId: string, launch: {
      projectPath?: string; workspaceRoot?: string; sidecarParams: { pluginTools?: readonly { name: string }[] };
    }, dataDir: string, attachments: readonly { message: { ref: string; kind: string } }[],
    selection?: { mcpServerIds: string[]; mcpToolNames?: string[] } | null, expectedBoard?: string) => {
      const first = startup && await startup;
      if (expectedBoard !== undefined && this.target?.projectId !== expectedBoard) return { canvasWorkflow: "unavailable" as const };
      const capture = captured ?? (first && this.target === first ? this.capture(sessionId) : undefined);
      const catalog = await capture?.(turnId, launch.projectPath, launch.sidecarParams.pluginTools, {
        dataDir, workspaceRoot: launch.workspaceRoot ?? launch.projectPath,
        attachmentRefs: attachments.map(item => item.message.ref),
        imageRefs: attachments.filter(item => item.message.kind === "image").map(item => item.message.ref),
      });
      if (!catalog || this.turn?.id !== turnId || !this.target?.visible()) return { canvasWorkflow: "unavailable" as const };
      return {
        canvasWorkflow: "editor" as const, pluginTools: catalog.pluginTools,
        mcpServerIds: [...(selection?.mcpServerIds ?? []), ...catalog.mcpServerIds],
        ...(selection?.mcpToolNames && { mcpToolNames: [...selection.mcpToolNames, ...this.turn.names] }),
      };
    };
  }

  /** Capture before prompt admission starts. Never retarget across an await. */
  capture(sessionId: string) {
    const target = this.target;
    if (!sessionId || target?.sessionId !== sessionId || !target.visible()) return;
    return async (turnId: string, projectPath: string | undefined, existing: readonly { name: string }[] = [], roots?: MediaRoots) => {
      if (target !== this.target || !target.visible() || target.projectPath !== (projectPath ?? null)) return;
      this.cancel(sessionId);
      const client = clientFor(target);
      const turn = { id: turnId, client, names: new Set<string>(), roots, controller: new AbortController() };
      this.turn = turn;
      try {
        const catalog = await client.connect();
        if (this.turn !== turn || target !== this.target || !target.visible()) return;
        const descriptors = catalog.filter(tool => tools.has(tool.name)).map(tool => ({
          name: prefix + tool.name, mcpServerId: serverId,
          description: `Infinite Canvas · ${tool.description ?? tool.name}`,
          parameters: desktopCanvasSchema(tool.name, tool.inputSchema),
        }));
        for (const tool of descriptors) turn.names.add(tool.name);
        if (!turn.names.has(prefix + "canvas_get_state")) throw new Error("Missing Canvas MCP state tool");
        return { pluginTools: [...existing, ...descriptors], mcpServerIds: [serverId] };
      } catch {
        if (this.turn === turn) this.cancel(sessionId);
        console.warn("Canvas MCP discovery unavailable; continuing without canvas tools");
        return;
      }
    };
  }

  /** Called only after Rust Host permission admission, never from renderer IPC. */
  async call(q: Call, projectPath: string | null, dispatchable: (sessionId: string, turnId: string) => boolean) {
    const turn = this.turn;
    const target = this.target;
    if (!turn || !target || !q.sessionId || q.mode !== "agent" || target.sessionId !== q.sessionId ||
      target.projectPath !== projectPath || q.turnId !== turn.id || !turn.names.has(q.toolName) || !target.visible() ||
      !dispatchable(q.sessionId, turn.id)) throw new Error("Canvas is not available for this turn");
    const raw = q.args ?? {};
    if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid canvas arguments");
    // Strict providers may fill unused optional parameters with null. Do not
    // rewrite nested operations or discard false, zero, or explicit target IDs.
    const args = Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== null));
    if ("projectId" in args && args.projectId !== target.projectId) throw new Error("CANVAS_CHANGED");
    const name = q.toolName.slice(prefix.length);
    const sessionId = q.sessionId;
    const current = () => {
      if (this.turn !== turn || !target.visible() || !dispatchable(sessionId, turn.id)) throw new Error("CANVAS_CHANGED");
    };
    const signal = turn.controller.signal;
    const result = await callWithCanvasMedia({
      name, args: { ...args }, service: target.service, projectId: target.projectId, sessionId, roots: turn.roots,
      signal, current, invoke: input => {
        current();
        return turn.client.callTool(name, { ...input, projectId: target.projectId }, signal);
      },
    });
    current();
    return result;
  }
}

export const canvasMcp = new CanvasMcp();
