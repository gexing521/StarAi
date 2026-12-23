import { useState } from "react";
import {
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  type EmployeeProfile,
  type GroupPendingAsk,
} from "@pi-desktop/shared";
import { Check, Hand, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmployeeAvatar } from "../../../components/employees/EmployeeAvatar";
import { Button, Input } from "../../../components/ui";
import { employeesApi } from "../../../lib/employees-api";
import { useAppStore } from "../../../stores/app-store";

export function GroupAskCard({
  sessionId,
  ask,
  employee,
  disabled,
  onDismiss,
}: {
  sessionId: string;
  ask: GroupPendingAsk;
  employee?: EmployeeProfile;
  disabled?: boolean;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const showToast = useAppStore((s) => s.showToast);
  const [submitting, setSubmitting] = useState(false);
  const [customReply, setCustomReply] = useState("");

  const sendAnswer = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || submitting || disabled) return;
    setSubmitting(true);
    try {
      await employeesApi.sendGroupMessage({ sessionId, text: trimmed });
      setCustomReply("");
      onDismiss();
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), { variant: "error" });
      setSubmitting(false);
    }
  };

  const tone = employee?.avatarTone ?? defaultEmployeeAvatarTone(ask.employeeId);
  const glyph = employee?.avatarGlyph ?? defaultEmployeeAvatarGlyph(ask.employeeName, ask.employeeId);

  return (
    <section
      className="group-ask-card"
      role="region"
      data-testid="group-ask-card"
      aria-label={t("groupChat.askCard.title", { name: ask.employeeName })}
    >
      <div className="group-ask-card-head">
        <div className="group-ask-card-who">
          <EmployeeAvatar tone={tone} glyph={glyph} image={employee?.avatarImage} size="xs" />
          <span className="group-ask-card-title">
            {t("groupChat.askCard.title", { name: ask.employeeName })}
          </span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("groupChat.askCard.dismiss")}
          onClick={onDismiss}
        >
          <X size={13} />
        </Button>
      </div>

      <p className="group-ask-card-question">{ask.question}</p>

      {ask.options && ask.options.length > 0 ? (
        <div className="group-ask-card-options" role="group" aria-label={t("groupChat.askCard.optionsLabel")}>
          {ask.options.map((option, index) => (
            <Button
              key={`${index}:${option}`}
              type="button"
              size="sm"
              variant="ghost"
              disabled={submitting || disabled}
              onClick={() => void sendAnswer(option)}
            >
              <span className="group-ask-index" aria-hidden="true">{index + 1}</span>
              <span>{option}</span>
            </Button>
          ))}
        </div>
      ) : null}

      {ask.proposedTargetName ? (
        <div className="group-ask-card-handoff">
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={submitting || disabled}
            data-testid="group-ask-approve-handoff"
            onClick={() =>
              void sendAnswer(t("groupChat.askCard.approveHandoffMessage", { name: ask.proposedTargetName }))
            }
          >
            <Check size={12} />
            <span>{t("groupChat.askCard.approveHandoff", { name: ask.proposedTargetName })}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={submitting || disabled}
            onClick={() => void sendAnswer(t("groupChat.askCard.holdHandoffMessage"))}
          >
            <Hand size={12} />
            <span>{t("groupChat.askCard.holdHandoff")}</span>
          </Button>
        </div>
      ) : null}

      <form
        className="group-ask-card-custom"
        onSubmit={(e) => {
          e.preventDefault();
          void sendAnswer(customReply);
        }}
      >
        <Input
          value={customReply}
          onChange={(e) => setCustomReply(e.target.value)}
          placeholder={t("groupChat.askCard.customPlaceholder")}
          disabled={submitting || disabled}
          aria-label={t("groupChat.askCard.customPlaceholder")}
        />
        <Button type="submit" size="sm" variant="primary" disabled={submitting || disabled || !customReply.trim()}>
          {t("groupChat.askCard.send")}
        </Button>
      </form>
    </section>
  );
}
