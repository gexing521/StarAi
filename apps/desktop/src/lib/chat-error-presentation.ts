import { isCertificateVerificationError, isStarAiProviderId } from "@pi-desktop/shared";
import { isStarAiChatForbidden } from "./chat-launch-error";

export const KNOWN_HTTP_ERROR_STATUSES = [
  400,
  401,
  402,
  403,
  404,
  408,
  413,
  422,
  429,
  500,
  502,
  503,
  504,
] as const;

export type KnownHttpErrorStatus = (typeof KNOWN_HTTP_ERROR_STATUSES)[number];

const KNOWN_HTTP_STATUS_SET = new Set<number>(KNOWN_HTTP_ERROR_STATUSES);

const QUOTA_EXHAUSTED_PATTERN =
  /insufficient[_\s-]?quota|insufficient[_\s-]?balance|quota\s+is\s+not\s+enough|pre_consume_token_quota_failed|credit\s+balance\s+is\s+too\s+low|out\s+of\s+credits?|billing[_\s-]?hard[_\s-]?limit|余额不足|额度不足|配额不足|可用额度不足/i;

const STREAM_INTERRUPTED_PATTERN =
  /流读取失败|stream\s+(read\s+)?(failed|aborted|interrupted|closed|ended|error)|terminated|premature\s+close|unexpected\s+eof/i;

const HTTP_STATUS_IN_MESSAGE_PATTERN =
  /\b(?:HTTP\s*|status(?:\s+code)?\s*[:=]\s*|code\s*[:=]\s*|<\s*)(400|401|402|403|404|408|413|422|429|500|502|503|504)\b/i;

export type ChatErrorPresentationInput = {
  code?: string | null;
  message?: string | null;
  providerId?: string | null;
  providerStatus?: unknown;
  networkCode?: string | null;
  phase?: unknown;
};

export type ChatErrorPresentation = {
  summaryKey: string;
  badgeText: string;
  httpStatus?: KnownHttpErrorStatus;
  quotaExhausted: boolean;
  starAiForbidden: boolean;
  certificateFailure: boolean;
  configurationError: boolean;
};

export function extractKnownHttpStatus(
  providerStatus: unknown,
  message?: string | null,
): KnownHttpErrorStatus | undefined {
  if (typeof providerStatus === "number" && KNOWN_HTTP_STATUS_SET.has(providerStatus)) {
    return providerStatus as KnownHttpErrorStatus;
  }
  if (typeof providerStatus === "string" && /^\d{3}$/.test(providerStatus.trim())) {
    const parsed = Number(providerStatus.trim());
    if (KNOWN_HTTP_STATUS_SET.has(parsed)) return parsed as KnownHttpErrorStatus;
  }
  if (typeof message === "string" && message) {
    const match = HTTP_STATUS_IN_MESSAGE_PATTERN.exec(message);
    if (match) {
      const parsed = Number(match[1]);
      if (KNOWN_HTTP_STATUS_SET.has(parsed)) return parsed as KnownHttpErrorStatus;
    }
  }
  return undefined;
}

export function isQuotaExhaustedError(
  httpStatus: KnownHttpErrorStatus | undefined,
  message?: string | null,
): boolean {
  if (httpStatus === 402) return true;
  return typeof message === "string" && QUOTA_EXHAUSTED_PATTERN.test(message);
}

export function isStreamInterruptedError(input: {
  code?: string | null;
  message?: string | null;
  providerStatus?: unknown;
  phase?: unknown;
}): boolean {
  if (input.code === "STREAM_FAILED") return true;
  if (input.code !== "PROVIDER_ERROR") return false;
  if (input.phase === "stream") return true;
  if (input.providerStatus === 200) return true;
  return typeof input.message === "string" && STREAM_INTERRUPTED_PATTERN.test(input.message);
}

export function resolveChatErrorPresentation(
  input: ChatErrorPresentationInput,
  t: (key: string) => string,
): ChatErrorPresentation {
  const code = input.code ?? "";
  const networkCode = typeof input.networkCode === "string" ? input.networkCode : undefined;
  const httpStatus = extractKnownHttpStatus(input.providerStatus, input.message);
  const certificateFailure =
    code === "NETWORK_ERROR" && isCertificateVerificationError(networkCode);
  const quotaExhausted = isQuotaExhaustedError(httpStatus, input.message);
  const starAiUnauthorized =
    (httpStatus === 401 || (httpStatus === undefined && code === "PROVIDER_UNAUTHORIZED")) &&
    (isStarAiProviderId(input.providerId ?? undefined) ||
      (!input.providerId && input.message?.includes("StarAI chat request failed (HTTP 401).")));
  const starAiForbidden =
    !quotaExhausted &&
    isStarAiChatForbidden({
      code,
      message: input.message,
      providerId: input.providerId,
      providerStatus: httpStatus ?? input.providerStatus,
    });
  const streamInterrupted =
    !certificateFailure &&
    !quotaExhausted &&
    !starAiForbidden &&
    isStreamInterruptedError(input);

  let summaryKey = code ? `errors.${code}` : "chat.responseFailed";
  if (code === "CANVAS_CHANGED") {
    summaryKey = "drama.board.changed";
  } else if (certificateFailure) {
    summaryKey = "errors.providerCertificate";
  } else if (quotaExhausted) {
    summaryKey = "errors.quotaExhausted";
  } else if (starAiForbidden) {
    summaryKey = "errors.starAiChatForbidden";
  } else if (starAiUnauthorized) {
    summaryKey = "errors.starAiChatUnauthorized";
  } else if (streamInterrupted) {
    summaryKey = "errors.STREAM_FAILED";
  } else if (
    httpStatus !== undefined &&
    (code === "PROVIDER_ERROR" ||
      code === "PROVIDER_UNAUTHORIZED" ||
      code === "PROVIDER_RATE_LIMITED" ||
      code === "TIMEOUT" ||
      code === "MODEL_NOT_CONFIGURED" ||
      code === "CONTEXT_TOO_LARGE" ||
      !code)
  ) {
    summaryKey = `errors.httpStatus.${httpStatus}`;
  }

  let badgeText: string;
  if (quotaExhausted) {
    const note = t("errors.statusNote.quotaExhausted");
    badgeText = httpStatus !== undefined ? `HTTP ${httpStatus} · ${note}` : note;
  } else if (starAiForbidden) {
    badgeText = `HTTP 403 · ${t("errors.statusNote.403")}`;
  } else if (streamInterrupted) {
    badgeText = `STREAM_FAILED · ${t("errors.statusNote.streamInterrupted")}`;
  } else if (httpStatus !== undefined) {
    const noteKey = `errors.statusNote.${httpStatus}`;
    const note = t(noteKey);
    badgeText = note !== noteKey ? `HTTP ${httpStatus} · ${note}` : `HTTP ${httpStatus}`;
  } else if (code === "TIMEOUT") {
    badgeText = `TIMEOUT · ${t("errors.statusNote.timeout")}`;
  } else if (code === "NETWORK_ERROR") {
    const note = t("errors.statusNote.networkError");
    badgeText = networkCode ? `${note} · ${networkCode}` : `NETWORK_ERROR · ${note}`;
  } else {
    badgeText = networkCode ? `${code} · ${networkCode}` : code;
  }

  const configurationError =
    !starAiUnauthorized &&
    !starAiForbidden &&
    !quotaExhausted &&
    (code === "MODEL_NOT_CONFIGURED" ||
      code === "PROVIDER_SECRET_MISSING" ||
      code === "PROVIDER_UNAUTHORIZED");

  return {
    summaryKey,
    badgeText,
    httpStatus,
    quotaExhausted,
    starAiForbidden,
    certificateFailure,
    configurationError,
  };
}
