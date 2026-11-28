import i18n from "i18next";
import {
  fileReferenceLabel,
  splitComposerDirectoryPrompt,
} from "@pi-desktop/shared";

/**
 * Every shipped `chat.untitledTask` / `nav.newChat` label plus their historical
 * forms, so a placeholder is recognized regardless of the active locale. Kept in
 * sync with `PLACEHOLDER_TITLES` in `crates/host-core/src/sessions.rs`.
 */
const LEGACY_DEFAULT_TITLES = new Set([
  "new task",
  "new chat",
  "新建任务",
  "新对话",
  "新建任務",
  "新對話",
  "새 작업",
  "새 채팅",
  "tarefa sem título",
  "nova conversa",
  "yeni görev",
  "yeni sohbet",
  "neue aufgabe",
  "nouvelle tâche",
  "nueva tarea",
  "neuer chat",
  "nuevo chat",
  "nouvelle discussion",
]);
/** Sidebar/topbar title budget for the local first-prompt fallback. */
const PROMPT_FALLBACK_TITLE_LENGTH = 48;
export function untitledTaskTitle(): string {
  return translatedTitle("chat.untitledTask");
}

/// A missing or not-yet-initialized catalog must never break the composer
/// path that checks whether a session still carries a placeholder title.
function translatedTitle(key: string): string {
  const value = i18n.t(key);
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function isDefaultSessionTitle(title?: string | null): boolean {
  const trimmed = (title || "").trim().toLowerCase();
  return (
    !trimmed ||
    LEGACY_DEFAULT_TITLES.has(trimmed) ||
    trimmed === untitledTaskTitle() ||
    trimmed === translatedTitle("nav.newChat")
  );
}

const AT_PATH_REFERENCE =
  /(^|[\s"'=])@(?:"([^"]+)"|'([^']+)'|((?:~\/|\.{1,2}\/|[A-Za-z]:[\\/]|\/)[^\s]+))/g;

function isScratchPastedPath(path: string): boolean {
  return (
    /(?:^|[\\/])\.pi-desktop[\\/]scratch[\\/]/i.test(path) ||
    /(?:^|[\\/])pasted[\\/]pasted-[0-9a-f-]{8,}/i.test(path)
  );
}

/**
 * Deterministic title for the first prompt of a still-untitled session.
 * Strips internal scratch attachment paths and shortens raw `@/path/...` file
 * references so the immediate sidebar/topbar title stays human-readable before
 * the AI title summarizer upgrades it.
 */
export function promptFallbackSessionTitle(
  userPrompt: string,
  emptyTitle: string,
): string {
  const { text: withoutDirectories, paths: directoryPaths } =
    splitComposerDirectoryPrompt(userPrompt);
  const fallbackLabels: string[] = [];
  const cleanedPaths = withoutDirectories.replace(
    AT_PATH_REFERENCE,
    (match, prefix: string, doubleQuoted?: string, singleQuoted?: string, barePath?: string) => {
      const path = doubleQuoted ?? singleQuoted ?? barePath ?? "";
      if (!path || (!path.includes("/") && !path.includes("\\"))) return match;
      const label = fileReferenceLabel(path);
      if (label) fallbackLabels.push(label);
      // Scratch pasted attachments (`pasted-<uuid>.zip`) are transport noise when
      // the user also typed a request like "安装技能包"; keep only the basename as
      // a last resort when no prose was supplied.
      if (isScratchPastedPath(path)) return prefix;
      return `${prefix}${label}`;
    },
  );
  const prose = cleanedPaths
    .replace(/<dir>([^<>]+)<\/dir>/g, (_, rawPath: string) => {
      const label = fileReferenceLabel(rawPath);
      if (label) fallbackLabels.push(label);
      return "";
    })
    .trim()
    .replace(/\s+/g, " ");
  if (prose) {
    return prose.slice(0, PROMPT_FALLBACK_TITLE_LENGTH);
  }
  for (const dirPath of directoryPaths) {
    const label = fileReferenceLabel(dirPath);
    if (label) fallbackLabels.push(label);
  }
  const attachmentFallback = fallbackLabels
    .join(", ")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, PROMPT_FALLBACK_TITLE_LENGTH);
  return attachmentFallback || emptyTitle;
}
