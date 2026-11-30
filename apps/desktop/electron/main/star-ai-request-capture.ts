import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { summarizeStarAiRequest } from "./star-ai-request-snapshot.ts";
import type { StarAiChatRoute } from "./star-ai-transport.ts";

export type StarAiRequestObserver = (
  route: StarAiChatRoute,
  read: () => {
    body: Record<string, unknown>; requestBytes: number; status: number;
    contentType: string | null; requestId: string | null;
  },
) => Promise<void>;

const MAX_RESPONSES = 64;
const MAX_WINDOW_MS = 60 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODEL_ID = /^[a-z0-9][a-z0-9._:/-]{0,127}$/i;
const REQUEST_ID = /^\d{23}[A-Za-z0-9]{16}$/;
const MIME_TYPES = new Set(["application/json", "application/problem+json", "text/event-stream", "text/html", "text/plain"]);

type ArmRequest = { model: string; sessionId?: string; expiresAt: number };

function validArmRequest(value: unknown, now: number): value is ArmRequest {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<ArmRequest>;
  return typeof data.model === "string" && MODEL_ID.test(data.model)
    && (data.sessionId === undefined || (typeof data.sessionId === "string" && UUID.test(data.sessionId)))
    && typeof data.expiresAt === "number" && Number.isSafeInteger(data.expiresAt)
    && data.expiresAt > now && data.expiresAt <= now + MAX_WINDOW_MS;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** A local one-shot marker arms the installed process on startup. Ordinary launches create nothing. */
export function createStarAiRequestCapture(dataDir: string): StarAiRequestObserver | undefined {
  let directory: string;
  let config: ArmRequest;
  try {
    const root = join(realpathSync(dataDir), "diagnostics", "starai-requests");
    if (realpathSync(root) !== root) throw new Error("redirected diagnostic directory");
    const id = randomUUID();
    const claim = join(root, `.${id}.arm`);
    renameSync(join(root, "arm.json"), claim);
    try {
      const fd = openSync(claim, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.size > 1024) throw new Error("invalid diagnostic marker");
        const value: unknown = JSON.parse(readFileSync(fd, "utf8"));
        if (!validArmRequest(value, Date.now())) return undefined;
        config = value;
      } finally {
        closeSync(fd);
      }
    } finally {
      unlinkSync(claim);
    }
    directory = join(root, id);
    mkdirSync(directory, { mode: 0o700 });
    writeFileSync(join(directory, "ready.json"), JSON.stringify({
      version: 1, pid: process.pid, startedAt: new Date().toISOString(), expiresAt: config.expiresAt,
      model: config.model, sessionId: config.sessionId, maxResponses: MAX_RESPONSES, stopOnStatus: 400,
    }), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (!isMissing(error)) process.emitWarning("StarAI request diagnostics could not be armed.");
    return undefined;
  }

  let count = 0;
  let stopped = false;
  return async (route, read) => {
    const now = Date.now();
    if (stopped || now >= config.expiresAt || route.model !== config.model
        || (config.sessionId && route.sessionId !== config.sessionId)) return;
    const { body, requestBytes, status, contentType, requestId } = read();
    const sequence = ++count;
    // Reserve the terminal record before any asynchronous I/O, including concurrent arrivals.
    stopped = status === 400 || sequence >= MAX_RESPONSES;
    const terminal = stopped;
    const mime = (contentType ?? "").split(";", 1)[0].trim().toLowerCase();
    const record = {
      version: 1, sequence, receivedAt: new Date(now).toISOString(), model: config.model,
      sessionId: route.sessionId && UUID.test(route.sessionId) ? route.sessionId : undefined,
      status, responseMime: MIME_TYPES.has(mime) ? mime : "other",
      requestId: requestId && REQUEST_ID.test(requestId) ? requestId : undefined, requestBytes,
      terminal, request: summarizeStarAiRequest(body),
    };
    const path = join(directory, `${String(sequence).padStart(3, "0")}.json`);
    try {
      await writeFile(path + ".partial", JSON.stringify(record), { flag: "wx", mode: 0o600 });
      await rename(path + ".partial", path);
    } catch {
      stopped = true;
      process.emitWarning("StarAI request diagnostics stopped after a local write failure.");
    }
  };
}
