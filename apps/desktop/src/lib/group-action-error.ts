import i18n from "i18next";

/** Must match the main process code for an action a newer send or a Stop replaced. */
const GROUP_SUPERSEDED = "GROUP_SUPERSEDED";

export type GroupAction = "send" | "regenerate" | "continue";

/** The stable code a group IPC failure carries, if any. */
export function groupActionErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const err = error as { errorCode?: unknown; code?: unknown };
  const code = err.errorCode ?? err.code;
  return typeof code === "string" && code ? code : null;
}

/**
 * The toast text for a failed group send or regeneration, or null when the
 * action was only replaced by a newer one and nothing failed.
 */
export function groupActionErrorText(error: unknown, action: GroupAction): string | null {
  const code = groupActionErrorCode(error);
  if (code === GROUP_SUPERSEDED) return null;
  if (code === "GROUP_GOAL_STORAGE_UNAVAILABLE") return i18n.t("groupChat.goal.storageUnavailable");
  if (code === "AGENT_BUSY") return i18n.t("groupChat.participation.notices.busy");
  if (action === "regenerate") {
    return code === "INVALID_ARGUMENT"
      ? i18n.t("groupChat.participation.notices.regenerateUnavailable")
      : i18n.t("groupChat.participation.notices.regenerateFailed");
  }
  if (action === "continue" && code === "INVALID_ARGUMENT") {
    return i18n.t("groupChat.participation.notices.continueUnavailable");
  }
  return error instanceof Error && error.message ? error.message : String(error);
}
