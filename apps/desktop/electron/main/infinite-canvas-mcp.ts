import type { CustomSystemPrompt } from "@pi-desktop/agent-runtime";
import { canvasDirectorContext } from "./builtin-skills.ts";
import { McpServerClient } from "./plugin-mcp.ts";
import { CanvasGenerations } from "./infinite-canvas-generations.ts";
import { CanvasPolling } from "./infinite-canvas-polling.ts";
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

function canvasChanged() {
  return Object.assign(new Error("CANVAS_CHANGED: Check the open canvas before continuing."), { errorCode: "CANVAS_CHANGED" });
}

// The bundled CLI reports editor rejections as a JSON text block. Other
// failures (including user cancellation) keep their original error codes.
function editorUnavailable(error: unknown) {
  if (!(error instanceof Error) || !("code" in error) || error.code !== "TOOL_FAILED") return false;
  try {
    const { code } = JSON.parse(error.message);
    return code === "CANVAS_CHANGED" || code === "CANVAS_DISCONNECTED" || code === "CANVAS_NOT_OPEN";
  } catch {
    return false;
  }
}

// Strict providers fill optional arguments even on the first read. Only a
// blank target can stand for the already bound board. The editor treats
// empty read filters literally, so they would hide every node.
function canvasArguments(name: string, raw: unknown, projectId: string): Record<string, unknown> {
  if (raw == null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid canvas arguments");
  const args: Record<string, unknown> = Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== null));
  const requested = args.projectId;
  if ("projectId" in args && requested !== projectId && !(typeof requested === "string" && !requested.trim())) {
    throw canvasChanged();
  }
  delete args.projectId;
  if (name === "canvas_get_state") {
    for (const field of ["ids", "types"]) {
      const value = args[field];
      if (Array.isArray(value) && value.length === 0) delete args[field];
    }
    for (const field of ["groupId", "keyword"]) {
      if (args[field] === "") delete args[field];
    }
  }
  return args;
}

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
  private turn?: {
    id: string; client: McpServerClient; names: Set<string>; roots?: MediaRoots;
    controller: AbortController; polling: CanvasPolling; generations: CanvasGenerations;
  };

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

  /** Stop admitting prompts without closing the original turn's client or pollers. */
  background() {
    if (!this.target?.visible()) return false;
    this.viewSession = null;
    return true;
  }

  get backgroundSession() {
    return this.viewSession === null && this.target?.visible() ? this.target.sessionId : undefined;
  }

  resume(sessionId: string) {
    if (this.backgroundSession !== sessionId) return false;
    this.viewSession = sessionId;
    return true;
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
      projectPath?: string; workspaceRoot?: string;
      sidecarParams: {
        pluginTools?: readonly { name: string }[];
        pluginSkills?: readonly { id: string }[];
        customSystemPrompt?: CustomSystemPrompt;
      };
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
      // Append only to this verified turn. Runtime reuse already tracks system prompt changes.
      const { pluginSkills, customSystemPrompt } = launch.sidecarParams;
      const director = canvasDirectorContext(pluginSkills);
      return {
        canvasWorkflow: "editor" as const, pluginTools: catalog.pluginTools,
        ...(director && { customSystemPrompt: {
          ...customSystemPrompt,
          append: [customSystemPrompt?.append, director].filter(Boolean).join("\n\n"),
        } }),
        mcpServerIds: [...(selection?.mcpServerIds ?? []), ...catalog.mcpServerIds],
        ...(selection?.mcpToolNames && { mcpToolNames: [...selection.mcpToolNames, ...this.turn.names] }),
      };
    };
  }

  /** Capture before prompt admission starts. Never retarget across an await. */
  capture(sessionId: string) {
    const target = this.target;
    if (!sessionId || this.viewSession !== sessionId || target?.sessionId !== sessionId || !target.visible()) return;
    return async (turnId: string, projectPath: string | undefined, existing: readonly { name: string }[] = [], roots?: MediaRoots) => {
      if (target !== this.target || !target.visible() || target.projectPath !== (projectPath ?? null)) return;
      this.cancel(sessionId);
      const client = clientFor(target);
      const turn = {
        id: turnId, client, names: new Set<string>(), roots, controller: new AbortController(),
        polling: new CanvasPolling(), generations: new CanvasGenerations(),
      };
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

  async claimGeneration(payload: unknown, signal: AbortSignal) {
    if (!payload || typeof payload !== "object" || !("desktopRun" in payload)) return;
    const turn = this.turn;
    if (!turn) throw new DOMException("Canvas generation cancelled", "AbortError");
    const combined = AbortSignal.any([signal, turn.controller.signal]);
    return { signal: combined, approve: await turn.generations.claim(payload, combined) };
  }

  async generationSettled(id: unknown) {
    const turn = this.turn;
    if (turn && typeof id === "string") {
      const nodeId = await turn.generations.settled(id);
      if (nodeId) turn.polling.completed(nodeId);
    }
  }

  /** Called only after Rust Host permission admission, never from renderer IPC. */
  async call(q: Call, projectPath: string | null, dispatchable: (sessionId: string, turnId: string) => boolean) {
    const turn = this.turn;
    const target = this.target;
    if (!turn || !target || !q.sessionId || q.mode !== "agent" || target.sessionId !== q.sessionId ||
      target.projectPath !== projectPath || q.turnId !== turn.id || !turn.names.has(q.toolName)) throw canvasChanged();
    const name = q.toolName.slice(prefix.length);
    const sessionId = q.sessionId;
    const current = () => {
      if (this.target !== target || !target.visible()) throw canvasChanged();
      if (this.turn !== turn || !dispatchable(sessionId, turn.id)) {
        throw Object.assign(new Error("Canvas tool call cancelled"), { code: "TOOL_ABORTED" });
      }
    };
    current();
    const args = canvasArguments(name, q.args, target.projectId);
    const signal = turn.controller.signal;
    const result = await callWithCanvasMedia({
      name, args, service: target.service, projectId: target.projectId, sessionId, roots: turn.roots,
      signal, current, invoke: input => {
        const request = async () => {
          current();
          const response = await turn.client.callTool(name, { ...input, projectId: target.projectId }, signal);
          current();
          // Register pending nodes before an early editor completion can wake their waiters.
          if (name !== "generation_get_status") turn.polling.observe(name, input, response);
          return response;
        };
        if (name === "generation_get_status") return turn.polling.check(input, signal, request);
        return turn.generations.dispatch(name, input, target.projectId, current, request);
      },
    }).catch(error => {
      // Replacing a view also aborts in-flight requests. Distinguish that
      // from cancelling a turn while its editor is still open.
      current();
      if (editorUnavailable(error)) throw canvasChanged();
      throw error;
    });
    current();
    return result;
  }
}

export const canvasMcp = new CanvasMcp();
