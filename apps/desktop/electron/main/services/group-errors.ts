import type { GroupTurnFailure } from "@pi-desktop/shared";

/** Only stable, localized categories cross the renderer and persistence boundary. */
export function groupTurnFailure(error: unknown): GroupTurnFailure {
  const err = error as { code?: unknown; errorCode?: unknown; data?: { errorCode?: unknown } } | undefined;
  switch (err?.errorCode ?? err?.data?.errorCode ?? err?.code) {
    case "EMPTY_COMPLETION": return "empty";
    case "PROVIDER_RATE_LIMITED": return "rateLimit";
    case "CONTEXT_TOO_LARGE": return "context";
    case "PROVIDER_UNAUTHORIZED":
    case "STARAI_LOGIN_REQUIRED":
    case "MODEL_NOT_CONFIGURED": return "unavailable";
    default: return "failed";
  }
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { name?: string; errorCode?: string; code?: string };
  return e.name === "AbortError" || e.errorCode === "TURN_ABORTED" || e.code === "TURN_ABORTED";
}

const NON_RETRIABLE_GROUP_ERROR_CODES = new Set([
  "TURN_ABORTED", "PROVIDER_UNAUTHORIZED", "CONTEXT_TOO_LARGE", "MODEL_REFUSAL",
  "MODEL_NOT_CONFIGURED", "STARAI_LOGIN_REQUIRED", "STARAI_SESSION_REFUSAL",
]);
const RETRIABLE_GROUP_ERROR_CODES = new Set([
  "PROVIDER_ERROR", "STREAM_FAILED", "NETWORK_ERROR", "TIMEOUT",
  "PROVIDER_RATE_LIMITED", "STARAI_AUTH_BUSY", "EMPTY_COMPLETION",
]);
const TRANSIENT_GROUP_ERROR_PATTERN =
  /站点出错了|请稍后重试|temporarily|rate.?limit|overloaded|502|503|504|bad gateway|service unavailable|socket hang up|econnreset|etimedout|terminated/i;

export function isRetriableGroupTurnError(error: unknown): boolean {
  if (isAbortError(error)) return false;
  if (!error || typeof error !== "object") return TRANSIENT_GROUP_ERROR_PATTERN.test(String(error ?? ""));
  const err = error as {
    errorCode?: unknown;
    code?: unknown;
    message?: unknown;
    data?: { retriable?: unknown; errorCode?: unknown };
  };
  const code = String(err.errorCode ?? err.data?.errorCode ?? err.code ?? "");
  if (NON_RETRIABLE_GROUP_ERROR_CODES.has(code)) return false;
  if (err.data?.retriable === true) return true;
  if (RETRIABLE_GROUP_ERROR_CODES.has(code) && err.data?.retriable !== false) return true;
  return TRANSIENT_GROUP_ERROR_PATTERN.test(String(err.message ?? ""));
}
