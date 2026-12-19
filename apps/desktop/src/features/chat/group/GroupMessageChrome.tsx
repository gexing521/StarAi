import type { GroupKnowledgeCitation, UiMessage } from "@pi-desktop/shared";
import { BookOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmployeeAvatar } from "../../../components/employees/EmployeeAvatar";
import { cx } from "../../../components/ui";
import { useOpenChatFileRef } from "../../../hooks/use-preview-target";
import { useAppStore } from "../../../stores/app-store";
import { insertGroupMention } from "./GroupChatHeader";

export function GroupMessageIdentityHeader({ message }: { message: UiMessage }) {
  const { t } = useTranslation();
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const snap = message.senderSnapshot;
  if (!snap) return null;

  const routeMeta = message.routeMeta;
  const shortModel = snap.modelId?.includes("/")
    ? snap.modelId.split("/").slice(1).join("/")
    : snap.modelId;

  return (
    <div
      className={cx("group-msg-header", `emp-tone-${snap.avatarTone}`)}
      data-testid="group-message-identity"
      data-employee-id={snap.employeeId}
    >
      <div className="group-msg-ident">
        <EmployeeAvatar employeeId={snap.employeeId} tone={snap.avatarTone} glyph={snap.avatarGlyph} image={snap.avatarImage} size="sm" />
        <span className="group-msg-name">{snap.displayName}</span>
        {snap.role ? (
          <span className={cx("emp-role-pill", `emp-tone-${snap.avatarTone}`)}>
            {snap.role}
          </span>
        ) : null}
        {shortModel ? <span className="group-msg-meta-pill">{shortModel}</span> : null}
        {/* The moderator's short explanation is model text: shown as plain data, never as markup. */}
        {routeMeta?.kind ? (
          <span
            className="group-msg-meta-pill"
            data-testid="group-route-pill"
            title={routeMeta.reason ? t("groupChat.message.routeReason", { reason: routeMeta.reason }) : undefined}
          >
            {t(`groupChat.routeKinds.${routeMeta.kind}`, { defaultValue: routeMeta.kind })}
            {routeMeta.round && routeMeta.continuousHandoff
              ? ` · ${t("groupChat.header.continuousRound", { round: routeMeta.round })}`
              : routeMeta.round && routeMeta.maxRounds
                ? ` · ${t("groupChat.header.roundProgress", { round: routeMeta.round, max: routeMeta.maxRounds })}`
                : ""}
          </span>
        ) : null}
        {routeMeta?.warnings?.map((warning) => (
          <span className="group-msg-warning" key={warning}>{t(`groupChat.warnings.${warning}`)}</span>
        ))}
        {routeMeta?.failureDetail ? (
          <span
            className="group-msg-warning"
            data-testid="group-failure-detail"
            title={[
              routeMeta.failureDetail.code,
              routeMeta.failureDetail.providerStatus ? `HTTP ${routeMeta.failureDetail.providerStatus}` : "",
              routeMeta.failureDetail.phase,
              routeMeta.failureDetail.requestId ? `ID ${routeMeta.failureDetail.requestId}` : "",
            ].filter(Boolean).join(" · ")}
          >
            {[
              routeMeta.failureDetail.providerStatus ? `HTTP ${routeMeta.failureDetail.providerStatus}` : "",
              routeMeta.failureDetail.code ?? routeMeta.failure,
            ].filter(Boolean).join(" · ")}
          </span>
        ) : null}
      </div>

      {activeSessionId ? (
        <button
          type="button"
          className="group-msg-followup"
          onClick={() => insertGroupMention(activeSessionId, snap.displayName, snap.employeeId)}
        >
          {t("groupChat.message.mentionFollowUp")}
        </button>
      ) : null}
    </div>
  );
}

export function GroupMessageCitations({
  citations,
}: {
  citations?: readonly GroupKnowledgeCitation[];
}) {
  const { t } = useTranslation();
  const openFile = useOpenChatFileRef();
  if (!citations?.length) return null;

  return (
    <div
      className="group-msg-citations"
      aria-label={t("groupChat.message.citationsLabel")}
      data-testid="group-message-citations"
    >
      {citations.map((c) => (
        <button
          key={`${c.path}:${c.locator ?? ""}`}
          type="button"
          className="group-citation-chip"
          title={c.path}
          onClick={() => openFile(c.path)}
        >
          <BookOpen size={11} />
          <span>
            {c.label}
            {c.locator ? ` (${c.locator})` : ""}
          </span>
        </button>
      ))}
    </div>
  );
}
