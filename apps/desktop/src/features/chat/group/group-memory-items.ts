import type { TFunction } from "i18next";
import { GROUP_MEMORY_LIMIT, groupTextCost } from "@pi-desktop/shared";
import type { ContextMenuItem } from "../../../components/ContextMenu";
import { useAppStore } from "../../../stores/app-store";
import { useEmployeesStore } from "../../../stores/employees-store";

// A pin may itself span several paragraphs. Match both boundaries, not a
// substring of another note, and leave unrelated whitespace intact.
const separator = "\n\n";
function findPin(notes: string, text: string) {
  return `${separator}${notes}${separator}`.indexOf(`${separator}${text}${separator}`);
}

export function groupMemoryItems(t: TFunction, sessionId: string | undefined, content: string | undefined, selection: string): ContextMenuItem[] {
  if (!sessionId || !content) return [];
  const current = () => useAppStore.getState().sessions.find((s) => s.id === sessionId && s.sessionKind === "group")?.groupConfig;
  const config = current();
  if (!config) return [];
  const text = selection.trim() || content.trim();
  if (!text) return [];
  const pinned = findPin(config.groupMemory ?? "", text) >= 0;
  return [{
    id: "group-memory", separatorBefore: true,
    label: t(pinned ? "groupChat.memory.remove" : "groupChat.memory.pin"),
    onSelect: async () => {
      const latest = current();
      if (!latest) return;
      const { showToast } = useAppStore.getState();
      const notes = latest.groupMemory ?? "";
      const start = findPin(notes, text);
      if (pinned !== (start >= 0)) return;
      const groupMemory = pinned
        ? (notes.slice(0, start) + notes.slice(start + text.length + separator.length)).trim()
        : [notes, text].filter(Boolean).join(separator);
      if (groupTextCost(groupMemory) > GROUP_MEMORY_LIMIT) {
        showToast(t("groupChat.memory.full"), { variant: "error" });
        return;
      }
      try {
        await useEmployeesStore.getState().updateGroupConfig(sessionId, { ...latest, groupMemory });
        showToast(t("groupChat.memory.saved"), { variant: "info" });
      } catch {
        showToast(t("groupChat.memory.failed"), { variant: "error" });
      }
    },
  }];
}
