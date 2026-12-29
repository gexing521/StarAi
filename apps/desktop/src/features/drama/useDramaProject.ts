import { useCallback, useEffect, useState } from "react";
import { createStore, useStore } from "zustand";
import { api } from "../../lib/api";
import type { WorkPanelTab } from "../../lib/work-panel-tabs";
import { sessionAllows } from "../../lib/remote-session-safety";
import type { AppState } from "../../stores/app-state";
import { useAppStore } from "../../stores/app-store";
import type { CanvasViewport } from "./oh-story/canvas-viewport";
import type { DramaProductionSection } from "./oh-story/drama-production";
import type { CanvasPoint, ProductionJob, ProductionSequenceItem } from "./oh-story/production-runtime";
import { episodeReader, type EpisodeSnapshot } from "./workspace";
import { studioProfile } from "./studio-profile";

export function projectOwner(state: AppState, sessionId: string) {
  if (!sessionId || state.activeSessionId !== sessionId || (state.selectingSessionId && state.selectingSessionId !== sessionId)) return;
  const session = state.sessions.find(item => item.id === sessionId);
  if (!session?.projectPath || session.remoteWorkspace || session.projectPath.startsWith("remote-project:")
    || !sessionAllows(session, "canUseLocalTools") || !sessionAllows(session, "canReadWorkspace")) return;
  return JSON.stringify([sessionId, session.projectPath, session.worktree?.branch]);
}

export interface EpisodeView {
  section: DramaProductionSection;
  selectedId?: string;
  canvas: Record<string, CanvasPoint>;
  viewport?: CanvasViewport;
  sequence: ProductionSequenceItem[];
  selections: Record<string, string>;
  references: Record<string, string[]>;
  jobs: ProductionJob[];
  submitting: boolean;
  saveFailed?: boolean;
}

const initialView: EpisodeView = {
  section: "overview", canvas: {}, sequence: [], selections: {}, references: {}, jobs: [], submitting: false,
};

function createTabMemory(owner: string) {
  const profile = studioProfile(owner);
  return { owner, profile, directory: profile.lastEpisode(), views: new Map<string, ReturnType<typeof createView>>() };
}
function createView(profile: ReturnType<typeof studioProfile>, directory: string, snapshot?: EpisodeSnapshot) {
  const store = createStore<EpisodeView>(() => ({ ...initialView, ...(snapshot ? profile.restore(snapshot) : {}) }));
  // Subscribe to committed gestures, not renders or polls. A delayed dispatch acknowledgement
  // belongs to this episode even when a different tab is now visible.
  store.subscribe((next, previous) => {
    if (!profile.save(directory, next, previous) && !next.saveFailed) store.setState({ saveFailed: true });
  });
  return store;
}
export type TabMemory = ReturnType<typeof createTabMemory>;
// Files may temporarily replace the studio as the active tab. Retain only UI state, not file
// contents, credentials or media URLs; releasing the owning tab releases its episode views.
const tabMemory = new WeakMap<WorkPanelTab, TabMemory>();

export function memoryForTab(tab: WorkPanelTab, owner: string) {
  const previous = tabMemory.get(tab);
  if (previous?.owner === owner) return previous;
  const memory = createTabMemory(owner);
  tabMemory.set(tab, memory);
  return memory;
}

export function useEpisodeView(memory: TabMemory, directory: string, snapshot?: EpisodeSnapshot) {
  const [store] = useState(() => {
    const previous = memory.views.get(directory);
    if (previous?.getState().submitting || previous?.getState().saveFailed) return previous;
    const view = createView(memory.profile, directory, snapshot);
    memory.views.set(directory, view);
    return view;
  });
  return { view: useStore(store), update: store.setState, current: store.getState };
}

interface ProjectState {
  directories: string[];
  snapshot?: EpisodeSnapshot;
  busy: boolean;
  error?: "loadFailed" | "tooLarge";
  truncated?: boolean;
}

export function useDramaProject(sessionId: string, memory: TabMemory) {
  const running = useAppStore(state => !!state.runningSessions[sessionId]);
  const turn = useAppStore(state => state.latestTurnResults[sessionId]?.turnId);
  const [state, setState] = useState<ProjectState>({ directories: [], busy: true });
  const [refreshId, setRefreshId] = useState(0);
  const refresh = useCallback(() => setRefreshId(value => value + 1), []);
  const choose = (directory: string) => {
    if (!state.directories.includes(directory)) return;
    memory.directory = directory;
    setState(previous => ({ ...previous, snapshot: undefined, error: undefined, busy: true }));
    refresh();
  };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const reader = episodeReader(api, sessionId, signal);
    let timer: number | undefined;
    const live = () => !signal.aborted && projectOwner(useAppStore.getState(), sessionId) === memory.owner;
    const load = async (discover: boolean) => {
      if (!live()) return;
      try {
        if (discover) setState(previous => ({ ...previous, busy: true }));
        const list = discover || !memory.directory ? await reader.discover() : undefined;
        if (!live()) return;
        if (list && !list.directories.includes(memory.directory)) memory.directory = list.directories[0] ?? "";
        const directory = memory.directory;
        if (list) setState(previous => ({ ...previous, ...list }));
        const snapshot = directory ? await reader.read(directory) : undefined;
        if (!live() || memory.directory !== directory) return;
        if (snapshot && discover) memory.profile.choose(directory);
        setState(previous => ({ ...previous, snapshot, busy: false, error: undefined }));
      } catch (error) {
        if (live()) setState(previous => ({ ...previous, snapshot: undefined, busy: false,
          error: error instanceof RangeError ? "tooLarge" : "loadFailed" }));
      } finally {
        if (live() && running) timer = window.setTimeout(() => void load(false), 2500);
      }
    };
    void load(true);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [sessionId, memory, running, turn, refreshId]);

  return { ...state, directory: memory.directory, choose, running, refresh };
}
