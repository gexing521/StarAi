import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImagePlus } from "lucide-react";
import { GroupAvatar } from "../../../components/employees/EmployeeAvatar";
import { Button } from "../../../components/ui";
import { employeesApi } from "../../../lib/employees-api";

export function GroupAvatarPicker({ title, image, onChange, disabled }: {
  title: string;
  image?: string;
  disabled?: boolean;
  onChange: (image?: string) => void | Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function change(reset: boolean) {
    if (busy || disabled) return;
    setBusy(true);
    setFailed(false);
    try {
      const picked = reset ? undefined : await employeesApi.pickEmployeeAvatarFile("group");
      if (!mounted.current || picked?.canceled) return;
      if (await onChange(picked?.avatarImage) === false) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <div className="group-avatar-picker" aria-busy={busy}>
      <GroupAvatar title={title} image={image} size="lg" />
      <Button type="button" size="sm" disabled={busy || disabled} onClick={() => void change(false)}>
        <ImagePlus size={14} />{t(image ? "groupChat.create.replace" : "groupChat.create.upload")}
      </Button>
      {image && <Button type="button" size="sm" variant="ghost" disabled={busy || disabled}
        onClick={() => void change(true)}>{t("groupChat.create.reset")}</Button>}
      {failed && <span role="alert">{t("groupChat.create.avatarError")}</span>}
    </div>
  );
}
