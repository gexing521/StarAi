import { approvedGoalOutputs, type GroupActivityEntry, type GroupActivitySnapshot, type GroupArtifactEntry, type GroupArtifactKind, type GroupRunState } from "@pi-desktop/shared";
import type { KnowledgeHostClient } from "./employee-knowledge-service.ts";
import type { GroupToolStateSnapshot } from "./group-tools.ts";

export const MAX_GROUP_ACTIVITY_ENTRIES = 80;
export const MAX_GROUP_ARTIFACT_ENTRIES = 80;

const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif|svg|bmp|avif)$/i;
const VIDEO_EXT = /\.(?:mp4|mov|webm|mkv|avi|m4v)$/i;
const AUDIO_EXT = /\.(?:mp3|wav|m4a|ogg|flac|aac|opus)$/i;

export function classifyGroupArtifactKind(filePath: string, toolName?: string): GroupArtifactKind {
  if (toolName === "GenerateImages" || IMAGE_EXT.test(filePath)) return "image";
  if (toolName === "GenerateVideo" || VIDEO_EXT.test(filePath)) return "video";
  if (toolName === "GenerateAudio" || AUDIO_EXT.test(filePath)) return "audio";
  return "file";
}

export function summarizeGroupToolArgs(
  toolName: string,
  args: Record<string, unknown>,
  redact: (text: string) => string,
): string | undefined {
  const candidate =
    typeof args.path === "string" ? args.path
    : typeof args.command === "string" ? args.command
    : typeof args.instruction === "string" ? args.instruction
    : typeof args.query === "string" ? args.query
    : typeof args.url === "string" ? args.url
    : typeof args.pattern === "string" ? args.pattern
    : typeof args.id === "string" ? args.id
    : typeof args.action === "string" ? args.action
    : typeof args.prompt === "string" ? args.prompt
    : undefined;
  if (!candidate) return undefined;
  const cleaned = redact(candidate).replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, 140) : undefined;
}

type PersistedRunRow = {
  state?: GroupRunState;
  toolState?: GroupToolStateSnapshot;
  updatedAt?: number;
};

function mergeArtifacts(lists: ReadonlyArray<readonly GroupArtifactEntry[] | undefined>): GroupArtifactEntry[] {
  const byPath = new Map<string, GroupArtifactEntry>();
  for (const list of lists) {
    for (const item of list ?? []) {
      if (!item || typeof item.path !== "string" || !item.path.trim()) continue;
      const key = item.path.replaceAll("\\", "/").trim();
      const existing = byPath.get(key);
      if (!existing || item.updatedAt >= existing.updatedAt) {
        byPath.set(key, item);
      }
    }
  }
  return [...byPath.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_GROUP_ARTIFACT_ENTRIES);
}

function mergeActivity(lists: ReadonlyArray<readonly GroupActivityEntry[] | undefined>): GroupActivityEntry[] {
  const byId = new Map<string, GroupActivityEntry>();
  for (const list of lists) {
    for (const item of list ?? []) {
      if (!item || typeof item.id !== "string" || !item.id) continue;
      byId.set(item.id, item);
    }
  }
  return [...byId.values()]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, MAX_GROUP_ACTIVITY_ENTRIES);
}

function legacyReceiptsToActivity(receipts: readonly string[] | undefined, fallbackTs: number): GroupActivityEntry[] {
  if (!receipts?.length) return [];
  const entries: GroupActivityEntry[] = [];
  for (let i = 0; i < receipts.length; i += 1) {
    try {
      const parsed = JSON.parse(receipts[i]!) as {
        employee?: string;
        toolName?: string;
        ok?: boolean;
        paths?: string[];
      };
      if (!parsed.toolName) continue;
      entries.push({
        id: `legacy:${i}:${parsed.employee ?? "unknown"}:${parsed.toolName}`,
        timestamp: fallbackTs + i,
        round: 1,
        employeeId: parsed.employee ?? "",
        employeeName: parsed.employee ?? "",
        toolName: parsed.toolName,
        status: parsed.ok === false ? "failed" : "ok",
        ...(Array.isArray(parsed.paths) && parsed.paths.length ? { paths: parsed.paths } : {}),
      });
    } catch {
      // Ignore malformed legacy receipts.
    }
  }
  return entries;
}

function taskOutputsToArtifacts(state: GroupRunState | undefined, fallbackTs: number): GroupArtifactEntry[] {
  if (!state?.tasks?.length) return [];
  const items: GroupArtifactEntry[] = [];
  for (const task of state.tasks) {
    if (task.status !== "done" || task.note || !task.outputs?.length) continue;
    for (const filePath of task.outputs) {
      if (typeof filePath !== "string" || !filePath.trim()) continue;
      items.push({
        path: filePath.trim(),
        kind: classifyGroupArtifactKind(filePath),
        employeeId: task.assigneeId,
        employeeName: task.assigneeId,
        toolName: "GroupTaskPlan",
        round: state.round ?? 1,
        updatedAt: fallbackTs,
      });
    }
  }
  return items;
}

/** Collect merged group artifacts and tool activity from live state and SQLite run ledger. */
export async function collectGroupActivity(
  host: KnowledgeHostClient | null,
  sessionId: string,
  liveToolState?: GroupToolStateSnapshot,
  liveRunState?: GroupRunState,
): Promise<GroupActivitySnapshot> {
  let persisted: PersistedRunRow | undefined;
  if (host) {
    try {
      const res = await host.call<{ run?: PersistedRunRow | null }>("groupRuns.get", { sessionId });
      persisted = res?.run ?? undefined;
    } catch {
      // Fallback gracefully when ledger RPC is unavailable.
    }
  }

  const persistedTs = persisted?.updatedAt ?? persisted?.state?.updatedAt ?? Date.now();
  const persistedTool = persisted?.toolState;
  const persistedActivity = persistedTool?.activity?.length
    ? persistedTool.activity
    : legacyReceiptsToActivity(persistedTool?.receipts, persistedTs);
  const liveActivity = liveToolState?.activity;

  const artifacts = mergeArtifacts([
    taskOutputsToArtifacts(persisted?.state, persistedTs),
    taskOutputsToArtifacts(liveRunState, liveRunState?.updatedAt ?? Date.now()),
    persistedTool?.artifacts,
    liveToolState?.artifacts,
  ]);
  const activity = mergeActivity([persistedActivity, liveActivity]);

  const latest = liveRunState ?? persisted?.state;
  const approvedOutputs = latest?.sessionId === sessionId ? approvedGoalOutputs(latest) : [];
  return { sessionId, artifacts, activity, ...(approvedOutputs.length ? { approvedOutputs } : {}) };
}
