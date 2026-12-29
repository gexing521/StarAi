import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useSyncExternalStore } from "react";
import { imageBoard } from "./image-board";
import { useStudioModels } from "./useStudioModels";
import { headAsk } from "../../lib/pending-asks";
import { headPermission } from "../../lib/pending-permissions";
import { useAppStore, type AppState } from "../../stores/app-store";
import type { WorkPanelTab } from "../../lib/work-panel-tabs";

const noBoard = () => () => {};

function activeStudio(state: AppState) {
  return state.page === "chat" && state.activeSessionId && !state.selectingSessionId && state.workPanelOpen
    && state.activeWorkPanelTabId === "drama" ? state.workPanelTabs.find(tab => tab.kind === "drama") : undefined;
}

// Studio navigation is independent of the user's regular sidebar preference. Native menu
// callbacks retain the same stable setter even when the active surface changes.
export function useStudioSidebar() {
  const tab = useAppStore(activeStudio);
  const [regular, setRegular] = useState(false);
  const [expanded, setExpanded] = useState<WorkPanelTab>();
  const setCollapsed = useCallback((collapsed: boolean) => {
    const studio = activeStudio(useAppStore.getState());
    if (studio) setExpanded(collapsed ? undefined : studio);
    else setRegular(collapsed);
  }, []);
  return [tab ? expanded !== tab : regular, setCollapsed, !!tab] as const;
}

export interface ShotContext {
  label: string;
  sessionId: string;
  valid: () => boolean;
  request: (text: string) => string;
  dismiss: () => void;
}

function needsConversation(state: AppState) {
  const id = state.activeSessionId;
  return !!id && (!!headPermission(state.pendingPermissions, id) || !!headAsk(state.pendingAsks, id)
    || state.pendingPlans[id]?.status === "pending" || state.planCheckpoints[id]?.status === "pending");
}

export function useStudioLayout(presented: boolean, available: number) {
  const tab = useAppStore(activeStudio);
  const active = !!tab && presented;
  const choices = useStudioModels(active ? tab : undefined);
  const required = useAppStore(s => active && needsConversation(s));
  const [choice, setChoice] = useState<{ tab: WorkPanelTab; open: boolean; narrow: boolean }>();
  const [preferred, setPreferred] = useState(360);
  const [shot, setShot] = useState<ShotContext>();
  const [focusRequest, setFocusRequest] = useState(0);
  const narrow = available < 840;
  const max = Math.max(320, Math.min(540, available - 500));
  const width = Math.min(max, preferred);
  const open = required || (choice && choice.tab === tab && choice.narrow === narrow ? choice.open : !narrow);
  const lastTab = useRef(tab);
  useEffect(() => {
    if (tab !== lastTab.current || !active) setChoice(undefined);
    lastTab.current = tab;
  }, [tab, active]);
  const reveal = useCallback((focus = false) => {
    if (!tab || tab !== activeStudio(useAppStore.getState())) return;
    setChoice({ tab, open: true, narrow });
    if (focus) setFocusRequest(n => n + 1);
  }, [tab, narrow]);
  const toggle = () => { if (tab && !required) setChoice({ tab, open: !open, narrow }); };
  const resize = (value: number) => setPreferred(Math.min(max, Math.max(320, value)));
  const session = useAppStore(s => active ? s.sessions.find(item => item.id === s.activeSessionId) : undefined);
  const board = active && tab && session?.projectPath && !session.worktree && !session.remoteWorkspace && choices.allowed
    && session.mode === "agent" && session.permissionMode === "auto" ? imageBoard(tab, session.id, session.projectPath) : undefined;
  const episodes = useSyncExternalStore(board?.store.subscribe ?? noBoard, () => board?.store.getState().episodes ?? true);
  return { active, open, required, narrow, width, max, resize, toggle, reveal, focusRequest, setShot, choices, board, episodes,
    shot: active && shot?.valid() ? shot : undefined };
}

export const StudioLayout = createContext<ReturnType<typeof useStudioLayout> | null>(null);
export function useStudio() {
  return useContext(StudioLayout);
}
