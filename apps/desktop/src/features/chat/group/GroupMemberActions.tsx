import { useState } from "react";
import { groupMentionHandle, type GroupRunState } from "@pi-desktop/shared";
import { AtSign, ListChecks, MessageCirclePlus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmployeeAvatar, type AvatarMemberLike } from "../../../components/employees/EmployeeAvatar";
import { AnchoredMenu } from "../../../components/settings/AnchoredMenu";
import { Button, TooltipButton } from "../../../components/ui";
import { useAppStore } from "../../../stores/app-store";
import { useEmployeesStore } from "../../../stores/employees-store";

export function groupMemberStatus(id: string, muted: boolean, state?: GroupRunState) {
  if (muted) return "muted";
  if (!state) return null;
  if (state.activeSpeakerIds.includes(id)) return "replying";
  if (state.queuedSpeakerIds.includes(id)) return "queued";
  if (state.failedSpeakerIds?.includes(id)) return "failed";
  if (state.completedSpeakerIds?.includes(id)) return "replied";
  return state.running ? null : "idle";
}

export function GroupMemberActions({ member, sessionId, busy, onMention }: {
  member: AvatarMemberLike & { muted: boolean; role?: string };
  sessionId: string;
  busy: boolean;
  onMention: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const running = useAppStore((s) => s.runningSessions[sessionId]);
  const unavailable = busy || running || member.muted || sending;
  const label = t("groupChat.participation.actions", { name: member.displayName });

  async function requestReply(kind: "invite" | "summary") {
    const app = useAppStore.getState();
    const config = app.sessions.find((session) => session.id === sessionId)?.groupConfig;
    if (unavailable || app.activeSessionId !== sessionId || app.runningSessions[sessionId] ||
        !config?.memberIds.includes(member.id) || config.mutedIds?.includes(member.id)) return;
    const roster = useEmployeesStore.getState().employees.filter((e) => config.memberIds.includes(e.id));
    const employee = roster.find((e) => e.id === member.id);
    if (!employee) return;
    const target = groupMentionHandle(employee, roster);
    const text = `@${target} ${t(`groupChat.participation.${kind}Prompt`)}`;
    setOpen(false);
    setSending(true);
    try {
      await app.sendPrompt(text, undefined, sessionId);
    } catch (error) {
      app.showToast(error instanceof Error ? error.message : String(error), { variant: "error" });
    } finally {
      setSending(false);
    }
  }

  return (
    <AnchoredMenu
      open={open}
      onClose={() => setOpen(false)}
      menuClassName="group-member-popover group-member-actions"
      label={label}
      role="dialog"
      side="bottom"
      trigger={(ref) => (
        <TooltipButton
          ref={ref} className="group-member-avatar-action" tooltip={label}
          aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((current) => !current)}
          data-testid={`group-actions-${member.id}`}
        >
          <EmployeeAvatar tone={member.avatarTone!} glyph={member.avatarGlyph!} image={member.avatarImage} size="xs" />
        </TooltipButton>
      )}
    >
      <div className="group-member-action-label">{member.displayName}{member.role ? ` · ${member.role}` : ""}</div>
      <Button type="button" variant="ghost" size="sm" onClick={() => { setOpen(false); onMention(); }}>
        <AtSign size={14} />{t("groupChat.participation.mention")}
      </Button>
      <Button type="button" variant="ghost" size="sm" disabled={unavailable} onClick={() => void requestReply("invite")}>
        <MessageCirclePlus size={14} />{t("groupChat.participation.invite")}
      </Button>
      <Button type="button" variant="ghost" size="sm" disabled={unavailable} onClick={() => void requestReply("summary")}>
        <ListChecks size={14} />{t("groupChat.participation.summary")}
      </Button>
    </AnchoredMenu>
  );
}
