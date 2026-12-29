import { CANVAS_DEFAULT_MODELS } from "@pi-desktop/shared";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Field, Select, Textarea } from "../../components/ui";
import type { ProductionMediaVersion } from "./oh-story/production-runtime";

export function VoiceDialog({ target, versions, model, prepare, close }: {
  target: string;
  versions: ProductionMediaVersion[];
  model: string;
  prepare: (text: string, path?: string) => void;
  close: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [path, setPath] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const reference = model === CANVAS_DEFAULT_MODELS.voice;
  const files = versions.filter(item => item.path && /\.(?:png|jpe?g|webp|mp3|wav|m4a|aac|ogg|flac)$/iu.test(item.path));
  const ready = text.trim() && (!reference || files.some(item => item.path === path));
  return <dialog ref={dialog} aria-labelledby="voice-title" className="drama-review studio-voice"
    onCancel={event => { event.preventDefault(); close(); }}>
    <form onSubmit={event => { event.preventDefault(); if (ready) prepare(text.trim(), reference ? path : undefined); }}>
      <h3 id="voice-title">{t("drama.voice")} · {target}</h3>
      <strong className="studio-reviewed-model">{model}</strong>
      <Field label={t("drama.lines")}>
        <Textarea autoFocus rows={4} value={text} maxLength={20000} onChange={event => setText(event.target.value)} />
      </Field>
      {reference && <>
        <Field label={t("drama.voiceReference")}>
          <Select value={path} onChange={event => setPath(event.target.value)}>
            <option value="" disabled>{t("drama.voiceReference")}</option>
            {files.map(item => <option key={item.id} value={item.path}>{item.path}</option>)}
          </Select>
        </Field>
        <p>{t("drama.voiceHint")}</p>
      </>}
      <footer><Button type="button" onClick={close}>{t("common.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={!ready}>{t("drama.next")}</Button></footer>
    </form>
  </dialog>;
}
