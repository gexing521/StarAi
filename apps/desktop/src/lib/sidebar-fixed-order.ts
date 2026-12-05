import { sessionArchived, sessionPinned } from "./sidebar-session-groups.ts";
import type { SessionSummary } from "@pi-desktop/shared";
import { normalizeProjectPath, type SessionMeta, type ProjectMeta } from "./sidebar-preferences.ts";

/** Existing positions are immutable until a drag; newly discovered rows lead. */
export function prependMissing<T extends { order?: number }>(
  keys: readonly string[], meta: Record<string, T>,
): Record<string, T> {
  const missing = [...new Set(keys)].filter((key) => meta[key]?.order === undefined);
  if (!missing.length) return meta;
  const next = { ...meta };
  for (const [key, value] of Object.entries(meta)) {
    if (value.order !== undefined) next[key] = { ...value, order: value.order + missing.length };
  }
  missing.forEach((key, order) => { next[key] = { ...next[key], order }; });
  return next;
}

export function reconcileSidebarOrder(state: {
  sessions: SessionSummary[];
  openProjectPaths: string[];
  sessionMeta: Record<string, SessionMeta>;
  projectMeta: Record<string, ProjectMeta>;
}) {
  const sessions = state.sessions.filter((row) => state.sessionMeta[row.id]?.order === undefined).sort((a, b) =>
    (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0)
    || a.id.localeCompare(b.id));
  return {
    sessionMeta: prependMissing(sessions.map((session) => session.id), state.sessionMeta),
    projectMeta: prependMissing(state.openProjectPaths.map((path) => normalizeProjectPath(path) || path), state.projectMeta),
  };
}

export function compareFixedSessions(a: SessionSummary, b: SessionSummary, meta: Record<string, SessionMeta>): number {
  const archived = Number(sessionArchived(a, meta[a.id])) - Number(sessionArchived(b, meta[b.id]));
  const pinned = Number(sessionPinned(b, meta[b.id])) - Number(sessionPinned(a, meta[a.id]));
  return archived || pinned || (meta[a.id]?.order ?? Number.MAX_SAFE_INTEGER) - (meta[b.id]?.order ?? Number.MAX_SAFE_INTEGER)
    || (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0) || a.id.localeCompare(b.id);
}

/** Reorder only peers: a row drop never changes project, pin or archive state. */
export function reorderSessionRows(sessions: SessionSummary[], meta: Record<string, SessionMeta>, sourceId: string, targetId: string, after: boolean): Record<string, SessionMeta> {
  const source = sessions.find((row) => row.id === sourceId);
  const target = sessions.find((row) => row.id === targetId);
  const sameBucket = (a: SessionSummary, b: SessionSummary) =>
    normalizeProjectPath(a.projectPath) === normalizeProjectPath(b.projectPath)
    && a.remoteHostKey === b.remoteHostKey && a.remoteProjectId === b.remoteProjectId
    && sessionPinned(a, meta[a.id]) === sessionPinned(b, meta[b.id])
    && sessionArchived(a, meta[a.id]) === sessionArchived(b, meta[b.id]);
  if (!source || !target || sourceId === targetId || !sameBucket(source, target)) return meta;
  const peers = sessions.filter((row) => sameBucket(row, source)).sort((a, b) => compareFixedSessions(a, b, meta));
  const keys = peers.map((row) => row.id).filter((id) => id !== sourceId);
  keys.splice(keys.indexOf(targetId) + Number(after), 0, sourceId);
  // Keep the global slots so the same rows remain stable in the all-sessions view.
  const slots = peers.map((row) => meta[row.id]?.order).filter((order): order is number => order !== undefined).sort((a, b) => a - b);
  const next = { ...meta };
  keys.forEach((id, index) => { next[id] = { ...meta[id], order: slots[index] ?? index }; });
  return next;
}

/** Assign explicit project positions without changing hidden project metadata. */
export function reorderProjectRows(paths: string[], meta: Record<string, ProjectMeta>): Record<string, ProjectMeta> {
  const keys = [...new Set(paths.map(normalizeProjectPath).filter((key): key is string => Boolean(key)))];
  if (keys.length < 2) return meta;
  const next = { ...meta };
  keys.forEach((key, order) => { next[key] = { ...meta[key], order }; });
  return next;
}
