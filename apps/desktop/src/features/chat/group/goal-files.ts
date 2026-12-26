import {
  MAX_COMPOSER_FILES, MAX_COMPOSER_PASTE_FILE_BYTES, MAX_COMPOSER_PASTE_TOTAL_BYTES,
  resolvePreviewMediaMime, type GroupGoalInputType,
} from "@pi-desktop/shared";
import { isImageFilePath } from "../composer/editor";

/** Send only a fixed category to the pre-session planner. Names and contents stay local. */
export function goalInputType(file: File): GroupGoalInputType {
  const media = resolvePreviewMediaMime(file.name, file.type);
  if (media) return media.mediaKind;
  if (file.type.startsWith("audio/")) return "audio";
  if (file.type.startsWith("video/")) return "video";
  if (file.type.startsWith("image/") || isImageFilePath(file.name)) return "image";
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) return "pdf";
  if (/\.(?:csv|tsv|xls[xm]?|ods|numbers)$/i.test(file.name)) return "spreadsheet";
  if (/\.(?:doc[xm]?|odt|rtf|pages)$/i.test(file.name)) return "document";
  if (/\.(?:ppt[xm]?|odp|key)$/i.test(file.name)) return "presentation";
  if (/\.(?:zip|tar|gz|7z|rar)$/i.test(file.name)) return "archive";
  return file.type.startsWith("text/") || /\.(?:md|txt|json|log)$/i.test(file.name) ? "text" : "file";
}

export type GoalFileIssue = "folderDrop" | "fileLimit" | "largePaste";

/** Keep the native File objects until launch. Picker tokens would expire while editing a plan. */
export function addGoalFiles(
  current: File[], incoming: File[], pathOf: (file: File) => string | null,
): { files: File[]; issue?: GoalFileIssue } {
  const seen = new Set<string | File>();
  const files: File[] = [];
  let byteCount = 0;
  for (const file of [...current, ...incoming]) {
    const path = pathOf(file);
    const key = path || file;
    if (seen.has(key)) continue;
    if (files.length >= MAX_COMPOSER_FILES) return { files: current, issue: "fileLimit" };
    if (!path) {
      byteCount += file.size;
      if (file.size > MAX_COMPOSER_PASTE_FILE_BYTES || byteCount > MAX_COMPOSER_PASTE_TOTAL_BYTES) {
        return { files: current, issue: "largePaste" };
      }
    }
    seen.add(key);
    files.push(file);
  }
  return { files: files.length === current.length ? current : files };
}
