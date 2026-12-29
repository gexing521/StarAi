import { useEffect, useMemo, useRef, useState } from "react";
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

interface Edit {
  type: "edit";
  instruction: string;
  targetId?: string;
  path?: string;
}
interface Render {
  type: "render";
  request: string;
  job: ProductionJob;
  items: RenderItem[];
  repeat: boolean;
}
export type Proposal = Edit | Render;

function ownsTab(sessionId: string, memory: TabMemory, directory: string) {
  const state = useAppStore.getState();
  return projectOwner(state, sessionId) === memory.owner && memory.directory === directory
    && state.activeWorkPanelTabId === "drama" && state.workPanelOpen;
}

export function useDramaActions(sessionId: string, memory: TabMemory, snapshot: EpisodeSnapshot | undefined, refresh: () => void) {
  const { t } = useTranslation();
  const directory = snapshot?.directory ?? "剧集/EP01";
  const { view, update, current } = useEpisodeView(memory, directory);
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

  const active = view.jobs.filter(job => job.status === "pending" || job.status === "running");
  const submittingIds = new Set(active.flatMap(job => [
    ...(job.targetIds ?? [job.targetId]).map(id => `${job.kind === "audio" ? "music" : job.kind}:${id}`),
    `batch:${job.kind}`,
  ]));

  function edit(targetId?: string, instruction = "", path?: string) {
    setNotice(undefined);
    if (targetId) update({ selectedId: targetId });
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

  function prepare(kind: ProductionJobKind, candidates: { id: string; prompt: string }[]) {
    if (!production || !snapshot || current().submitting) return;
    setNotice(undefined);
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
      const paths = [frame, ...refs].flatMap(ref => ref?.path ? [ref.path] : []);
      return { ...candidate, references: [...new Set(paths)],
        seconds: kind === "video" ? shot?.group?.durationSeconds ?? shot?.motion?.durationSeconds ?? shot?.durationSeconds : undefined,
        aspectRatio: kind === "audio" ? undefined : parseEpisodeAspect(snapshot.documents, directory) === "tall" ? "9:16" : "16:9" };
    });
    try {
      const request = composing ? compositionRequest(production, job, sequence, versions) : generationRequest(production, job, items);
      const repeat = view.jobs.some(item => overlaps(item) && item.status === "dispatched_unknown");
      setProposal({ type: "render", request, job, items, repeat });
    } catch { setNotice(t("drama.fixDocument")); }
  }

  async function submit(action: Proposal, instruction: string) {
    if (current().submitting || !ownsTab(sessionId, memory, snapshot?.directory ?? "")) return;
    const state = useAppStore.getState();
    if (!sessionAllows(state.sessions.find(item => item.id === sessionId), "canPrompt")) return;
    update({ submitting: true });
    setNotice(undefined);
    let accepted = false;
    try {
      const request = action.type === "render" ? action.request : documentRequest(directory, instruction, action.targetId, action.path);
      accepted = await state.sendPrompt(request, undefined, sessionId);
    } catch {
      accepted = false;
    } finally {
      const job = action.type === "render" ? action.job : undefined;
      if (job) update(previous => ({ jobs: [...previous.jobs, { ...job, status: accepted ? "pending" : "failed" }], section: "tasks" }));
      update({ submitting: false });
      if (mounted.current && ownsTab(sessionId, memory, snapshot?.directory ?? "")) {
        if (accepted || job) setProposal(undefined);
        setNotice(accepted ? (job ? undefined : t("drama.sent")) : t("drama.rejected"));
        if (accepted) refresh();
      }
    }
  }

  return { view, update, running, queue, sequence, visual, submittingIds, canPrompt, proposal, notice, edit, navigate, openFile, submit,
    close: () => { if (!current().submitting) { setProposal(undefined); setNotice(undefined); } },
    onCreateJob: async (id: string, kind: "image" | "video", prompt: string) => prepare(kind, [{ id, prompt }]),
    onPrepareMusic: async (item: { id: string; prompt?: string }) => prepare("audio", [{ id: item.id, prompt: item.prompt ?? "" }]),
    onWriteImagePrompts: async (item: { id: string }) => edit(item.id, t("drama.writeImagePrompt")),
    onBatch: async (kind: "image" | "video") => { if (production) prepare(kind, batchProductionCandidates(production, kind)); },
    onCompose: () => prepare("composition", []),
  };
}
