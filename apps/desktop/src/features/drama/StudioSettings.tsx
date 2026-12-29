import { FolderOpen, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CANVAS_DEFAULT_MODELS, STARAI_STUDIO_IMAGE_MODELS, STUDIO_VOICE_MODELS } from "@pi-desktop/shared";
import { Button, Field, Select, TooltipButton } from "../../components/ui";
import { useCanvasPicker } from "./CanvasPicker";
import { useStudio } from "./studio-layout";
import { resolveChat, type Choices } from "./studio-models";
import type { useStudioModels } from "./useStudioModels";

export function StudioSettings() {
  const { t } = useTranslation();
  const choices = useStudio()?.choices;
  const picker = useCanvasPicker();
  if (!choices) return null;
  const folder = choices.path?.split(/[\\/]/).filter(Boolean).at(-1) ?? choices.path;
  return <>
    {picker.dialog}
    <TooltipButton className="studio-folder-button" ariaLabel={t("drama.folder")} tooltip={`${t("drama.folder")} · ${choices.path}`}
      onClick={picker.show}><FolderOpen size={14} aria-hidden /><span>{folder}</span></TooltipButton>
    <Button className="studio-model-button" size="sm" variant="ghost" onClick={choices.show} disabled={!choices.allowed}>
      <SlidersHorizontal size={14} aria-hidden />{t("drama.models")}
    </Button>
    {choices.open && <ModelDialog choices={choices} />}
  </>;
}

function ModelDialog({ choices }: { choices: ReturnType<typeof useStudioModels> }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<Choices>(choices.models);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const { routes, videos } = choices;
  const selected = resolveChat(draft, routes, choices.preferred);
  const unavailable = (id: string) => t("drama.missingModel", { id });
  const options = { image: STARAI_STUDIO_IMAGE_MODELS, video: videos ?? [], voice: STUDIO_VOICE_MODELS };
  return <dialog ref={dialog} className="drama-review studio-models" aria-labelledby="studio-model-title"
    onCancel={e => { e.preventDefault(); choices.close(); }}>
    <form onSubmit={event => {
      event.preventDefault();
      choices.save({ ...draft, providerId: selected?.providerId ?? draft.providerId });
    }}>
      <h3 id="studio-model-title">{t("drama.models")}</h3>
      <p>{t("drama.modelScope")}</p>
      {(["image", "video", "voice"] as const).map(key => <Field key={key} label={t(`drama.model.${key}`)}>
        <Select name={key} value={draft[key]} onChange={e => setDraft({ ...draft, [key]: e.target.value })}>
          {!options[key].some(id => id === draft[key]) && <option value={draft[key]} disabled>
            {key === "video" && !videos ? t("common.loading") : unavailable(draft[key])}
          </option>}
          {options[key].map(id => <option key={id} value={id}>{id}</option>)}
        </Select>
      </Field>)}
      <Field label={t("drama.model.text")}>
        <Select name="modelId" value={selected ? routes.indexOf(selected) : -1} onChange={e => {
          const route = routes[Number(e.target.value)];
          if (route) setDraft({ ...draft, modelId: route.modelId, providerId: route.providerId });
        }}>
          {!selected && <option value={-1} disabled>{unavailable(draft.modelId)}</option>}
          {routes.map((route, index) => <option key={index} value={index}>{route.label}</option>)}
        </Select>
      </Field>
      <footer>
        <Button type="button" className="studio-reset" variant="ghost" onClick={() => setDraft(CANVAS_DEFAULT_MODELS)}>{t("drama.resetModels")}</Button>
        <Button type="button" className="studio-cancel" onClick={choices.close}>{t("common.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={!choices.allowed}>{t("common.save")}</Button>
      </footer>
    </form>
  </dialog>;
}
