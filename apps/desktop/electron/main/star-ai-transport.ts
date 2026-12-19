import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

type Selection = { accountId: number; group: string; models: readonly string[] };
type ChatBody = Record<string, unknown>;
export type StarAiChatRoute = { accountId: number; group: string; model: string; sessionId?: string };
export type StarAiTransportError = {
  phase: "submit" | "pipeline";
  route: StarAiChatRoute;
  status?: number;
  requestId?: string;
  code?: string;
  message: string;
};
type SubmitChat = (
  route: StarAiChatRoute,
  body: ChatBody,
  signal: AbortSignal,
) => Promise<Response>;
type TransportOptions = {
  onError?: (error: StarAiTransportError) => void;
  onDrained?: () => void;
};
const host = "127.0.0.1";
const maxBodyBytes = 32 * 1024 * 1024;

type Scope = {
  accountId: number;
  group: string;
  models: Set<string>;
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
    retired: () => boolean;
    enter: () => void;
    leave: () => void;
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
  const signal = AbortSignal.any([disconnected.signal, scope.revoked.signal]);
  lifecycle.enter();
  try {
    const body = await receiveBody(request, response);
    if (!body) return;
    if (signal.aborted || lifecycle.retired()) return fail(response, 401, "The local StarAI connection has changed.");
    const model = body.model;
    if (typeof model !== "string" || !scope.models.has(model)) return fail(response, 403, "Model unavailable in the selected group.");
    const route: StarAiChatRoute = { accountId: scope.accountId, group: scope.group, model };
    const sessionId = request.headers["x-session-affinity"];
    if (typeof sessionId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
      route.sessionId = sessionId;
    }
    let upstream: Response;
    try {
      upstream = await submit(route, { ...body, group: route.group }, signal);
    } catch (error) {
      const code = (error as { errorCode?: unknown } | null)?.errorCode;
      if (typeof code !== "string" || code !== "STARAI_LOGIN_REQUIRED") {
        const msg = error instanceof Error ? error.message : String(error);
        lifecycle.onError?.({
          phase: "submit",
          route,
          ...(typeof code === "string" ? { code } : {}),
          message: msg.slice(0, 240),
        });
      }
      if (code === "STARAI_LOGIN_REQUIRED") {
        return fail(response, 401, "Sign in to StarAI.");
      }
      if (code === "STARAI_UNAVAILABLE") {
        return fail(response, 503, "StarAI service unavailable (HTTP 503).");
      }
      // The request never reached the relay (offline, DNS, proxy, or socket error).
      // Close the loopback socket without a synthetic HTTP status so agent-runtime
      // classifies it as a real NETWORK_ERROR instead of a relay HTTP 502.
      if (!response.destroyed) response.destroy();
      return;
    }
    if (signal.aborted) {
      await upstream.body?.cancel().catch(() => {});
      return fail(response, 401, "The local StarAI connection has changed.");
    }
    const rawRequestId = upstream.headers.get("X-Oneapi-Request-Id");
    const requestId = rawRequestId && /^\d{23}[A-Za-z0-9]{16}$/.test(rawRequestId) ? rawRequestId : undefined;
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
    upstreamStream.once("error", (err) => {
      streamError = err;
    });
    try {
      await pipeline(upstreamStream, response, { signal });
    } catch (error) {
      const cause = streamError ?? error;
      const isExpectedAbort = (cause instanceof Error && cause.name === "AbortError")
        && (disconnected.signal.aborted || scope.revoked.signal.aborted);
      if (streamError !== undefined || !isExpectedAbort) {
        const msg = cause instanceof Error ? cause.message : String(cause);
        const code = (cause as { code?: unknown } | null)?.code;
        lifecycle.onError?.({
          phase: "pipeline",
          route,
          status: upstream.status,
          ...(requestId ? { requestId } : {}),
          ...(typeof code === "string" ? { code } : {}),
          message: msg.slice(0, 240),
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
        retired: () => retired,
        enter: () => { inFlight += 1; },
        leave: () => {
          inFlight = Math.max(0, inFlight - 1);
          if (retired && inFlight === 0 && listener) {
            const current = listener;
            listener = undefined;
            active = undefined;
            stopListener(current, false);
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
        accountId, group, models: new Set(models), authorization: Buffer.from(`Bearer ${secretValue}`), revoked: new AbortController(),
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
        },
        rollback() { prepared = false; },
      };
    },
    /** Stop accepting new requests while allowing already-accepted streams to finish draining. */
    retire() {
      if (retired) return;
      retired = true;
      ++generation;
      if (inFlight === 0) {
        const current = listener;
        listener = undefined;
        active = undefined;
        stopListener(current, false);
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
    },
  };
}
