/**
 * Host-owned one-shot completion behind the plugin `agent.complete` API. No
 * session history is implied: the caller supplies the full Context and tools
 * stay empty.
 */

import type {
  Api,
  AssistantMessageEventStream,
  Context,
  Model,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { addUsage, type MessageUsage, type ThinkingLevel } from "@pi-desktop/shared";
import { publicSummaryObserver } from "./public-summary.js";
import { accountModelStream } from "./request-usage.js";
import { requestThinkingLevel } from "./thinking-level.js";
import { classifyAgentError } from "./agent-errors.js";
import { clampOutputToContext } from "./output-cap.js";
import { assistantContent, usageFromPi } from "./agent-messages.js";
import {
  buildProviderModel,
  copilotRequestHeaders,
  createProviderModels,
  providerRequestFetch,
  type RuntimeProviderConfig,
} from "./provider-binding.js";
import {
  openCodeEndpointFromProvider,
  withOpenCodeSessionHeaders,
} from "./opencode-session-headers.js";
import { withSessionAffinityOptions } from "./session-affinity.js";
import { mergeProviderHeaders, withProviderHeaders } from "./provider-headers.js";
import {
  createProviderTransportHealth,
  withProviderFetchFailure,
  type ProviderFetchFailure,
} from "./provider-transport-recovery.js";
import {
  captureProviderResponse,
  createProviderRetryStream,
  PROVIDER_RATE_LIMIT_MAX_RETRIES,
  PROVIDER_TRANSIENT_MAX_RETRIES,
  isTransientProviderRetryCode,
  streamIdleTimeoutMs,
  withStreamIdleAttempt,
  type ProviderRetryController,
} from "./provider-retry.js";

export type OneShotCompleteStream = (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream;

export type OneShotCompleteOptions = {
  signal?: AbortSignal;
  stream?: OneShotCompleteStream;
  /** Optional hard cap for callers whose response schema has a small bound. */
  maxOutputTokens?: number;
  /** Opt into JSON object output for tool-free OpenAI Chat Completions only. */
  jsonObject?: boolean;
  emptyErrorCode?: string;
  emptyErrorMessage?: string;
  /** Conversation id forwarded to OpenCode as `x-opencode-session`. */
  sessionId?: string;
  /**
   * Observe each physical attempt's identified usage as it is reported, so a
   * caller can write the ledger even when a later attempt fails.
   */
  onUsage?: (usage: MessageUsage) => void;
  /**
   * Observe the cumulative visible text of the current request as it streams.
   * Each physical request starts again from its own text, so a caller must
   * treat a value that does not extend the previous one as a replacement.
   */
  onText?: (text: string) => void;
  /** Cumulative provider-published summary only; separate from reply text and replay state. */
  onThinking?: (summary: string) => void;
  /**
   * Zero-event idle budget per network attempt. Defaults to the shared stream
   * watchdog (`PI_DESKTOP_STREAM_IDLE_TIMEOUT_MS`); `0` disables it.
   */
  idleTimeoutMs?: number;
  /** Test hook for the retry backoff; production waits on an abortable timer. */
  retrySleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Observe pre-stream retry progress so callers can surface recovery status in the UI. */
  onRetry?: ProviderRetryController["onRetry"];
  /** Override pre-stream transient retry count (defaults to PROVIDER_TRANSIENT_MAX_RETRIES). */
  maxTransientRetries?: number;
  /** Override pre-stream rate-limit retry count (defaults to PROVIDER_RATE_LIMIT_MAX_RETRIES). */
  maxRateLimitRetries?: number;
  /** Optional hook invoked when consecutive unanswered transport failures warrant a pool rebuild. */
  onTransportRebuild?: () => void;
};

export type OneShotCompleteResult = {
  text: string;
  usage?: MessageUsage;
};

function completeError(
  code: string,
  message: string,
  details?: Record<string, unknown>,
  retriable = false,
): Error & { errorCode: string; data?: Record<string, unknown> } {
  return Object.assign(new Error(message), {
    errorCode: code,
    data: { ...(details ?? {}), errorCode: code, retriable },
  });
}

function withJsonObject(options: SimpleStreamOptions): SimpleStreamOptions {
  return {
    ...options,
    onPayload: async (payload, model) => {
      const replacement = await options.onPayload?.(payload, model);
      const body = replacement === undefined ? payload : replacement;
      if (!body || typeof body !== "object" || Array.isArray(body)) return replacement;
      if ("tools" in body && Array.isArray(body.tools) && body.tools.length) return replacement;
      return { ...body, response_format: { type: "json_object" } };
    },
  };
}

/** Single provider exchange. Only the bounded employee loop may dispatch its calls. */
export async function requestCompletion(
  provider: RuntimeProviderConfig,
  context: Context,
  thinkingLevel: ThinkingLevel,
  options: OneShotCompleteOptions = {},
) {
  const model = buildProviderModel(provider);
  const models = createProviderModels(provider, model);
  const streamSimple =
    options.stream ??
    ((requestModel, requestContext, streamOptions) =>
      models.streamSimple(requestModel, requestContext, streamOptions));
  let usage: MessageUsage | undefined;
  let providerStatus: number | undefined;
  let providerHeaders: Record<string, string> | undefined;
  let providerFailure: ProviderFetchFailure | undefined;
  let transientRetryAttempt = 0;
  let rateLimitRetryAttempt = 0;
  let sawStart = false;
  const maxTransientRetries = Math.max(0, options.maxTransientRetries ?? PROVIDER_TRANSIENT_MAX_RETRIES);
  const maxRateLimitRetries = Math.max(0, options.maxRateLimitRetries ?? PROVIDER_RATE_LIMIT_MAX_RETRIES);
  const transportHealth = createProviderTransportHealth();

  const requestOptions: SimpleStreamOptions = withProviderHeaders(
    withOpenCodeSessionHeaders(
      {
        maxTokens: clampOutputToContext(
          model,
          context,
          options.maxOutputTokens === undefined
            ? undefined
            : Math.min(model.maxTokens, Math.max(1, Math.floor(options.maxOutputTokens))),
        ),
        ...(options.signal ? { signal: options.signal } : {}),
        maxRetries: 0,
        reasoning: requestThinkingLevel(model, thinkingLevel),
        fetch: providerRequestFetch(
          model.api,
          captureProviderResponse(undefined, (response, _requestBytes, failure) => {
            providerStatus = response?.status;
            providerHeaders = response?.headers;
            providerFailure = failure;
            if (response) {
              transportHealth.observeResponse();
            } else if (failure && transportHealth.observeFailure(failure)) {
              options.onTransportRebuild?.();
            }
          }),
          provider.authKind,
        ),
      },
      {
        ...openCodeEndpointFromProvider(provider, model),
        sessionId: options.sessionId,
      },
    ),
    mergeProviderHeaders(
      copilotRequestHeaders(provider, context),
      provider.headers,
    ),
    model.api,
  );
  // A one-shot call spends the session's credential like any turn does, so it
  // carries the session id too; a caller that supplies none keeps an unkeyed
  // request, and an endpoint that is not stamped is returned unchanged.
  const sessionOptions = withSessionAffinityOptions(requestOptions, {
    provider,
    api: model.api,
    baseUrl: model.baseUrl,
    sessionId: options.sessionId,
  });
  let previousSummary = "";
  const stream = createProviderRetryStream(
    model,
    context,
    options.jsonObject && model.api === "openai-completions" && !context.tools?.length
      ? withJsonObject(sessionOptions) : sessionOptions,
    // A connection the provider never closes must not hang the caller: a
    // silent attempt ends as a retriable stream failure, as in a session turn.
    (retryOptions) => {
      // A new physical attempt must never append to the abandoned draft.
      const publish = options.onThinking;
      if (previousSummary && publish) {
        previousSummary = "";
        try { publish(""); } catch { /* Observers never fail a request. */ }
      }
      return withStreamIdleAttempt(model, retryOptions, options.idleTimeoutMs ?? streamIdleTimeoutMs(), timedOptions => {
        const observe = publish && publicSummaryObserver(model, provider.id, summary => {
          if (timedOptions.signal?.aborted) return;
          previousSummary = summary;
          publish(summary);
        });
        const streamOptions = observe ? {
          ...timedOptions,
          onProviderStreamEvent: (data: unknown, eventModel: Model<Api>) => {
            observe(data);
            return timedOptions.onProviderStreamEvent?.(data, eventModel);
          },
        } : timedOptions;
        return accountModelStream(model, () => streamSimple(model, context, streamOptions), {
          providerId: provider.id, nativeCost: provider.modelConfig?.nativeCost,
          onUsage: attemptUsage => {
            usage = addUsage(usage, attemptUsage);
            options.onUsage?.(attemptUsage);
          },
        });
      });
    },
    {
      claim: (error, phase) => {
        if (phase !== "request" || !error.retriable) return undefined;
        if (error.code === "PROVIDER_RATE_LIMITED") {
          if (rateLimitRetryAttempt >= maxRateLimitRetries) {
            return undefined;
          }
          rateLimitRetryAttempt += 1;
          return rateLimitRetryAttempt;
        }
        if (!isTransientProviderRetryCode(error.code)) return undefined;
        if (transientRetryAttempt >= maxTransientRetries) {
          return undefined;
        }
        transientRetryAttempt += 1;
        return transientRetryAttempt;
      },
      headers: () => providerHeaders,
      status: () => providerStatus,
      failure: () => providerFailure,
      ...(options.onRetry ? { onRetry: options.onRetry } : {}),
      ...(options.retrySleep ? { sleep: options.retrySleep } : {}),
    },
  );
  for await (const event of stream) {
    if (event.type === "start") sawStart = true;
    if (options.onText && (event.type === "text_delta" || event.type === "text_end")) {
      try { options.onText(assistantContent(event.partial.content).text); } catch { /* Observers never fail a request. */ }
    }
  }
  const result = await stream.result();

  if (result.stopReason === "aborted") {
    throw completeError("TURN_ABORTED", "The completion was aborted.");
  }
  if (result.stopReason === "error") {
    const phase = sawStart ? "stream" : "request";
    let classified = withProviderFetchFailure(
      classifyAgentError(result.errorMessage || "Completion failed."),
      providerFailure,
    );
    // Match runtime.ts: any mid-stream drop without an explicit HTTP status
    // belongs to the retriable STREAM_FAILED recovery path.
    if (
      phase === "stream" &&
      (classified.code === "NETWORK_ERROR" ||
        (classified.code === "PROVIDER_ERROR" &&
          classified.details?.providerStatus === undefined))
    ) {
      classified = { ...classified, code: "STREAM_FAILED", retriable: true };
    }
    const headerReqId = providerHeaders?.["x-oneapi-request-id"];
    const bodyReqId = result.errorMessage?.match(/\b(\d{23}[A-Za-z0-9]{16})\b/)?.[1];
    const requestId = (headerReqId && /^\d{23}[A-Za-z0-9]{16}$/.test(headerReqId) ? headerReqId : bodyReqId);
    throw completeError(
      classified.code,
      classified.message,
      {
        ...classified.details,
        phase,
        ...(providerStatus !== undefined ? { providerStatus } : {}),
        ...(requestId ? { requestId } : {}),
        attempts: 1 + transientRetryAttempt + rateLimitRetryAttempt,
      },
      classified.retriable,
    );
  }

  return { result, usage: usage ?? usageFromPi(result.usage) };
}

export async function completeOneShot(
  provider: RuntimeProviderConfig,
  context: Context,
  thinkingLevel: ThinkingLevel,
  options: OneShotCompleteOptions = {},
): Promise<OneShotCompleteResult> {
  const { result, usage } = await requestCompletion(provider,
    context.tools?.length ? { ...context, tools: [] } : context, thinkingLevel, options);
  const text = assistantContent(result.content).text.trim();
  if (!text) {
    throw completeError(
      options.emptyErrorCode ?? "EMPTY_COMPLETION",
      options.emptyErrorMessage ?? "The model returned no text.",
    );
  }
  return { text, usage };
}
