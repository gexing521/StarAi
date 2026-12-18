import type { MessageAttachment } from "@pi-desktop/shared";
import { useContext, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { splitChatText } from "../lib/chat-links";
import { chatFileCandidates, verifiedChatSegments, verifyChatFiles } from "../lib/verified-chat-files";
import { useAppStore } from "../stores/app-store";
import { FilenameChecks, scheduleVerification } from "./use-message-filename-checks";

const EMPTY: ReadonlySet<string> = new Set();

/** Confirmation belongs to this text and workspace path/session, never the next one. */
export function useVerifiedChatText(text: string, attachments?: readonly MessageAttachment[]) {
  const workspacePath = useAppStore((s) => s.workspace?.path);
  const checks = useContext(FilenameChecks);
  const sessionId = useAppStore((s) => checks ? undefined : s.activeSessionId);
  const request = useMemo(() => {
    const segments = splitChatText(text, workspacePath);
    const trusted = new Set(attachments?.map((attachment) => attachment.ref));
    return { segments, trusted, sessionId, checks, paths: chatFileCandidates(segments, trusted) };
  }, [text, workspacePath, sessionId, attachments, checks]);
  const [result, setResult] = useState<{
    request: typeof request;
    verified: ReadonlySet<string>;
  } | null>(null);
  useEffect(() => {
    if (request.paths.length === 0 || request.checks === "standalone" || request.checks === "disabled") return;
    const owner = request.checks && typeof request.checks === "object" ? request.checks : null;
    const controller = new AbortController();
    void verifyChatFiles(
      request.paths,
      (path) => owner ? owner.check(path) ?? Promise.resolve(false) : scheduleVerification(
        async () => (await api.fsResolveRef(path, request.sessionId ?? undefined, { search: "snapshot" })).match != null,
        controller.signal,
      ),
      controller.signal,
      // Avoid logging the message, path, or an arbitrary IPC error payload.
      () => console.warn("Chat file reference verification failed"),
    ).then((verified) => {
      if (!controller.signal.aborted) setResult({ request, verified });
    });
    return () => controller.abort();
  }, [request]);
  const verified = new Set([...request.trusted, ...(result?.request === request ? result.verified : EMPTY)]);
  return verifiedChatSegments(request.segments, verified);
}
