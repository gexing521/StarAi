import i18n from "i18next";
import { create } from "zustand";
import {
  DEFAULT_EMPLOYEE_THINKING_LEVEL,
  EMPLOYEE_STARTER_PRESETS,
  employeeProfileFromSubagentRecord,
  toolsForEmployeePermissionPreset,
  normalizeGroupChatConfig,
  type EmployeeProfile,
  type GroupChatConfig,
  type GroupCollaborationMode,
  type GroupRunState,
  type StarterEmployeeTeam,
  type UserSubagentInput,
} from "@pi-desktop/shared";
import { starterEmployeeInput } from "../../common/starter-employee-input";
import { api } from "../lib/api";
import { employeesApi } from "../lib/employees-api";
import { useAppStore } from "./app-store";

type EmployeesStoreState = {
  employees: EmployeeProfile[];
  loaded: boolean;
  loading: boolean;
  groupRunStates: Record<string, GroupRunState>;
  refreshEmployees: () => Promise<EmployeeProfile[]>;
  ensureLoaded: () => Promise<EmployeeProfile[]>;
  setGroupRunState: (state: GroupRunState) => void;
  createEmployee: (input: UserSubagentInput) => Promise<EmployeeProfile>;
  updateEmployee: (id: string, input: Omit<UserSubagentInput, "id">) => Promise<EmployeeProfile>;
  removeEmployee: (id: string) => Promise<void>;
  ensureStarterEmployees: (presetIds: readonly string[]) => Promise<EmployeeProfile[]>;
  startEmployeeChat: (employee: EmployeeProfile) => Promise<string | null>;
  createGroupChat: (params: {
    title: string;
    /** Omitted inherits the active workspace; null explicitly creates a temporary team. */
    projectPath?: string | null;
    memberIds: string[];
    avatarImage?: string;
    leaderId?: string;
    mode?: GroupCollaborationMode;
    maxRounds?: number;
    continuousHandoff?: boolean;
    topic?: string;
    sharedKnowledgePaths?: string[];
    /** Goal creation must retain the session ID before any fallible navigation or first send. */
    deferOpen?: boolean;
  }) => Promise<string | null>;
  createStarterTeamGroup: (team: StarterEmployeeTeam, projectPath?: string | null) => Promise<string | null>;
  updateGroupConfig: (sessionId: string, config: GroupChatConfig) => Promise<GroupChatConfig>;
  upgradeSessionToGroup: (
    sessionId: string,
    config: GroupChatConfig,
    title?: string,
  ) => Promise<GroupChatConfig>;
};

let subscribed = false;

function isNewerGroupState(current: GroupRunState | undefined, incoming: GroupRunState): boolean {
  if (!current) return true;
  if (incoming.runId && current.runId && incoming.runId === current.runId &&
      typeof incoming.seq === "number" && typeof current.seq === "number") {
    return incoming.seq >= current.seq;
  }
  return true;
}

/**
 * A renderer that reloads or opens during a group run missed its state
 * events. Adopt the main process snapshot whenever missing or newer.
 */
export async function hydrateGroupRunStates() {
  const result = await employeesApi.groupRunStates().catch(() => null);
  const states = result?.states ?? [];
  if (!states.length) return;
  const known = useEmployeesStore.getState().groupRunStates;
  const fresh = states.filter((runState) => {
    const existing = known[runState.sessionId];
    if (!existing) return true;
    return Boolean(
      existing.runId && runState.runId && existing.runId === runState.runId &&
      typeof existing.seq === "number" && typeof runState.seq === "number" &&
      runState.seq > existing.seq,
    );
  });
  if (!fresh.length) return;
  useEmployeesStore.setState((state) => ({
    groupRunStates: {
      ...state.groupRunStates,
      ...Object.fromEntries(fresh.map((runState) => [runState.sessionId, runState])),
    },
  }));
  const running = fresh.filter((runState) => runState.running).map((runState) => runState.sessionId);
  if (!running.length) return;
  useAppStore.setState((appState) => ({
    runningSessions: { ...Object.fromEntries(running.map((id) => [id, true])), ...appState.runningSessions },
    ...(appState.activeSessionId && running.includes(appState.activeSessionId) &&
      appState.runningSessions[appState.activeSessionId] === undefined ? { isRunning: true } : {}),
  }));
}

function ensureEventSubscriptions() {
  if (subscribed || typeof window === "undefined") return;
  subscribed = true;
  employeesApi.onGroupStateChanged((runState) => {
    useEmployeesStore.getState().setGroupRunState(runState);
    if (!runState.running) {
      useAppStore.setState((appState) => ({
        runningSessions: {
          ...appState.runningSessions,
          [runState.sessionId]: false,
        },
        ...(appState.activeSessionId === runState.sessionId ? { isRunning: false } : {}),
      }));
    }
  });
  api.onPluginChanged((ev) => {
    if (ev?.reason === "subagent") {
      void useEmployeesStore.getState().refreshEmployees();
    }
  });
  void hydrateGroupRunStates();
}

export const useEmployeesStore = create<EmployeesStoreState>((set, get) => ({
  employees: [],
  loaded: false,
  loading: false,
  groupRunStates: {},

  setGroupRunState: (runState) => {
    set((state) => {
      if (!isNewerGroupState(state.groupRunStates[runState.sessionId], runState)) return state;
      return {
        groupRunStates: {
          ...state.groupRunStates,
          [runState.sessionId]: runState,
        },
      };
    });
  },

  refreshEmployees: async () => {
    ensureEventSubscriptions();
    set({ loading: true });
    try {
      const res = await api.listUserSubagents();
      const employees = (res?.subagents ?? []).map((record) =>
        employeeProfileFromSubagentRecord(record),
      );
      set({ employees, loaded: true, loading: false });
      return employees;
    } catch {
      set({ loading: false });
      return get().employees;
    }
  },

  ensureLoaded: async () => {
    ensureEventSubscriptions();
    if (get().loaded) return get().employees;
    return get().refreshEmployees();
  },

  createEmployee: async (input) => {
    const permissionPreset = input.permissionPreset || "auto";
    const res = await api.createUserSubagent({
      ...input,
      thinkingLevel: input.thinkingLevel ?? DEFAULT_EMPLOYEE_THINKING_LEVEL,
      ...(input.tools == null ? { permissionPreset, tools: toolsForEmployeePermissionPreset(permissionPreset) } : {}),
    });
    const created = employeeProfileFromSubagentRecord(res.subagent);
    await get().refreshEmployees();
    return created;
  },

  updateEmployee: async (id, input) => {
    const res = await api.updateUserSubagent(id, input);
    const updated = employeeProfileFromSubagentRecord(res.subagent);
    await get().refreshEmployees();
    return updated;
  },

  removeEmployee: async (id) => {
    await api.removeUserSubagent(id);
    await get().refreshEmployees();
  },

  ensureStarterEmployees: async (presetIds) => {
    const current = await get().ensureLoaded();
    const installed = new Set(current.map((e) => e.id));
    const missing = [...new Set(presetIds)].filter((id) => !installed.has(id));
    const failures = new Map<string, unknown>();
    for (const id of missing) {
      const preset = EMPLOYEE_STARTER_PRESETS.find((p) => p.id === id);
      if (!preset) continue;
      try {
        await api.createUserSubagent(starterEmployeeInput(preset, i18n.language ?? "zh-CN"));
      } catch (error) {
        failures.set(id, error);
      }
    }

    // Another window may have created the same employee. Verify before opening a group.
    const refreshed = missing.length ? await get().refreshEmployees() : current;
    const byId = new Map(refreshed.map((e) => [e.id, e]));
    return presetIds.map((id) => {
      const employee = byId.get(id);
      if (employee) return employee;
      throw failures.get(id) ?? new Error(i18n.t("employees.toast.starterMissing", { id }));
    });
  },

  startEmployeeChat: async (employee) => {
    const app = useAppStore.getState();
    const projectPath = app.activeProjectPath ?? undefined;
    const res = await api.createSession({
      title: `${employee.displayName} · ${employee.role || employee.category}`,
      projectPath,
      mode: "agent",
      sessionKind: "employee",
      employeeId: employee.id,
    });
    const sessionId = res?.session?.id;
    if (!sessionId) return null;
    await app.refreshSessions();
    await app.selectSession(sessionId);
    return sessionId;
  },

  createGroupChat: async (params) => {
    const app = useAppStore.getState();
    const projectPath = params.projectPath === undefined ? app.activeProjectPath : params.projectPath ?? undefined;
    const groupConfig = normalizeGroupChatConfig({
      memberIds: params.memberIds,
      avatarImage: params.avatarImage,
      leaderId: params.leaderId ?? params.memberIds[0],
      mode: params.mode ?? "discuss",
      maxRounds: params.maxRounds ?? 4,
      continuousHandoff: params.continuousHandoff,
      topic: params.topic,
      sharedKnowledgePaths: params.sharedKnowledgePaths,
    });
    const res = await api.createSession({
      title: params.title.trim() || params.memberIds.slice(0, 3).join(" · "),
      projectPath,
      mode: "agent",
      sessionKind: "group",
      groupConfig,
    });
    const sessionId = res?.session?.id;
    if (!sessionId) return null;
    if (params.deferOpen) return sessionId;
    await app.refreshSessions();
    await app.selectSession(sessionId);
    return sessionId;
  },

  createStarterTeamGroup: async (team, projectPath) => {
    const members = await get().ensureStarterEmployees(team.memberPresetIds);
    if (members.length < 2) return null;
    return get().createGroupChat({
      title: team.name,
      projectPath,
      memberIds: members.map((m) => m.id),
      leaderId: team.leaderPresetId ?? members[0].id,
      mode: team.mode,
      maxRounds: 4,
      topic: team.description,
    });
  },

  updateGroupConfig: async (sessionId, config) => {
    const normalized = normalizeGroupChatConfig(config);
    await employeesApi.updateSessionGroupConfig(sessionId, normalized);
    useAppStore.setState((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === sessionId ? { ...s, groupConfig: normalized } : s,
      ),
    }));
    await useAppStore.getState().refreshSessions();
    return normalized;
  },

  upgradeSessionToGroup: async (sessionId, config, title) => {
    const res = await employeesApi.upgradeSessionToGroup(sessionId, config, title);
    const normalized = res.groupConfig;
    useAppStore.setState((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === sessionId
          ? {
              ...s,
              sessionKind: "group",
              employeeId: undefined,
              groupConfig: normalized,
              ...(title ? { title } : {}),
            }
          : s,
      ),
    }));
    const app = useAppStore.getState();
    await app.refreshSessions();
    await app.selectSession(sessionId);
    return normalized;
  },
}));
