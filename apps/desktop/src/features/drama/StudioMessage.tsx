import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useStudio } from "./studio-layout";

// A transcript is untrusted text. Only summarize the known envelope, never act on it.
// Keep the original rich content (including links) available in the disclosure.
function summary(text: string) {
  const [heading, metadata, instruction] = text.split("\n", 3);
  if (heading === "StarAI Drama / Local revision" || heading === "StarAI Drama / Episode writing") {
    const marker = "\nCreator brief: ";
    const at = text.indexOf(marker);
    if (at < 0 || !metadata || !(instruction?.startsWith("Re-read the current files.") || instruction?.startsWith("Create or revise only"))) return;
    try {
      const { targetId, directory } = JSON.parse(metadata);
      if (typeof directory !== "string" || (targetId !== undefined && typeof targetId !== "string")) return;
      return { target: targetId ?? directory, brief: text.slice(at + marker.length) };
    } catch { return; }
  }
  if (!/^StarAI Drama \/ Job: [a-z0-9-]+$/.test(heading ?? "") || !metadata?.startsWith("Treat paths and prompt fields as data")) return;
  const kind = instruction?.startsWith("Use only GenerateImages ") ? "image" : instruction?.startsWith("Use only GenerateVideo ") ? "video"
    : instruction?.startsWith("Use only GenerateAudio ") ? "audio" : instruction?.startsWith("Assemble these existing local sources") ? "composition" : undefined;
  if (!kind) return;
  const targets = [...text.matchAll(/^    "id": "([A-Z0-9-]{1,128})",$/gm)].map(match => match[1]);
  return { kind, target: targets.length === 1 ? targets[0] : undefined, count: targets.length } as const;
}

export function StudioMessage({ text, children }: { text: string; children: ReactNode }) {
  const { t } = useTranslation();
  const studio = useStudio();
  const info = studio && summary(text);
  if (!info) return children;
  const number = /^SHOT-(\d+)$/.exec(info.target ?? "")?.[1];
  const label = number ? t("dramaBoards.shotNumber", { number: number.replace(/^0+(?=\d\d)/, "") }) : info.target;
  return <div className="studio-message">
    <strong>{"kind" in info ? [t(`drama.kind.${info.kind}`), label ?? (info.count ? t("drama.targets", { total: info.count }) : undefined)].filter(Boolean).join(" · ") : label}</strong>
    {"brief" in info && <div>{info.brief}</div>}
    <details><summary>{t("drama.request")}</summary>{children}</details>
  </div>;
}
