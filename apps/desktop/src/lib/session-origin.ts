import type { SessionSummary } from "@pi-desktop/shared";

/**
 * A scheduled-task run owns its transcript: `scheduled.run` creates the session
 * and records it in `task_runs`, and the host reports that ownership back as
 * `scheduledRun` on every session summary (issue #1291).
 *
 * Those transcripts are entered from the Scheduled page — the task's own run
 * history reads them in place — so the SessionList's project groups, its pinned
 * rows, and global session search never list them. The session is still in the
 * store, because opening it from the Scheduled page must resolve its title,
 * source, and capabilities like any other conversation.
 *
 * Ownership is derived, never stored on the session: deleting the task removes
 * the `task_runs` row, so its transcripts return to the ordinary lists instead
 * of becoming unreachable.
 */
export function isAutomationSession(
  session: Pick<SessionSummary, "scheduledRun"> | null | undefined,
): boolean {
  return session?.scheduledRun === true;
}

/**
 * The conversations a session list may offer to enter. Automation transcripts
 * are entered from the Scheduled page — that task's run history reads them in
 * place — so the SessionList's groups, search's recents view, and the tray drop
 * them before they can be listed or switched to.
 */
export function listableSessions<T extends Pick<SessionSummary, "scheduledRun" | "canvasId">>(
  sessions: readonly T[],
): T[] {
  return sessions.filter((session) => !session.canvasId && !isAutomationSession(session));
}

/** Session ids that currently have at least one unread task notification. */
export function unreadNotificationSessionIds(
  notifications: readonly { sessionId: string; readAt?: string | null }[],
): Set<string> {
  const ids = new Set<string>();
  for (const notification of notifications) {
    if (!notification.readAt && notification.sessionId) {
      ids.add(notification.sessionId);
    }
  }
  return ids;
}

/**
 * Unread notification count belonging to automation (scheduled-run) sessions.
 * Because those transcripts are deliberately hidden from sidebar project lists,
 * the Scheduled navigation row surfaces their unread count instead.
 */
export function unreadAutomationNotificationCount(
  sessions: readonly Pick<SessionSummary, "id" | "scheduledRun">[],
  notifications: readonly { sessionId: string; readAt?: string | null }[],
): number {
  const automationIds = new Set<string>();
  for (const session of sessions) {
    if (isAutomationSession(session)) automationIds.add(session.id);
  }
  if (automationIds.size === 0) return 0;
  let count = 0;
  for (const notification of notifications) {
    if (!notification.readAt && automationIds.has(notification.sessionId)) {
      count += 1;
    }
  }
  return count;
}
