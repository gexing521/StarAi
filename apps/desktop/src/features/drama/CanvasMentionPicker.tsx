import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, FileCode2, FolderOpen } from "lucide-react";
import { Button } from "../../components/ui";
import { api } from "../../lib/api";
import { CardKindIcon } from "./CanvasInspector";
import type { Card } from "./canvas-graph";

const IMPORTABLE_EXT = /\.(?:png|jpe?g|webp|mp4|mov|webm|mp3|wav|ogg|m4a|flac|md|markdown|txt|json|jsonl|ya?ml|toml|csv|tsv|srt|vtt|lrc|xml|html|css|[jt]sx?|mjs|cjs|py|go|rs|java|kt|swift|c|cpp|h|sh|sql)$/iu;

export type MentionOption =
  | { key: string; kind: "card"; id: string; cardKind: Card["kind"]; title: string; selected: boolean }
  | { key: string; kind: "file"; path: string; title: string };

async function listProjectCandidates(sessionId: string): Promise<string[]> {
  try {
    const root = await api.fsList("", sessionId);
    const files: string[] = [];
    const dirs: string[] = [];
    for (const entry of root.entries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.kind === "file" && IMPORTABLE_EXT.test(entry.name)) files.push(entry.name);
      else if (entry.kind === "dir" && entry.name !== "node_modules" && entry.name !== "Canvas" && dirs.length < 6) {
        dirs.push(entry.name);
      }
    }
    for (const dir of dirs) {
      if (files.length >= 48) break;
      try {
        const sub = await api.fsList(dir, sessionId);
        for (const entry of sub.entries) {
          if (entry.name.startsWith(".")) continue;
          if (entry.kind === "file" && IMPORTABLE_EXT.test(entry.name)) {
            files.push(`${dir}/${entry.name}`);
          } else if (entry.kind === "dir" && files.length < 40) {
            try {
              const deep = await api.fsList(`${dir}/${entry.name}`, sessionId);
              for (const leaf of deep.entries) {
                if (leaf.kind === "file" && !leaf.name.startsWith(".") && IMPORTABLE_EXT.test(leaf.name)) {
                  files.push(`${dir}/${entry.name}/${leaf.name}`);
                  if (files.length >= 48) break;
                }
              }
            } catch {
              // Skip unreadable nested folders.
            }
          }
          if (files.length >= 48) break;
        }
      } catch {
        // Skip unreadable folders.
      }
    }
    return files.slice(0, 48);
  } catch {
    return [];
  }
}

export function useMentionOptions(sessionId: string, open: boolean, nodes: Card[], selection: string[], query: string) {
  const [projectFiles, setProjectFiles] = useState<string[]>([]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void listProjectCandidates(sessionId).then(files => {
      if (alive) setProjectFiles(files);
    });
    return () => { alive = false; };
  }, [open, sessionId]);

  return useMemo<MentionOption[]>(() => {
    if (!open) return [];
    const q = query.trim().toLowerCase();
    const cardItems: MentionOption[] = nodes
      .filter(n => !q || n.title.toLowerCase().includes(q) || n.kind.toLowerCase().includes(q))
      .slice(0, 24)
      .map(n => ({
        key: `card:${n.id}`,
        kind: "card",
        id: n.id,
        cardKind: n.kind,
        title: n.title,
        selected: selection.includes(n.id),
      }));
    const fileItems: MentionOption[] = projectFiles
      .filter(path => !q || path.toLowerCase().includes(q))
      .slice(0, 20)
      .map(path => ({
        key: `file:${path}`,
        kind: "file",
        path,
        title: path,
      }));
    return [...cardItems, ...fileItems];
  }, [nodes, open, projectFiles, query, selection]);
}

export function CanvasMentionMenu({
  options,
  activeIndex,
  onSelect,
}: {
  options: MentionOption[];
  activeIndex: number;
  onSelect: (option: MentionOption) => void;
}) {
  const { t } = useTranslation();
  if (!options.length) {
    return (
      <div className="canvas-mention-menu" role="listbox" aria-label={t("drama.mentionLabel")}>
        <p className="canvas-mention-empty">{t("drama.mentionEmpty")}</p>
      </div>
    );
  }
  const firstFileIndex = options.findIndex(item => item.kind === "file");
  const hasCards = options.some(item => item.kind === "card");

  return (
    <div className="canvas-mention-menu" role="listbox" aria-label={t("drama.mentionLabel")}>
      {hasCards && <div className="canvas-mention-group">{t("drama.mentionCards")}</div>}
      {options.map((item, index) => (
        <div key={item.key} role="presentation">
          {index === firstFileIndex && (
            <div className="canvas-mention-group">
              <FolderOpen size={12} aria-hidden />
              {t("drama.mentionFiles")}
            </div>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            role="option"
            aria-selected={index === activeIndex}
            data-active={index === activeIndex || undefined}
            onMouseDown={event => event.preventDefault()}
            onClick={() => onSelect(item)}
          >
            <span className="canvas-mention-item-label">
              {item.kind === "card" ? <CardKindIcon kind={item.cardKind} size={13} /> : <FileCode2 size={13} aria-hidden />}
              <span>{item.title}</span>
            </span>
            {item.kind === "card" && item.selected && <Check size={13} aria-hidden />}
          </Button>
        </div>
      ))}
    </div>
  );
}
