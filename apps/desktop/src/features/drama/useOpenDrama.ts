import { useRef } from "react";
import i18n from "i18next";
import { api } from "../../lib/api";
import { sessionAllows } from "../../lib/remote-session-safety";
import { sessionMatchesProject } from "../../lib/sidebar-session-groups";
import { toolWorkPanelTab } from "../../lib/work-panel-tabs";
import { materializeDraftSession, useAppStore, type AppState } from "../../stores/app-store";
import { workspaces } from "./studio-models";

function localProject(state: AppState) {
  const session = state.sessions.find((item) => item.id === state.activeSessionId);
  if (state.activeSessionId && (
    !session || session.remoteWorkspace || session.source === "pi-native" || session.sessionKind === "group" ||
    !sessionAllows(session, "canUseLocalTools") || !sessionAllows(session, "canReadWorkspace")
  )) return;
  const path = session ? session.projectPath : state.workspace?.path;
  if (!state.workspace?.remote && path && !path.startsWith("remote-project:")) return path;
}

function stillHere(start: AppState, current: AppState) {
  return !current.selectingSessionId && !current.settingsOpen && current.activeSessionId === start.activeSessionId
    && current.activeProjectPath === start.activeProjectPath && current.page === start.page && current.navStack === start.navStack
    && current.activeWorkPanelTabId === start.activeWorkPanelTabId && current.workPanelOpen === start.workPanelOpen;
}

export async function openDrama(changeFolder = false): Promise<void> {
  const start = useAppStore.getState();
  if (start.selectingSessionId || start.settingsOpen) return;
  const saved = workspaces();
  const local = localProject(start);
  const last = saved.last();
  // Only resume a project the host already knows. Never activate a path from storage alone.
  let path = local && saved.find(local) ? local : !start.activeSessionId && !local && last
    ? start.openProjects.find(project => !project.remote && sessionMatchesProject({ projectPath: project.path }, last))?.path
    : undefined;
  const resume = !changeFolder && !local && !!path;
  if (changeFolder || !path) {
    const picked = await api.pickProjectFolders("single");
    path = picked.folders[0];
    if (picked.canceled || !path || path.startsWith("remote-project:") || !stillHere(start, useAppStore.getState())) return;
  }
  let sessionId = start.activeSessionId;
  if (!local || !sessionMatchesProject({ projectPath: local }, path)) {
    const workspace = await start.activateProject(path).catch(error => {
      if (!resume) throw error;
      return null;
    });
    const activated = useAppStore.getState();
    if (!workspace && resume && stillHere(start, activated)) return openDrama(true);
    if (!workspace || workspace.remote || workspace.path.startsWith("remote-project:") ||
      activated.workspace?.path !== workspace.path || activated.page !== "chat" || activated.settingsOpen ||
      activated.selectingSessionId || (activated.activeSessionId && activated.activeSessionId !== sessionId)) return;
    path = workspace.path;
    sessionId = undefined;
  }
  const owner = sessionId ?? (await materializeDraftSession());
  const state = useAppStore.getState();
  const current = localProject(state);
  if (!owner || state.activeSessionId !== owner || state.selectingSessionId || state.settingsOpen ||
    (!sessionId && state.page !== "chat") || !current || !sessionMatchesProject({ projectPath: current }, path)) return;
  if (state.page !== "chat") state.setPage("chat");
  const tab = state.workPanelTabs.find((item) => item.id === "drama" && item.kind === "drama");
  state.openWorkPanelTabForSession(owner, tab ?? toolWorkPanelTab("drama"));
  if (!saved.remember(current)) state.showToast(i18n.t("drama.localOnly"), { variant: "error" });
}

export function useOpenDrama() {
  const busy = useRef(false);
  return async (changeFolder = false) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await openDrama(changeFolder);
    } catch (error) {
      useAppStore.getState().showToast(error instanceof Error ? error.message : String(error), { variant: "error" });
    } finally {
      busy.current = false;
    }
  };
}
