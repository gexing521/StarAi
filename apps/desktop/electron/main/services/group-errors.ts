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
