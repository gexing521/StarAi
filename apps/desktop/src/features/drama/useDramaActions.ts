import { canvasInputIssue, type StudioTurnModels } from "@pi-desktop/shared";
import { canvasReason } from "./canvas-feedback";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { sessionAllows } from "../../lib/remote-session-safety";
import { useAppStore } from "../../stores/app-store";
import { batchProductionCandidates, expandVisualVersionsForShots, selectShotVersion } from "./oh-story/media";
import { parseEpisodeAspect } from "./oh-story/screenplay";
import {
  createPendingJob, reconcileProductionJobs, reconcileSequence, referencesForTarget,
  type ProductionJob, type ProductionJobKind,
} from "./oh-story/production-runtime";
import type { DramaDocumentTarget } from "./oh-story/drama-production";
import type { EpisodeSnapshot } from "./workspace";
import { compositionRequest, documentRequest, generationRequest, type RenderItem } from "./requests";
import { projectOwner, useEpisodeView, type TabMemory } from "./useDramaProject";
import { useStudio, type ShotContext } from "./studio-layout";
import { targetDisplayName } from "./oh-story/drama-production";

interface Edit {
  type: "edit";
  instruction: string;
  targetId?: string;
  path?: string;
}
interface Render {
  type: "render";
  binding: StudioTurnModels;
  model?: string;
  request: string;
  job: ProductionJob;
  items: RenderItem[];
  repeat: boolean;
}
export type Proposal = Edit | Render;

function ownsTab(sessionId: string, memory: TabMemory, directory: string) {
  const state = useAppStore.getState();
  return projectOwner(state, sessionId) === memory.owner && memory.directory === directory
    && state.page === "chat" && state.activeWorkPanelTabId === "drama" && state.workPanelOpen;
}

export function useDramaActions(sessionId: string, memory: TabMemory, snapshot: EpisodeSnapshot | undefined, refresh: () => void) {
  const { t } = useTranslation();
  const directory = snapshot?.directory ?? "剧集/EP01";
  const { view, update, current } = useEpisodeView(memory, directory, snapshot);
  const [proposal, setProposal] = useState<Proposal>();
  const [notice, setNotice] = useState<string>();
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const running = useAppStore(s => !!s.runningSessions[sessionId]);
  const waiting = useAppStore(s => s.queuedPrompts[sessionId]);
  const queue = useMemo(() => (waiting ?? []).map(item => ({ id: item.id, preview: item.content })), [waiting]);
  const canPrompt = useAppStore(s => sessionAllows(s.sessions.find(item => item.id === sessionId), "canPrompt"));
  const production = snapshot?.production;
  const versions = snapshot?.versions ?? [];
  const visual = useMemo(() => snapshot ? expandVisualVersionsForShots(snapshot.production, snapshot.versions) : [], [snapshot]);
  const sequence = useMemo(() => reconcileSequence(production?.shots.map(shot => shot.id) ?? [], view.sequence,
    visual, view.selections, directory), [production, view.sequence, visual, view.selections, directory]);

  useEffect(() => {
    if (!snapshot || !view.jobs.length) return;
    const jobs = reconcileProductionJobs(view.jobs, queue, running, snapshot.versions);
    if (jobs.some((job, index) => view.jobs[index] !== job)) update({ jobs });
  }, [view.jobs, queue, running, snapshot, update]);

  const studio = useStudio();
  const choices = studio?.choices;
  const [voiceTarget, setVoiceTarget] = useState<string>();
  useEffect(() => { setNotice(undefined); }, [choices?.models]);
  const publish = studio?.setShot;
  const [attached, setAttached] = useState<{ id: string }>();
  const selectedIndex = production?.shots.findIndex(shot => shot.id === view.selectedId) ?? -1;
  const selected = production?.shots[selectedIndex];
  const selectionName = selected ? t("drama.shot", { number: String(selectedIndex + 1).padStart(2, "0"), title: selected.title })
    : production && view.selectedId ? targetDisplayName(production, view.selectedId) : undefined;

  // Selection is restorable; permission to scope a new chat message requires a fresh gesture.
  useLayoutEffect(() => {
    if (!publish || !canPrompt || !snapshot || !selectionName || !selected || selected.id !== attached?.id) {
      if (attached) setAttached(undefined);
      return;
    }
    const shot = selected;
    let live = true;
    const context: ShotContext = {
      label: selectionName, sessionId,
      valid: () => live && current().selectedId === shot.id && ownsTab(sessionId, memory, directory)
        && sessionAllows(useAppStore.getState().sessions.find(item => item.id === sessionId), "canPrompt"),
      dismiss: () => setAttached(value => value === attached ? undefined : value),
      request: text => {
        const { selections, references } = current();
        const refs = referencesForTarget(shot.id, snapshot.production, snapshot.versions, selections, snapshot.versions, references);
        return documentRequest(directory, text, shot.id, shot.path, {
          line: snapshot.documents[shot.path]!.slice(0, shot.offset).split("\n").length,
          assets: shot.references, references: refs.flatMap(item => item.path ? [item.path] : []),
          selectedVersion: snapshot.versions.find(item => item.id === selections[shot.id])?.path,
        });
      },
    };
    publish(context);
    return () => { live = false; publish(value => value === context ? undefined : value); };
  }, [attached, canPrompt, current, directory, memory, publish, selected, selectionName, sessionId, snapshot]);

  function select(selectedId?: string) {
    const shot = production?.shots.find(item => item.id === selectedId);
    update({ selectedId, ...(shot && view.section !== "canvas" ? { viewport: undefined } : {}) });
    setAttached(canPrompt && shot ? { id: shot.id } : undefined);
  }

  const active = view.jobs.filter(job => job.status === "pending" || job.status === "running");
  const submittingIds = new Set(active.flatMap(job => [
    ...(job.targetIds ?? [job.targetId]).map(id => `${job.kind === "audio" ? "music" : job.kind}:${id}`),
    `batch:${job.kind}`,
  ]));

  function edit(targetId?: string, instruction = "", path?: string) {
    setNotice(undefined);
    if (targetId) select(targetId);
    if (studio && targetId && production?.shots.some(shot => shot.id === targetId)) {
      if (canPrompt) studio.reveal(true);
      return;
    }
    setProposal({ type: "edit", instruction, targetId, path: path ?? (targetId ? production?.targets.get(targetId)?.path : undefined) });
  }

  function openFile(path: string, line?: number) {
    if (!snapshot || !ownsTab(sessionId, memory, directory)) return;
    if (!(path in snapshot.documents) && !versions.some(version => version.path === path)) return;
    useAppStore.getState().openFileInWorkPanel(path, undefined, line ? { line } : undefined);
  }

  function navigate(target: DramaDocumentTarget) {
    const content = snapshot?.documents[target.path];
    if (content === undefined) edit(undefined, t("drama.writeDocument", { name: target.path.split("/").pop() }), target.path);
    else openFile(target.path, content.slice(0, target.offset).split("\n").length);
  }

  function prepare(kind: ProductionJobKind, candidates: { id: string; prompt: string }[], voice?: { path?: string }) {
    if (!production || !snapshot || current().submitting) return;
    setNotice(undefined);
    const binding = choices?.binding;
    if (!binding) { choices?.show(); return; }
    if (kind === "video" && !choices.videos?.includes(binding.video)) {
      setNotice(t("drama.chooseModel", { id: binding.video }));
      return;
    }
    const model = kind === "composition" ? undefined : kind === "audio" ? voice ? binding.voice : "starai-music" : binding[kind];
    const composing = kind === "composition";
    const ids = composing ? [directory] : candidates.map(item => item.id);
    const overlaps = (job: ProductionJob) => job.kind === kind && (job.targetIds ?? [job.targetId]).some(id => ids.includes(id));
    if (active.some(overlaps)) { setNotice(t("drama.alreadyRunning")); return; }
    if (production.diagnostics.some(item => item.severity === "error" && (composing || (item.targetId && ids.includes(item.targetId))))) {
      setNotice(t("drama.fixDocument")); return;
    }
    const id = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
    const job = { ...createPendingJob({ id, kind, targetId: ids[0]!, expectedOutputs: ids.length, prompt: "",
      outputPath: composing ? `${directory}/制作成果/成片/成片-${id}.mp4` : undefined }), targetIds: ids };
    const items = candidates.map(candidate => {
      const shot = production.shots.find(item => item.id === candidate.id || item.motion?.id === candidate.id || item.group?.id === candidate.id);
      const refs = referencesForTarget(candidate.id, production, versions, view.selections, versions, view.references);
      const frame = kind === "video" && shot ? selectShotVersion(shot, versions, view.selections, "image") : undefined;
      const paths = kind === "audio" ? (voice?.path ? [voice.path] : []) : [frame, ...refs].flatMap(ref => ref?.path ? [ref.path] : []);
      return { ...candidate, references: [...new Set(paths)],
        seconds: kind === "video" ? shot?.group?.durationSeconds ?? shot?.motion?.durationSeconds ?? shot?.durationSeconds : undefined,
        aspectRatio: kind === "audio" ? undefined : parseEpisodeAspect(snapshot.documents, directory) === "tall" ? "9:16" : "16:9" };
    });
    if (kind === "image" || kind === "video") {
      const limits = choices.profiles ? (choices.profiles.find(row => row.model === binding.video) ?? null) : undefined;
      for (const item of items) {
        const code = canvasInputIssue(kind, binding[kind], item.references.map(() => "image"), limits, item.aspectRatio, item.seconds);
        if (code) {
          setNotice(`${item.id} · ${binding[kind]}: ${canvasReason({ code, details: { limits: limits ?? undefined, images: item.references.length } }, "quote")}`);
          return;
        }
      }
    }
    try {
      const request = composing ? compositionRequest(production, job, sequence, versions) : generationRequest(production, job, items, model);
      const repeat = view.jobs.some(item => overlaps(item) && item.status === "dispatched_unknown");
      setProposal({ type: "render", request, job, items, repeat, model, binding });
    } catch { setNotice(t("drama.fixDocument")); }
  }

  async function submit(action: Proposal, instruction: string) {
    if (current().submitting || !ownsTab(sessionId, memory, snapshot?.directory ?? "")) return;
    const state = useAppStore.getState();
    if (!sessionAllows(state.sessions.find(item => item.id === sessionId), "canPrompt")) return;
    const binding = action.type === "render" ? action.binding : choices?.binding;
    if (!binding || !choices?.allowed) { if (!proposal) choices?.show(); return; }
    update({ submitting: true });
    setNotice(undefined);
    let accepted = false;
    try {
      const request = action.type === "render" ? action.request : documentRequest(directory, instruction, action.targetId, action.path);
      accepted = await state.sendPrompt(request, undefined, sessionId, undefined, binding);
    } catch {
      accepted = false;
    } finally {
      const job = action.type === "render" ? action.job : undefined;
      if (job) update(previous => ({ jobs: [...previous.jobs, { ...job, status: accepted ? "pending" : "failed" }] }));
      update({ submitting: false });
      if (mounted.current && ownsTab(sessionId, memory, snapshot?.directory ?? "")) {
        if (accepted || job) setProposal(undefined);
        setNotice(accepted ? (job ? undefined : t("drama.sent")) : t("drama.rejected"));
        if (accepted) refresh();
      }
    }
  }

  return { view, update, running, queue, sequence, visual, submittingIds, canPrompt, proposal, notice, edit, navigate, openFile, submit,
    select, selectionName, activeCount: active.length, revealChat: studio?.reveal,
    voiceTarget, setVoiceTarget, voiceModel: choices?.models.voice,
    prepareVoice: (prompt: string, path?: string) => {
      if (!voiceTarget || (path && !versions.some(version => version.path === path))) return;
      setVoiceTarget(undefined);
      prepare("audio", [{ id: voiceTarget, prompt }], { path });
    },
    close: () => { if (!current().submitting) { setProposal(undefined); setNotice(undefined); } },
    onCreateJob: async (id: string, kind: "image" | "video", prompt: string) => prepare(kind, [{ id, prompt }]),
    onPrepareMusic: async (item: { id: string; prompt?: string }) => prepare("audio", [{ id: item.id, prompt: item.prompt ?? "" }]),
    onWriteImagePrompts: async (item: { id: string }) => edit(item.id, t("drama.writeImagePrompt")),
    onBatch: async (kind: "image" | "video") => { if (production) prepare(kind, batchProductionCandidates(production, kind)); },
    onCompose: () => prepare("composition", []),
  };
}
