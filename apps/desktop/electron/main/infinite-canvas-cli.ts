import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { WorkbenchView } from "@pi-desktop/shared/protocol";
import { minimalChildEnv } from "./child-process-env.ts";
import { prepareCanvasDirectory } from "./infinite-canvas-storage.ts";

export const CANVAS_ORIGIN = "pi-canvas://workbench";
export type CanvasTarget = { clientId: string; projectId: string };
export type CanvasEndpoint = { url: string; token: string; socketKey: string };
export type CanvasOwner = WorkbenchView & { sessionId: string };
export function isCanvasId(value: unknown): value is string {
  return typeof value === "string" && /^[\w-]{1,160}$/.test(value);
}
export type CanvasProcess = CanvasEndpoint & {
  id: string;
  close: () => Promise<void>;
};

function validEndpoint(value: Partial<CanvasEndpoint>): value is CanvasEndpoint {
  return typeof value.url === "string" && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(value.url)
    && URL.canParse(value.url) && typeof value.token === "string" && /^[a-f0-9]{64}$/.test(value.token)
    && typeof value.socketKey === "string" && /^[a-f0-9]{64}$/.test(value.socketKey);
}

/** Launch only the embedded CLI; never discover or attach to an existing service. */
export async function startCanvasCli(options: {
  resources: string; dataDir: string;
  onExit: (id: string) => void;
  onTarget: (id: string, clientId: string, projectId: string | null, disconnected: boolean) => void;
  executable?: string;
}): Promise<CanvasProcess> {
  const id = randomUUID();
  const directory = await prepareCanvasDirectory(options.dataDir);
  const child = fork(join(options.resources, "infinite-canvas.asar", "dist", "index.mjs"), [
    "serve", "--port", "0", "--data-dir", directory, "--skip-plugins",
  ], {
    cwd: directory, execPath: options.executable ?? process.execPath, execArgv: [],
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: { ...minimalChildEnv(), HOME: directory, USERPROFILE: directory, ELECTRON_RUN_AS_NODE: "1",
      INFINITE_CANVAS_DESKTOP_HOST: "1", CANVAS_GUEST_ORIGIN: CANVAS_ORIGIN },
  });
  const ready = Promise.withResolvers<CanvasEndpoint>();
  const stopped = Promise.withResolvers<void>();
  let closing = false;
  let exited = false;
  child.on("message", (value: unknown) => {
    if (closing || !value || typeof value !== "object") return;
    const message = value as Record<string, unknown>;
    if (message.type === "ready" && validEndpoint(message)) {
      ready.resolve({ url: message.url, token: message.token, socketKey: message.socketKey });
      return;
    }
    const { clientId, projectId } = message;
    if (typeof clientId !== "string" || !/^[a-f0-9-]{36}$/.test(clientId)) return;
    if (message.type === "canvas" || message.type === "closed") {
      const disconnected = message.type === "closed";
      options.onTarget(id, clientId, !disconnected && isCanvasId(projectId) ? projectId : null, disconnected);
    }
  });
  child.on("error", () => ready.reject(new Error("Canvas process failed to start")));
  // The native directory lock is released on exit. With fork + explicit
  // disconnect some Node versions never emit close for an ignored stdio pipe.
  const finish = () => {
    if (exited) return;
    exited = true;
    ready.reject(new Error("Canvas process stopped before readiness"));
    stopped.resolve();
    if (!closing) options.onExit(id);
  };
  child.once("exit", finish);
  child.once("close", finish);
  const close = () => {
    if (!closing && !exited) {
      closing = true;
      if (child.connected) child.disconnect();
      const timer = setTimeout(() => { if (!exited) child.kill("SIGKILL"); }, 4_000);
      timer.unref();
      void stopped.promise.then(() => clearTimeout(timer));
    }
    return stopped.promise;
  };
  const timer = setTimeout(() => ready.reject(new Error("Canvas process timed out")), 15_000);
  try {
    const endpoint = await ready.promise;
    return { id, ...endpoint, close };
  } catch (error) {
    await close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
