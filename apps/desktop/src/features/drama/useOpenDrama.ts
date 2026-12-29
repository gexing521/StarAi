import { useRef } from "react";
import { api } from "../../lib/api";
import { sessionAllows } from "../../lib/remote-session-safety";
import { sessionMatchesProject } from "../../lib/sidebar-session-groups";
import { toolWorkPanelTab } from "../../lib/work-panel-tabs";
import { materializeDraftSession, useAppStore, type AppState } from "../../stores/app-store";

function localProject(state: AppState) {
  const session = state.sessions.find((item) => item.id === state.activeSessionId);
  if (state.activeSessionId && (
    !session || session.remoteWorkspace || !sessionAllows(session, "canUseLocalTools") ||
    !sessionAllows(session, "canReadWorkspace")
  )) return;
  const path = session ? session.projectPath : state.workspace?.path;
  if (!state.workspace?.remote && path && !path.startsWith("remote-project:")) return path;
}

export async function openDrama() {
  const start = useAppStore.getState();
  if (start.selectingSessionId) return;
  let projectPath = localProject(start);
  let sessionId = start.activeSessionId;
  if (!projectPath) {
    // Picking alone must not change the host workspace if the user navigates away.
    const picked = await api.pickProjectFolders();
    const current = useAppStore.getState();
    if (picked.canceled || !picked.folders[0] || current.selectingSessionId || current.settingsOpen ||
      current.activeSessionId !== start.activeSessionId || current.activeProjectPath !== start.activeProjectPath ||
      current.page !== start.page || current.navStack !== start.navStack) return;
    const workspace = await current.activateProject(picked.folders[0]);
    const activated = useAppStore.getState();
    if (!workspace || workspace.remote || workspace.path.startsWith("remote-project:") ||
      activated.workspace?.path !== workspace.path || activated.page !== "chat" || activated.settingsOpen ||
      activated.selectingSessionId || (activated.activeSessionId && activated.activeSessionId !== sessionId)) return;
    projectPath = workspace.path;
    sessionId = undefined;
  }
  // Materialization returns the exact owner, or null if newer navigation won.
  const owner = sessionId ?? (await materializeDraftSession());
  const state = useAppStore.getState();
  const path = localProject(state);
  if (!owner || state.activeSessionId !== owner || state.selectingSessionId || state.settingsOpen ||
    (!sessionId && state.page !== "chat") || !path || !sessionMatchesProject({ projectPath: path }, projectPath)) return;
  if (state.page !== "chat") state.setPage("chat");
  const tab = state.workPanelTabs.find((item) => item.id === "drama" && item.kind === "drama");
  state.openWorkPanelTabForSession(owner, tab ?? toolWorkPanelTab("drama"));
}

export function useOpenDrama() {
  const busy = useRef(false);
  return async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      await openDrama();
    } catch (error) {
      useAppStore.getState().showToast(error instanceof Error ? error.message : String(error), { variant: "error" });
    } finally {
      busy.current = false;
    }
  };
}
