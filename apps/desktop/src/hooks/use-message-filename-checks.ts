import { useShallow } from "zustand/react/shallow";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { createChatFileVerificationQueue, MAX_MESSAGE_CANDIDATES } from "../lib/verified-chat-files";
import { useSlotSessionId } from "../plugins/renderer-slots/use-slots";
import { useAppStore } from "../stores/app-store";
import { useChatNativeFilesAllowed } from "./use-chat-session-capability";
import { TurnWrittenFiles } from "./use-preview-target";

export const scheduleVerification = createChatFileVerificationQueue();

// One budget across all blocks of a message, including replacements of its
// streaming tail. Cache booleans only; the opener must resolve again on click.
function messageChecks(sessionId: string, evidenceFor?: (ref: string) => string[]) {
  const checks = new Map<string, Promise<boolean>>();
  let controller: AbortController | undefined;
  return {
    check(path: string) {
      const existing = checks.get(path);
      if (existing || checks.size >= MAX_MESSAGE_CANDIDATES) return existing;
      controller ??= new AbortController();
      const result = scheduleVerification(async () => {
        const { match } = await api.fsResolveRef(path, sessionId, { search: "snapshot", evidence: evidenceFor?.(path) });
        return match != null && match.target !== "directory";
      }, controller.signal).catch(() => {
        console.warn("Chat file reference verification failed");
        return false;
      });
      checks.set(path, result);
      return result;
    },
    cancel() {
      controller?.abort();
      controller = undefined;
      checks.clear();
    },
  };
}

type Checks = ReturnType<typeof messageChecks>;
export type FilenameChecksValue = Checks | "standalone" | "disabled" | null;
export const FilenameChecks = createContext<FilenameChecksValue>(null);

export function useMessageFilenameChecks(standalone: boolean, workspaceRoot?: string | null, revision?: object) {
  const paneId = useSlotSessionId();
  const allowed = useChatNativeFilesAllowed();
  const { evidenceFor } = useContext(TurnWrittenFiles);
  const [id, projectPath, branch, status] = useAppStore(useShallow((s) => {
    const owner = !standalone && allowed
      ? s.sessions.find((item) => item.id === (paneId || s.activeSessionId)) : undefined;
    return [owner?.id, owner?.projectPath, owner?.worktree?.branch, owner?.worktree?.status] as const;
  }));
  // Invalidate results even if a workspace or worktree changes under the same ID.
  const checks = useMemo(() => id ? messageChecks(id, evidenceFor) : null,
    [id, workspaceRoot, projectPath, branch, status, revision, evidenceFor]);
  useEffect(() => () => checks?.cancel(), [checks]);
  return standalone ? "standalone" : checks;
}

export function useFilenameConfirmed(path: string | undefined) {
  const checks = useContext(FilenameChecks);
  const [confirmed, setConfirmed] = useState<{ checks: Checks; path: string } | null>(null);
  useEffect(() => {
    if (!path || !checks || checks === "standalone" || checks === "disabled" || /[\\/]/.test(path)) return;
    let current = true;
    void checks.check(path)?.then((found) => {
      if (current && found) setConfirmed({ checks, path });
    });
    return () => { current = false; };
  }, [checks, path]);
  return checks === "standalone" || (confirmed?.checks === checks && confirmed.path === path);
}
