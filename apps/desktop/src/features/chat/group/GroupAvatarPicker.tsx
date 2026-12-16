import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImagePlus, Sparkles } from "lucide-react";
import { isSafeEmployeeAvatarFilename } from "@pi-desktop/shared";
import { GroupAvatar } from "../../../components/employees/EmployeeAvatar";
import { Button } from "../../../components/ui";
import { employeesApi } from "../../../lib/employees-api";

type AvatarAction = "upload" | "generate" | "reset";

export function GroupAvatarPicker({ title, generationTitle, image, onChange, disabled, onBusyChange }: {
  title: string;
  generationTitle: string;
  image?: string;
  disabled?: boolean;
  onChange: (image?: string) => void | Promise<boolean>;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const hintId = useId();
  const [pending, setPending] = useState<AvatarAction | null>(null);
  const [error, setError] = useState<"avatarError" | "generateError" | "saveError" | null>(null);
  const inFlight = useRef(false);
  useLayoutEffect(() => () => { inFlight.current = false; }, []);

  async function change(action: AvatarAction) {
    if (inFlight.current || disabled) return;
    inFlight.current = true;
    setPending(action);
    onBusyChange?.(true);
    setError(null);
    let failure: "avatarError" | "generateError" | "saveError" = action === "generate" ? "generateError" : "avatarError";
    try {
      let nextImage: string | undefined;
      if (action === "upload") {
        const picked = await employeesApi.pickEmployeeAvatarFile("group");
        if (picked.canceled) return;
        nextImage = picked.avatarImage;
      } else if (action === "generate") {
        const generated = await employeesApi.generateEmployeeAvatar({ groupTitle: generationTitle.trim() });
        nextImage = generated.avatarImage;
      }
      if (!inFlight.current) return;
      if (action !== "reset" && !isSafeEmployeeAvatarFilename(nextImage)) {
        setError(failure);
        return;
      }
      failure = "saveError";
      if (await onChange(nextImage) === false && inFlight.current) setError("saveError");
    } catch {
      if (inFlight.current) setError(failure);
    } finally {
      if (inFlight.current) {
        inFlight.current = false;
        setPending(null);
        onBusyChange?.(false);
      }
    }
  }

  const busy = pending !== null;
  return (
    <div className="group-avatar-picker" aria-busy={busy}>
      <GroupAvatar title={title} image={image} size="lg" />
      <div className="group-avatar-actions">
        <Button type="button" size="sm" disabled={busy || disabled} onClick={() => void change("upload")}>
          <ImagePlus size={14} />{t(image ? "groupChat.create.replace" : "groupChat.create.upload")}
        </Button>
        <Button type="button" size="sm" className="group-avatar-generate" aria-describedby={hintId}
          disabled={busy || disabled} onClick={() => void change("generate")}>
          <Sparkles size={14} />{t(pending === "generate" ? "groupChat.create.generating" : "groupChat.create.generate")}
        </Button>
        {image && <Button type="button" size="sm" variant="ghost" disabled={busy || disabled}
          onClick={() => void change("reset")}>{t("groupChat.create.reset")}</Button>}
      </div>
      <span className="emp-hint" id={hintId}>{t("groupChat.create.generateHint")}</span>
      {error && <span role="alert">{t(`groupChat.create.${error}`)}</span>}
    </div>
  );
}
