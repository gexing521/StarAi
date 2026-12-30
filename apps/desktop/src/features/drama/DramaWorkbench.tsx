import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Clapperboard, RefreshCw } from "lucide-react";
import { Button, Select, Textarea, TooltipButton } from "../../components/ui";
import { useAppStore } from "../../stores/app-store";
import { MediaSession } from "./Media";
import { ImageCanvas } from "./ImageCanvas";
import { disposeImageBoard } from "./image-board";
import { StudioSettings } from "./StudioSettings";
import { VoiceDialog } from "./VoiceDialog";
import { useStudio } from "./studio-layout";
import { OverviewBoard } from "./oh-story/OverviewBoard";
import { AssetBoard, ShotBoard } from "./oh-story/ShotBoards";
import { SequenceBoard } from "./oh-story/SequenceBoard";
import { ProductionCanvas } from "./oh-story/production-canvas";
import { targetDisplayName } from "./oh-story/drama-production";
import { outputsForJob } from "./oh-story/production-runtime";
import { handleTabKey } from "./oh-story/tab-key";
import type { Props as BoardProps } from "./oh-story/board-props";
import { useDramaActions, type Proposal } from "./useDramaActions";
import { memoryForTab, projectOwner, useDramaProject, type TabMemory } from "./useDramaProject";
import type { EpisodeSnapshot } from "./workspace";
import "./oh-story/production.css";
import "./studio.css";

const sections = ["overview", "shots", "assets", "canvas", "sequence", "tasks"] as const;
type Actions = ReturnType<typeof useDramaActions>;

export default function DramaWorkbench({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const studio = useStudio();
  const owner = useAppStore(state => projectOwner(state, sessionId));
  const tab = useAppStore(state => state.workPanelTabs.find(item => item.kind === "drama"));
  useEffect(() => () => {
    const state = useAppStore.getState();
    const tabs = state.activeSessionId === sessionId ? state.workPanelTabs : state.workPanelContexts[sessionId]?.tabs ?? [];
    if (!tabs.some(item => item.kind === "drama")) disposeImageBoard(sessionId);
  }, [sessionId]);
  if (!owner || !tab) return <p className="drama-feedback" role="status">{t("drama.unavailable")}</p>;
  if (studio?.board && !studio.episodes) return <ImageCanvas key={owner} board={studio.board} />;
  return <Project key={owner} sessionId={sessionId} memory={memoryForTab(tab, owner)} />;
}

function Project({ sessionId, memory }: { sessionId: string; memory: TabMemory }) {
  const { t } = useTranslation();
  const studio = useStudio();
  const choices = studio?.choices;
  const { snapshot, directory, directories, busy, running, error, truncated, choose, refresh } = useDramaProject(sessionId, memory);
  return <MediaSession.Provider value={sessionId}>
    <section className="drama-studio" aria-label={t("panel.drama")}>
      <header className="drama-toolbar">
        <Clapperboard size={16} aria-hidden />
        {directories.length ? <Select value={directory} aria-label={t("drama.episode")} onChange={event => choose(event.target.value)}>
          {directories.map(dir => <option key={dir} value={dir}>{dir}</option>)}
        </Select> : <strong>{t("panel.drama")}</strong>}
        <span role="status">{running ? t("drama.live") : busy ? t("common.loading") : null}</span>
        <TooltipButton tooltip={t("drama.refresh")} ariaLabel={t("drama.refresh")} onClick={refresh} disabled={busy}>
          <RefreshCw size={14} aria-hidden />
        </TooltipButton>
        <StudioSettings />
        {studio?.board && <Button size="sm" variant="ghost" disabled={running} onClick={() => studio.board?.update({ episodes: false })}>{t("drama.imageBoard")}</Button>}
      </header>
      {choices?.failed && <p role="status" className="drama-feedback">{t("drama.localOnly")}</p>}
      {choices?.allowed && !choices.binding && <p role="alert" className="drama-feedback">{t("drama.chooseModel", { id: choices.models.modelId })}</p>}
      {(truncated || snapshot?.truncated) && <p role="alert" className="drama-feedback">{t("drama.truncated")}</p>}
      {error ? <p role="alert" className="drama-feedback">{t(`drama.${error}`)}</p>
        : (snapshot || (!directory && !busy)) && <Episode key={snapshot?.directory ?? ""} {...{ sessionId, memory, snapshot, refresh }} />}
    </section>
  </MediaSession.Provider>;
}

function Episode({ sessionId, memory, snapshot, refresh }: {
  sessionId: string; memory: TabMemory; snapshot?: EpisodeSnapshot; refresh: () => void;
}) {
  const { t } = useTranslation();
  const actions = useDramaActions(sessionId, memory, snapshot, refresh);
  const { view, proposal, notice, canPrompt } = actions;
  const feedback = !canPrompt ? t("drama.readOnly") : notice ?? (view.saveFailed ? t("drama.localOnly") : undefined);
  return <>
    {feedback && <div role="status" className="drama-feedback">{feedback}</div>}
    {snapshot ? <Boards {...{ sessionId, snapshot, actions, refresh }} />
      : <StartEpisode actions={actions} />}
    {proposal && <Review proposal={proposal} actions={actions} />}
    {actions.voiceTarget && actions.voiceModel && snapshot && <VoiceDialog target={actions.voiceTarget} model={actions.voiceModel}
      versions={snapshot.versions} prepare={actions.prepareVoice} close={() => actions.setVoiceTarget(undefined)} />}
    {snapshot && !proposal && view.selectedId && actions.selectionName && view.section !== "canvas" && <div className="drama-selection">
      <strong>{actions.selectionName}</strong>
      <Button variant="ghost" size="sm" onClick={() => actions.edit(view.selectedId)} disabled={!canPrompt}>{t("drama.write")}</Button>
      <Button variant="ghost" size="sm" onClick={() => actions.select()}>{t("common.close")}</Button>
    </div>}
  </>;
}

function StartEpisode({ actions }: { actions: Actions }) {
  const { t } = useTranslation();
  const [idea, setIdea] = useState("");
  return <form className="drama-start" onSubmit={event => {
    event.preventDefault();
    if (idea.trim() && !actions.running) void actions.submit({ type: "edit", instruction: idea }, `${t("drama.brief")}\n${idea}`);
  }}>
    <div className="drama-slate"><Clapperboard size={28} aria-hidden /><code>EP01</code></div>
    <h2>{t("drama.empty")}</h2><p>{t("drama.guide")}</p>
    <Textarea rows={5} maxLength={8000} aria-label={t("drama.create")} placeholder={t("drama.idea")} value={idea} onChange={e => setIdea(e.target.value)} />
    <Button type="submit" variant="primary" disabled={!idea.trim() || actions.running || actions.view.submitting || !actions.canPrompt}>{t("drama.create")}</Button>
  </form>;
}

function Boards({ sessionId, snapshot, actions, refresh }: {
  sessionId: string; snapshot: EpisodeSnapshot; actions: Actions; refresh: () => void;
}) {
  const { t } = useTranslation();
  const { view, update, onCreateJob, submittingIds } = actions;
  const { production, documents, versions, directory } = snapshot;
  const props: BoardProps = {
    sessionId, production, documents, versions, libraryVersions: versions, queue: actions.queue,
    section: view.section, selectedId: view.selectedId, jobs: view.jobs, selections: view.selections,
    manualReferences: view.references, sequence: actions.sequence, canvas: view.canvas, viewport: view.viewport,
    onSectionChange: section => update({ section }), onSelect: actions.select,
    onJobsChange: jobs => update({ jobs }), onSelectionsChange: selections => update({ selections }),
    onManualReferencesChange: references => update({ references }), onSequenceChange: sequence => update({ sequence }),
    onCanvasChange: canvas => update({ canvas }), onViewportChange: viewport => update({ viewport }),
    onContinueInChat: actions.edit, onNavigate: actions.navigate, onOpenMedia: actions.openFile, onRefresh: refresh,
  };
  return <div className="oh-story-production">
    <div className="oh-story-production-bar">
      <div className="oh-story-production-tabs" role="tablist" aria-label={t("panel.drama")}>
        {sections.map(section => <Button role="tab" id={`drama-${section}`} key={section} aria-controls="drama-board"
          aria-selected={section === view.section} tabIndex={section === view.section ? 0 : -1}
          onKeyDown={event => handleTabKey(event, sections, section, props.onSectionChange)}
          onClick={() => props.onSectionChange(section)}>{t(`drama.${section}`)}
          {section === "tasks" && actions.activeCount > 0 && <sup aria-live="polite">{actions.activeCount}</sup>}
        </Button>)}
      </div>
    </div>
    <div className="drama-stage">
    {production.diagnostics.length > 0 && <details className="oh-story-production-diagnostics">
      <summary>{t("drama.checks", { total: production.diagnostics.length })}</summary>
      <ul>{production.diagnostics.slice(0, 20).map((item, i) => <li key={i} data-severity={item.severity}>
        <Button onClick={() => actions.openFile(item.path, item.line)}>{item.path.split("/").pop()}:{item.line}</Button>
        <span>{item.targetId} {t(`drama.issues.${item.code}`)} {item.reference}</span>
      </li>)}</ul>
    </details>}
    <div key={view.section} role="tabpanel" id="drama-board" aria-labelledby={`drama-${view.section}`} data-section={view.section}>
      {view.section === "overview" && <OverviewBoard {...props} />}
      {view.section === "shots" && <ShotBoard {...props} {...{ onCreateJob, submittingIds }} onBatch={actions.onBatch} onVoice={actions.setVoiceTarget} />}
      {view.section === "assets" && <AssetBoard {...props} {...{ onCreateJob, submittingIds }} onWriteImagePrompts={actions.onWriteImagePrompts} onPrepareMusic={actions.onPrepareMusic} />}
      {view.section === "canvas" && <ProductionCanvas {...props} onPrepare={onCreateJob} onWriteImagePrompts={actions.onWriteImagePrompts} />}
      {view.section === "sequence" && <SequenceBoard {...props} versions={actions.visual} production={production} episodeDirectory={directory} onCompose={actions.onCompose} />}
      {view.section === "tasks" && <Jobs {...props} showChat={actions.revealChat} />}
    </div>
    </div>
  </div>;
}

function Jobs({ jobs, versions, production, onOpenMedia, showChat, onRefresh }: BoardProps & { showChat?: () => void }) {
  const { t } = useTranslation();
  if (!jobs.length) return <p className="oh-story-production-empty">{t("drama.noJobs")}</p>;
  return <section className="oh-story-task-board">{[...jobs].reverse().map(job => {
    const outputs = outputsForJob(job, versions);
    const targets = job.targetIds ?? [job.targetId];
    const name = (id: string) => {
      const index = production.shots.findIndex(shot => [shot.id, shot.motion?.id, shot.group?.id].includes(id));
      if (index !== -1) return t("drama.shot", { number: String(index + 1).padStart(2, "0"), title: production.shots[index]!.title });
      return job.kind === "composition" ? production.episodeDirectory.split("/").at(-1) : targetDisplayName(production, id);
    };
    return <article key={job.id} data-status={job.status}>
      <header><strong>{t(`drama.kind.${job.kind}`)} · {targets.length > 1 ? t("drama.targets", { total: targets.length }) : name(job.targetId)}</strong><span>{t(`drama.status.${job.status}`)}</span></header>
      <details><summary>{t("drama.details")}</summary><code>{job.id} · {targets.join(", ")}</code> · {t("drama.progress", { done: outputs.length, total: job.expectedOutputs })}</details>
      <div className="oh-story-task-progress"><i style={{ width: `${job.progress}%` }} /></div>
      {job.status === "dispatched_unknown" && <><p>{t("drama.checkFirst")}</p>
        <Button onClick={onRefresh}>{t("drama.refresh")}</Button>
        {showChat && <Button onClick={() => showChat()}>{t("drama.showChat")}</Button>}</>}
      <footer>{outputs.map(output => <Button key={output.id} onClick={() => onOpenMedia(output.path!)}>{t("drama.output")} · {name(output.targetId)}</Button>)}</footer>
    </article>;
  })}</section>;
}

function Review({ proposal, actions }: { proposal: Proposal; actions: Actions }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState(proposal.type === "edit" ? proposal.instruction : "");
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const busy = actions.view.submitting;
  return <dialog ref={dialog} aria-labelledby="drama-review-title" className="drama-review" onCancel={e => { e.preventDefault(); actions.close(); }}>
    <form onSubmit={e => { e.preventDefault(); void actions.submit(proposal, text); }}>
      {proposal.type === "edit" ? <>
        <h3 id="drama-review-title">{t("drama.edit")} · {proposal.targetId ?? proposal.path?.split("/").pop() ?? t("drama.episode")}</h3>
        <Textarea autoFocus rows={5} aria-label={t("drama.instruction")} maxLength={8000} placeholder={t("drama.hint")} value={text} onChange={e => setText(e.target.value)} />
      </> : <>
        <h3 id="drama-review-title">{t("drama.confirm")} · {t(`drama.kind.${proposal.job.kind}`)} × {proposal.job.expectedOutputs}</h3>
        {proposal.model && <strong className="studio-reviewed-model">{proposal.model}</strong>}
        <p>{t(proposal.job.kind === "composition" ? "drama.localCut" : "drama.cost")}</p>
        {proposal.repeat && <p role="alert">{t("drama.checkFirst")}</p>}
        {proposal.items.map(item => <div className="drama-item" key={item.id}><strong>{item.id}</strong><p>{item.prompt}</p>
          {item.references.length > 0 && <small>{t("drama.references")} · {item.references.join(", ")}</small>}</div>)}
        <details><summary>{t("drama.request")}</summary><pre>{proposal.request}</pre></details>
      </>}
      {actions.notice && <p role="alert">{actions.notice}</p>}
      <footer><Button type="button" disabled={busy} onClick={actions.close}>{t("common.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={busy || !actions.canPrompt || (proposal.type === "edit" && !text.trim())}>
          {t(proposal.type === "edit" ? "drama.send" : "drama.confirmSend")}</Button></footer>
    </form>
  </dialog>;
}
