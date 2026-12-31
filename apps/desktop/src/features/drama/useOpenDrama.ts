import i18n from "i18next";
import { sessionAllows } from "../../lib/remote-session-safety";
import { sessionMatchesProject } from "../../lib/sidebar-session-groups";
import { toolWorkPanelTab } from "../../lib/work-panel-tabs";
import { persistSessionAndSelect, useAppStore, type AppState } from "../../stores/app-store";
import { workspaces } from "./studio-models";

export function studioProjects(state: Pick<AppState, "workspace" | "openProjects">) {
  const projects = state.workspace ? [state.workspace, ...state.openProjects] : state.openProjects;
  return projects.filter((project, index) => !project.remote && !!project.path && !project.path.startsWith("remote-project:")
    && projects.findIndex(item => item.path === project.path) === index);
}

export async function openDrama(path: string, title: string) {
  const start = useAppStore.getState();
  if (start.selectingSessionId || start.settingsOpen || !studioProjects(start).some(item => item.path === path)) return;
  const eligible = (item: AppState["sessions"][number]) => sessionMatchesProject(item, path) && !item.remoteWorkspace
    && (!item.source || item.source === "desktop") && !item.worktree && !start.sessionMeta[item.id]?.archived && !item.scheduledRun
    && (!item.sessionKind || item.sessionKind === "direct") && item.mode === "agent" && item.permissionMode === "auto"
    && sessionAllows(item, "canUseLocalTools") && sessionAllows(item, "canReadWorkspace") && sessionAllows(item, "canPrompt");
  const saved = workspaces().find(path)?.sessionId;
  const existing = start.sessions.find(item => item.id === saved && eligible(item));
  let owner = existing?.id;
  if (owner) {
    if (owner !== start.activeSessionId) await start.selectSession(owner);
  } else {
    if (start.workspace?.path !== path) {
      const workspace = await start.activateProject(path);
      const now = useAppStore.getState();
      if (!workspace || workspace.remote || !sessionMatchesProject({ projectPath: workspace.path }, path)
        || now.workspace?.path !== workspace.path || now.page !== "chat" || now.settingsOpen || now.selectingSessionId
        || (now.activeSessionId && now.activeSessionId !== start.activeSessionId)) return;
    }
    owner = await persistSessionAndSelect({ projectPath: path, title, draftConfiguration: { mode: "agent", permissionMode: "auto" } }) ?? undefined;
    const current = useAppStore.getState();
    const created = current.sessions.find(item => item.id === owner);
    if (!owner || current.activeSessionId !== owner || current.selectingSessionId || !created || !sessionMatchesProject(created, path)) return;
    // Host creation may return inherited permissions. Only configure the fresh session.
    if (created.permissionMode !== "auto") await current.configureActiveSession({ mode: "agent", permissionMode: "auto",
      thinkingLevel: created.thinkingLevel, providerId: created.providerId, modelId: created.modelId });
  }
  const state = useAppStore.getState();
  if (state.activeSessionId !== owner || state.selectingSessionId || state.settingsOpen || !state.sessions.some(item => item.id === owner && eligible(item))) return;
  if (state.page !== "chat") state.setPage("chat");
  const tab = state.workPanelTabs.find(item => item.kind === "drama");
  state.openWorkPanelTabForSession(owner, tab ?? toolWorkPanelTab("drama"));
  if (!workspaces().remember(path, undefined, owner)) state.showToast(i18n.t("drama.localOnly"), { variant: "error" });
}
