import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { StarAiChatTiming } from "./star-ai-chat-body.ts";

type Selection = { accountId: number; group: string; models: readonly string[] };
type ChatBody = Record<string, unknown>;
export type StarAiChatRoute = { accountId: number; group: string; model: string; sessionId?: string };
type BindingEvent = {
  bindingId: number;
  action: "bound" | "restricted" | "extended" | "retired" | "drained" | "closed";
  inFlight: number;
  added?: number;
  removed?: number;
};
export type StarAiTransportEvent = BindingEvent | (StarAiChatTiming & {
  action: "chat";
  bindingId: number;
  inFlight: number;
});

export function relayRequestId(response: Response): string | undefined {
  const id = response.headers.get("X-Oneapi-Request-Id");
  return id && /^\d{23}[A-Za-z0-9]{16}$/.test(id) ? id : undefined;
}

export type StarAiTransportError = {
  bindingId: number;
  phase: "submit" | "pipeline";
  status?: number;
  requestId?: string;
  code: string;
};
type SubmitChat = (
  route: StarAiChatRoute,
  body: ChatBody,
  signal: AbortSignal,
  timing: (metrics: StarAiChatTiming) => void,
) => Promise<Response>;
type TransportOptions = {
  onError?: (error: StarAiTransportError) => void;
  onEvent?: (event: StarAiTransportEvent) => void;
  onDrained?: () => void;
};
const host = "127.0.0.1";
const maxBodyBytes = 32 * 1024 * 1024;
let nextBindingId = 0;

// Errors from fetch and streams can contain URLs, payloads or credentials.
const diagnosticCodes = new Set([
  "ABORT_ERR", "ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT", "EAI_AGAIN", "ENOTFOUND",
  "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
  "ERR_STREAM_PREMATURE_CLOSE", "STARAI_UNAVAILABLE", "STARAI_INVALID_RESPONSE",
]);
function diagnosticCode(error: unknown): string {
  const e = error as { errorCode?: unknown; code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.errorCode ?? e?.code ?? e?.cause?.code;
  return typeof code === "string" && diagnosticCodes.has(code) ? code : "UNKNOWN";
}

type Scope = {
  accountId: number;
  group: string;
  models: Map<string, AbortController>;
  authorization: Buffer;
  revoked: AbortController;
};

function fail(response: ServerResponse, status: number, message: string, code?: string): void {
  if (response.destroyed) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, { "Content-Type": "application/json", Connection: "close" });
  response.end(JSON.stringify({ error: { message, code } }));
}

/** Only allowlisted error categories cross the loopback boundary, never raw relay diagnostics. */
export async function readRelayFailure(upstream: Response, signal: AbortSignal): Promise<"expired" | "busy" | "session-refusal" | "refusal" | undefined> {
  if (upstream.bodyUsed || upstream.body?.locked) return undefined;
  const mime = upstream.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const maxBytes = 16 * 1024;
  if (![400, 401, 403, 503].includes(upstream.status) || mime !== "application/json" ||
      Number(upstream.headers.get("content-length")) > maxBytes || !upstream.body) {
    await upstream.body?.cancel().catch(() => {});
    return undefined;
  }
  const stream = Readable.fromWeb(upstream.body as NodeReadableStream<Uint8Array>, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
  });
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > maxBytes) return undefined;
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
    if (upstream.status === 401) {
      return body?.success === false && body.code === "AUTH_TOKEN_EXPIRED" && !body.error ? "expired" : undefined;
    }
    if (upstream.status === 503) {
      return body?.code === "AUTH_SERVICE_BUSY" ? "busy" : undefined;
    }
    const error = body?.error;
    if (typeof error?.message === "string" &&
        /^(?:invalid_request_error · )?(?:当前会话连续触发上游安全\/合规拒绝并已熔断|Session tripped refusal circuit breaker\b)/.test(error.message)) {
      return "session-refusal";
    }
    if (error?.code === "content_policy_violation" || error?.type === "content_policy_violation" ||
      (typeof error?.message === "string" && /^content_policy_violation(?:$|[\s,，:：])/.test(error.message))) {
      return "refusal";
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function receiveBody(request: IncomingMessage, response: ServerResponse): Promise<ChatBody | undefined> {
  if (Number(request.headers["content-length"]) > maxBodyBytes) {
    fail(response, 413, "Chat request is too large.");
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) {
      fail(response, 413, "Chat request is too large.");
      return;
    }
    chunks.push(chunk);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
    if (body && typeof body === "object" && !Array.isArray(body)) return body as ChatBody;
  } catch {
    // Return the same client error for malformed JSON and invalid body shape.
  }
  fail(response, 400, "Expected a JSON chat request.");
}

async function handleChat(
  request: IncomingMessage,
  response: ServerResponse,
  scope: Scope | undefined,
  submit: SubmitChat,
  lifecycle: {
    bindingId: number;
    retired: () => boolean;
    enter: () => void;
    leave: () => void;
    timing: (metrics: StarAiChatTiming) => void;
    onError?: (error: StarAiTransportError) => void;
  },
): Promise<void> {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  if (request.socket.remoteAddress !== host || request.headers.host !== `${host}:${request.socket.localPort}`
    || request.headers.origin !== undefined || request.headers.referer !== undefined
    || request.headers["sec-fetch-site"] !== undefined) {
    return fail(response, 403, "Native loopback requests only.");
  }
  if (request.url !== "/v1/chat/completions") return fail(response, 404, "Unknown endpoint.");
  if (request.method !== "POST") return fail(response, 405, "Expected POST.");
  if (lifecycle.retired()) {
    return fail(response, 401, "The local StarAI connection has changed.");
  }
  const authorization = Buffer.from(request.headers.authorization ?? "");
  if (!scope || authorization.length !== scope.authorization.length || !timingSafeEqual(authorization, scope.authorization)) {
    return fail(response, 401, "The local StarAI connection is inactive.");
  }
  if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return fail(response, 415, "Expected application/json.");
  }
  const disconnected = new AbortController();
  response.once("close", () => disconnected.abort());
  lifecycle.enter();
  try {
    const body = await receiveBody(request, response);
    if (!body) return;
    if (disconnected.signal.aborted || scope.revoked.signal.aborted || lifecycle.retired()) {
      return fail(response, 401, "The local StarAI connection has changed.");
    }
    const model = body.model;
    const grant = typeof model === "string" ? scope.models.get(model) : undefined;
    if (typeof model !== "string" || !grant) return fail(response, 403, "Model unavailable in the selected group.");
    const signal = AbortSignal.any([disconnected.signal, scope.revoked.signal, grant.signal]);
    const route: StarAiChatRoute = { accountId: scope.accountId, group: scope.group, model };
    const sessionId = request.headers["x-session-affinity"];
    if (typeof sessionId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
      route.sessionId = sessionId;
    }
    let upstream: Response;
    try {
      upstream = await submit(route, { ...body, group: route.group }, signal, lifecycle.timing);
    } catch (error) {
      if (signal.aborted) return fail(response, 401, "The local StarAI connection has changed.");
      const code = (error as { errorCode?: unknown } | null)?.errorCode;
      if (code === "STARAI_LOGIN_REQUIRED") {
        return fail(response, 401, "Sign in to StarAI.");
      }
      lifecycle.onError?.({ bindingId: lifecycle.bindingId, phase: "submit", code: diagnosticCode(error) });
      if (code === "STARAI_UNAVAILABLE") {
        return fail(response, 503, "StarAI service unavailable (HTTP 503).");
      }
      // An unanswered fetch does not prove whether the relay received the request.
      // Close the loopback socket without a synthetic HTTP status so agent-runtime
      // classifies it as a real NETWORK_ERROR instead of a relay HTTP 502.
      if (!response.destroyed) response.destroy();
      return;
    }
    if (signal.aborted) {
      await upstream.body?.cancel().catch(() => {});
      return fail(response, 401, "The local StarAI connection has changed.");
    }
    const requestId = relayRequestId(upstream);
    if (!upstream.ok) {
      // The relay generates a 23-digit timestamp followed by 16 alphanumeric characters.
      const status = upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502;
      const trace = requestId ? ` Request ID: ${requestId}` : "";
      const failure = await readRelayFailure(upstream, signal);
      if (signal.aborted) return fail(response, 401, "The local StarAI connection has changed.");
      if (failure === "busy") {
        const delay = upstream.headers.get("retry-after");
        if (delay && /^\d{1,3}$/.test(delay)) response.setHeader("Retry-After", delay);
        return fail(response, status, `StarAI session verification is temporarily busy.${trace}`, "STARAI_AUTH_BUSY");
      }
      if (failure === "session-refusal") {
        return fail(response, status, `StarAI conversation paused by content policy. Start a new conversation.${trace}`, "STARAI_SESSION_REFUSAL");
      }
      if (failure === "refusal") {
        return fail(response, status, `The model refused to complete the request due to content policy.${trace}`, "content_policy_violation");
      }
      return fail(response, status, `StarAI chat request failed (HTTP ${status}).${trace}`);
    }
    const mime = upstream.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (!upstream.body || (mime !== "application/json" && mime !== "text/event-stream")) {
      await upstream.body?.cancel().catch(() => {});
      return fail(response, 502, "Unexpected StarAI chat response.");
    }
    response.writeHead(upstream.status, {
      "Content-Type": mime,
      ...(requestId ? { "X-Oneapi-Request-Id": requestId } : {}),
    });
    response.flushHeaders();
    const upstreamStream = Readable.fromWeb(upstream.body as NodeReadableStream<Uint8Array>);
    let streamError: unknown;
    let cancelledBeforeError = false;
    upstreamStream.once("error", (err) => {
      cancelledBeforeError = signal.aborted;
      streamError = err;
    });
    try {
      await pipeline(upstreamStream, response, { signal });
    } catch (error) {
      const cause = streamError ?? error;
      // A pipeline fault can itself close the response. Only suppress an abort
      // that followed cancellation, not an upstream error that caused closure.
      const cancelled = streamError === undefined ? signal.aborted : cancelledBeforeError;
      const code = diagnosticCode(cause);
      const aborted = (cause instanceof Error && cause.name === "AbortError") || code === "ABORT_ERR";
      if (!cancelled || !aborted) {
        lifecycle.onError?.({
          bindingId: lifecycle.bindingId, phase: "pipeline", status: upstream.status, code,
          ...(requestId ? { requestId } : {}),
        });
      }
      if (!response.destroyed) response.destroy();
    }
  } finally {
    lifecycle.leave();
  }
}

/** Only the host receives the scoped loopback bearer. StarAI session credentials stay in main. */
export function createStarAiTransport(submit: SubmitChat, options?: TransportOptions) {
  let active: Scope | undefined;
  let generation = 0;
  let listener: ReturnType<typeof start> | undefined;
  let retired = false;
  let inFlight = 0;
  const bindingId = ++nextBindingId;
  function report(action: BindingEvent["action"], counts?: { added?: number; removed?: number }) {
    options?.onEvent?.({ bindingId, action, inFlight, ...counts });
  }

  function stopListener(current: ReturnType<typeof start> | undefined, force: boolean) {
    if (!current) return;
    const stop = () => {
      current.server.close();
      if (force) current.server.closeAllConnections();
    };
    if (current.server.listening) stop();
    else void current.ready.then(stop, () => {});
  }

  function start() {
    const server = createServer((request, response) => {
      void handleChat(request, response, active, submit, {
        bindingId,
        retired: () => retired,
        enter: () => { inFlight += 1; },
        timing: metrics => options?.onEvent?.({ action: "chat", bindingId, inFlight, ...metrics }),
        leave: () => {
          inFlight = Math.max(0, inFlight - 1);
          if (retired && inFlight === 0 && listener) {
            const current = listener;
            listener = undefined;
            active = undefined;
            stopListener(current, false);
            report("drained");
            options?.onDrained?.();
          }
        },
        onError: options?.onError,
      }).catch(() => fail(response, 502, "StarAI connection failed."));
    });
    const ready = new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, host, () => {
        server.removeListener("error", reject);
        const address = server.address();
        if (!address || typeof address === "string") return reject(new Error("StarAI loopback port unavailable."));
        resolve(address.port);
      });
    });
    server.unref();
    return { ready, server };
  }

  return {
    accepts(model: string) { return !retired && !!active?.models.has(model); },
    async bind({ accountId, group, models }: Selection) {
      if (!Number.isSafeInteger(accountId) || accountId <= 0 || !group) {
        throw new Error("Invalid StarAI account or model selection.");
      }
      retired = false;
      const current = listener ??= start();
      const revision = ++generation;
      let port: number;
      try {
        port = await current.ready;
      } catch (error) {
        if (listener === current) listener = undefined;
        throw error;
      }
      const secretValue = randomBytes(32).toString("base64url");
      const scope: Scope = {
        accountId, group, models: new Map(models.map(id => [id, new AbortController()])),
        authorization: Buffer.from(`Bearer ${secretValue}`), revoked: new AbortController(),
      };
      let prepared = true;
      return {
        baseUrl: `http://${host}:${port}/v1`,
        secretValue,
        commit() {
          if (!prepared || current !== listener || revision !== generation) throw new Error("StarAI selection has changed.");
          prepared = false;
          active?.revoked.abort();
          active = scope;
          report("bound", { added: scope.models.size });
        },
        rollback() { prepared = false; },
      };
    },
    // Revoke immediately, even while publication is pending or a retired
    // stream is draining. Kept models retain their original abort signal.
    restrictModels(models: readonly string[]) {
      if (!active) return;
      const allowed = new Set(models);
      let removed = 0;
      for (const [model, grant] of active.models) {
        if (allowed.has(model)) continue;
        active.models.delete(model);
        grant.abort();
        removed++;
      }
      if (removed) report("restricted", { removed });
    },
    // Called only for the same scope after the Host commits the directory.
    extendModels(models: readonly string[]) {
      if (!active || retired) throw new Error("StarAI selection has changed.");
      const before = active.models.size;
      for (const model of models) {
        if (!active.models.has(model)) active.models.set(model, new AbortController());
      }
      if (active.models.size > before) report("extended", { added: active.models.size - before });
    },
    /** Stop accepting new requests while allowing already-accepted streams to finish draining. */
    retire() {
      if (retired) return;
      retired = true;
      ++generation;
      report("retired");
      if (inFlight === 0) {
        const current = listener;
        listener = undefined;
        active = undefined;
        stopListener(current, false);
        report("drained");
        options?.onDrained?.();
      }
    },
    close() {
      retired = true;
      const current = listener;
      listener = undefined;
      ++generation;
      active?.revoked.abort();
      active = undefined;
      stopListener(current, true);
      if (current) report("closed");
    },
  };
}
