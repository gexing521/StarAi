import { ArrowLeft, Brain, Check, ChevronRight, Film, FolderOpen, Image, MessageSquare, Mic, Search, SlidersHorizontal } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CANVAS_DEFAULT_MODELS, MAX_IMAGE_REFERENCES, STARAI_STUDIO_IMAGE_MODELS, STUDIO_VOICE_MODELS } from "@pi-desktop/shared";
import { Button, Input, SegmentedControl, TooltipButton } from "../../components/ui";
import { useCanvasPicker } from "./CanvasPicker";
import { videoSummary } from "./canvas-feedback";
import { useStudio } from "./studio-layout";
import { resolveChat, routeEffort, type Choices } from "./studio-models";
import type { useStudioModels } from "./useStudioModels";
import "./studio-models.css";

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

const icons = { modelId: MessageSquare, image: Image, video: Film, voice: Mic };
type Field = keyof typeof icons;
type Option = { id: string; name: string; info?: string; group?: string; disabled?: boolean; selected: boolean; change: Partial<Choices> };

function ModelList({ title, rows, back, select, loading }: {
  title: string; rows: Option[]; back: () => void; select: (row: Option) => void; loading: boolean;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState<string>();
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const terms = query.toLowerCase().trim().split(/\s+/);
  const results = rows.filter(row => terms.every(term => `${row.name} ${row.group ?? ""}`.toLowerCase().includes(term)));
  const enabled = results.filter(row => !row.disabled);
  const active = enabled.find(row => row.id === cursor) ?? (!query && enabled.find(row => row.selected) || enabled[0]);
  const index = active ? results.indexOf(active) : -1;
  useEffect(() => { search.current?.focus(); }, []);
  useEffect(() => {
    list.current?.querySelector('[data-cursor]')?.scrollIntoView({ block: "nearest" });
  }, [index, query]);
  return <section className="studio-browser">
    <div className="studio-heading">
      <Button type="button" variant="ghost" aria-label={t("drama.picker.back")} onClick={back}><ArrowLeft size={17} /></Button>
      <h3 id="studio-model-title">{title}</h3>
    </div>
    <div className="studio-search"><Search size={15} aria-hidden />
      <Input ref={search} role="combobox" autoComplete="off" aria-expanded="true" aria-controls={id}
        aria-activedescendant={index < 0 ? undefined : `${id}-${index}`} aria-label={t("drama.picker.search")}
        placeholder={t("drama.picker.search")} value={query} onChange={e => { setQuery(e.target.value); setCursor(undefined); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") { e.preventDefault(); if (active) select(active); return; }
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          if (!active) return;
          const next = (enabled.indexOf(active) + (e.key === "ArrowDown" ? 1 : -1) + enabled.length) % enabled.length;
          setCursor(enabled[next]?.id);
        }} />
    </div>
    <div className="studio-results" role="listbox" aria-label={title} ref={list} id={id}>
      {results.map((row, i) => <div key={row.id} role="presentation">
        {row.group && results[i - 1]?.group !== row.group && <div className="studio-channel" aria-hidden>{row.group}</div>}
        <Button type="button" variant="ghost" role="option" id={`${id}-${i}`} tabIndex={-1} data-model={row.name}
          data-cursor={row === active || undefined} aria-label={[row.name, row.group, row.info].filter(Boolean).join(" · ")}
          aria-selected={row.selected} disabled={row.disabled} onClick={() => select(row)}>
          <span>{row.name}{row.info && <small>{row.info}</small>}</span>
          {row.selected && <Check size={16} aria-hidden />}
        </Button>
      </div>)}
    </div>
    {!results.length && <p role="status">{loading ? t("common.loading") : t("drama.picker.empty")}</p>}
  </section>;
}

function ModelDialog({ choices }: { choices: ReturnType<typeof useStudioModels> }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<Choices>(choices.models);
  const [field, setField] = useState<Field>();
  const previous = useRef<Field | undefined>(undefined);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (!field && previous.current) dialog.current?.querySelector<HTMLElement>(`[name="${previous.current}"]`)?.focus();
    previous.current = field;
  }, [field]);
  const { routes, profiles } = choices;
  const selected = resolveChat(draft, routes, choices.preferred);
  const effort = selected && routeEffort(selected, draft.thinkingLevel);
  const labels = { modelId: t("drama.model.text"), image: t("drama.model.image"), video: t("drama.model.video"), voice: t("drama.model.voice") };
  const video = profiles?.find(row => row.model === draft.video);
  const voiceInfo = (model: string) => t(model === STUDIO_VOICE_MODELS[0] ? "drama.picker.reference" : "drama.picker.textOnly");
  const detail = {
    modelId: selected?.tools === false ? t("drama.picker.noTools") : selected?.channel ?? t("drama.missingModel", { id: draft.modelId }),
    image: t("drama.picker.images", { n: `0–${MAX_IMAGE_REFERENCES}` }),
    video: video ? videoSummary(video) : !profiles ? t("common.loading") : t("drama.missingModel", { id: draft.video }),
    voice: voiceInfo(draft.voice),
  };
  function options(key: Field): Option[] {
    if (key === "modelId") return routes.map(route => ({ id: JSON.stringify([route.providerId, route.modelId]), name: route.modelId,
      group: route.channel, selected: selected === route, disabled: route.tools === false,
      info: route.tools === false ? t("drama.picker.noTools") : route.tools ? t("drama.picker.tool") : t("drama.picker.unknown"),
      change: { modelId: route.modelId, providerId: route.providerId, thinkingLevel: routeEffort(route, draft.thinkingLevel) },
    }));
    if (key === "video") return (profiles ?? []).map(row => ({ id: row.model, name: row.model, selected: draft.video === row.model,
      info: `${videoSummary(row)} · ${row.ratios.join(" / ")} · ${row.resolutions[0]}`, change: { video: row.model } }));
    return (key === "image" ? STARAI_STUDIO_IMAGE_MODELS : STUDIO_VOICE_MODELS).map(name => ({ id: name, name,
      selected: draft[key] === name, info: key === "voice" ? voiceInfo(name) : undefined, change: { [key]: name } }));
  }
  function row(key: Field) {
    const Icon = icons[key];
    return <Button key={key} type="button" name={key} className="studio-model-row" variant="ghost" onClick={() => setField(key)}>
      <Icon size={16} aria-hidden /><span>{labels[key]}</span>
      <span className="studio-choice"><strong title={draft[key]}>{draft[key]}</strong><small title={detail[key]}>{detail[key]}</small></span>
      <ChevronRight size={15} aria-hidden />
    </Button>;
  }
  return <dialog ref={dialog} className="drama-review studio-models" aria-labelledby="studio-model-title"
    onCancel={e => { e.preventDefault(); if (field) setField(undefined); else choices.close(); }}>
    {field ? <ModelList title={labels[field]} rows={options(field)} back={() => setField(undefined)} loading={field === "video" && !profiles}
      select={option => { setDraft({ ...draft, ...option.change }); setField(undefined); }} />
      : <form onSubmit={event => {
        event.preventDefault();
        if (selected && selected.tools !== false) choices.save({ ...draft, providerId: selected.providerId, thinkingLevel: effort });
      }}>
        <header><h3 id="studio-model-title">{t("drama.models")}</h3><p>{t("drama.modelScope")}</p></header>
        <div className="studio-fields">
          {row("modelId")}
          <div className="studio-effort"><Brain size={16} aria-hidden /><span>{t("drama.picker.effort")}</span>
            {selected?.levels.length && effort ? <SegmentedControl label={t("drama.picker.effort")} value={effort}
              options={selected.levels.map(value => ({ value, label: value }))}
              onChange={thinkingLevel => setDraft({ ...draft, thinkingLevel })} /> : <small>{t("drama.picker.noEffort")}</small>}
          </div>
          {row("image")}{row("video")}{row("voice")}
        </div>
        <footer>
          <Button type="button" className="studio-reset" variant="ghost" onClick={() => setDraft(CANVAS_DEFAULT_MODELS)}>{t("drama.resetModels")}</Button>
          <Button type="button" className="studio-cancel" onClick={choices.close}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!choices.allowed || !selected || selected.tools === false}>{t("common.save")}</Button>
        </footer>
      </form>}
  </dialog>;
}
