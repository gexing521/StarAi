import i18n from "i18next";
import { create } from "zustand";
import {
  starterPortrait,
  EMPLOYEE_STARTER_PRESETS,
  employeeProfileFromSubagentRecord,
  normalizeGroupChatConfig,
  toolsForEmployeePermissionPreset,
  type EmployeeProfile,
  type EmployeeStarterPreset,
  type GroupChatConfig,
  type GroupCollaborationMode,
  type GroupRunState,
  type StarterEmployeeTeam,
  type UserSubagentInput,
} from "@pi-desktop/shared";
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
    memberIds: string[];
    avatarImage?: string;
    leaderId?: string;
    mode?: GroupCollaborationMode;
    maxRounds?: number;
    topic?: string;
    sharedKnowledgePaths?: string[];
  }) => Promise<string | null>;
  createStarterTeamGroup: (team: StarterEmployeeTeam) => Promise<string | null>;
  updateGroupConfig: (sessionId: string, config: GroupChatConfig) => Promise<GroupChatConfig>;
};

let subscribed = false;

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
}

function presetToInput(preset: EmployeeStarterPreset): UserSubagentInput {
  const english = i18n.language?.startsWith("en");
  return {
    id: preset.id,
    name: preset.id,
    displayName: english ? preset.displayNameEn : preset.displayName,
    role: english ? preset.roleEn : preset.role,
    category: preset.category === "content" ? "writing" : preset.category,
    avatarTone: preset.avatarTone,
    avatarGlyph: preset.avatarGlyph,
    avatarImage: starterPortrait(preset.id),
    description: english ? preset.descriptionEn : preset.description,
    body: preset.body,
    permissionPreset: preset.permissionPreset,
    tools: [...toolsForEmployeePermissionPreset(preset.permissionPreset)],
    thinkingLevel: preset.thinkingLevel,
    knowledgeSources: [],
    memoryEnabled: true,
  };
}

export const useEmployeesStore = create<EmployeesStoreState>((set, get) => ({
  employees: [],
  loaded: false,
  loading: false,
  groupRunStates: {},

  setGroupRunState: (runState) => {
    set((state) => ({
      groupRunStates: {
        ...state.groupRunStates,
        [runState.sessionId]: runState,
      },
    }));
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
    const res = await api.createUserSubagent(input);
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
        await api.createUserSubagent(presetToInput(preset));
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
    const projectPath = app.activeProjectPath ?? undefined;
    const groupConfig = normalizeGroupChatConfig({
      memberIds: params.memberIds,
      avatarImage: params.avatarImage,
      leaderId: params.leaderId ?? params.memberIds[0],
      mode: params.mode ?? "discuss",
      maxRounds: params.maxRounds ?? 4,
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
    await app.refreshSessions();
    await app.selectSession(sessionId);
    return sessionId;
  },

  createStarterTeamGroup: async (team) => {
    const members = await get().ensureStarterEmployees(team.memberPresetIds);
    if (members.length < 2) return null;
    return get().createGroupChat({
      title: team.name,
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
}));
