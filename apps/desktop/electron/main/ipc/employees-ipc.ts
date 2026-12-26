import { groupDecisions } from "../services/group-memory.ts";
import { collectGroupActivity } from "../services/group-activity.ts";
import {
  applyGroupLearning,
  proposeGroupLearning,
  type GroupLearningDeps,
} from "../services/group-learning.ts";
import { basename } from "node:path";
import { dialog, nativeImage, type BrowserWindow } from "electron";
import type { ImageApi, ImageModel } from "@earendil-works/pi-ai";
import {
  ErrorCodes,
  validMessageQuote,
  IPC,
  employeeProfileFromSubagentRecord,
  normalizeGroupChatConfig,
  type AgentPromptAttachment,
  type EmployeeBundleTeamTemplate,
  type EmployeeKnowledgeSource,
  type ProviderPublic,
  type UserSubagentRecord,
} from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";
import type { VendorOAuth } from "../oauth";
import type { StarAiAccount } from "../star-ai-account";
import type { IpcRegistrar } from "./types";
import {
  generateEmployeeAvatar,
  importEmployeeAvatarFromFile,
  type AvatarResizeFn,
  type GenerateEmployeeAvatarInput,
} from "../services/employee-avatar-service";
import {
  getEmployeeMemory,
  indexEmployeeKnowledge,
  readEmployeeKnowledgeFile,
  saveEmployeeMemory,
  searchEmployeeKnowledge,
} from "../services/employee-knowledge-service";
import {
  exportEmployeeBundle,
  prepareEmployeeBundleImport,
  previewEmployeeBundle,
  type AvailableModelDescriptor,
  type ExportableEmployee,
} from "../services/employee-bundle-service";
import type { GroupOrchestrator } from "../services/group-orchestrator";
import { extractGroupFailureDetail, groupActionError, isAbortError } from "../services/group-errors.ts";

import { proposeGoal, type ProposeGoalDeps } from "../services/group-goal.ts";
import { invalidArgument } from "../services/group-session.ts";

export type RegisterEmployeesIpcDeps = {
  registrar: IpcRegistrar;
  getHost: () => HostProcess | null;
  getMainWindow: () => BrowserWindow | null;
  sendToRenderer: (channel: string, payload?: unknown) => void;
  listAvailableModels?: () => Promise<AvailableModelDescriptor[]>;
  groupOrchestrator?: GroupOrchestrator;
  acquireSessionOperation: (sessionId: string) => Promise<() => void>;
  isSessionBusy: (sessionId: string) => boolean;
  completeGroupLearning?: GroupLearningDeps["completeTurn"];
  goalPlanner?: Pick<ProposeGoalDeps, "completeTurn" | "resolveProvider"> & {
    onFailure?: (detail: NonNullable<ReturnType<typeof extractGroupFailureDetail>>) => void;
  };
  onQuit?: (stop: () => void) => void;
  resolveGroupDecisionCandidates?: GroupLearningDeps["resolveDecisionCandidates"];
  resolveGroupLaunch?: GroupLearningDeps["resolveGroupLaunch"];
  starAi?: StarAiAccount;
  resolveAuth?: VendorOAuth["resolveAuth"];
  resolveImageModel?: (
    provider: ProviderPublic,
    modelId: string,
  ) => Promise<ImageModel<ImageApi> | undefined>;
  allowFakeIp?: () => boolean;
};

const resizeAvatarWithNativeImage: AvatarResizeFn = (bytes) => {
  const img = nativeImage.createFromBuffer(Buffer.from(bytes));
  if (img.isEmpty()) return null;
  const size = img.getSize();
  const minSide = Math.min(size.width, size.height);
  const cropped =
    minSide > 0 && size.width !== size.height
      ? img.crop({
          x: Math.floor((size.width - minSide) / 2),
          y: Math.floor((size.height - minSide) / 2),
          width: minSide,
          height: minSide,
        })
      : img;
  const resized =
    minSide > 256
      ? cropped.resize({ width: 256, height: 256, quality: "best" })
      : cropped;
  const png = resized.toPNG();
  if (!png.length) return null;
  return {
    bytes: new Uint8Array(png),
    mimeType: "image/png",
    extension: "png",
  };
};

function requireHost(getHost: () => HostProcess | null): HostProcess {
  const host = getHost();
  if (!host) {
    throw Object.assign(new Error("Host process is unavailable"), {
      errorCode: ErrorCodes.INTERNAL,
    });
  }
  return host;
}

export function registerEmployeesIpc({
  registrar,
  getHost,
  getMainWindow,
  sendToRenderer,
  listAvailableModels,
  groupOrchestrator,
  acquireSessionOperation,
  isSessionBusy,
  completeGroupLearning,
  goalPlanner,
  onQuit,
  resolveGroupDecisionCandidates,
  resolveGroupLaunch,
  starAi,
  resolveAuth,
  resolveImageModel,
  allowFakeIp,
}: RegisterEmployeesIpcDeps): void {
  const { handle } = registrar;

  handle(
    IPC.invoke.employeesPickKnowledgePaths,
    async (opts: { kind?: "file" | "folder" | "both" } = {}) => {
      const win = getMainWindow();
      const kind = opts.kind ?? (process.platform === "darwin" ? "both" : "file");
      const properties: Array<"openFile" | "openDirectory" | "multiSelections"> = [
        "multiSelections",
      ];
      if (kind === "file" || kind === "both") properties.push("openFile");
      if (kind === "folder" || kind === "both") properties.push("openDirectory");
      const dialogOpts: Electron.OpenDialogOptions = { properties };
      const res = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);
      if (res.canceled || !res.filePaths.length) {
        return { canceled: true, sources: [] as EmployeeKnowledgeSource[] };
      }
      const sources: EmployeeKnowledgeSource[] = res.filePaths.map((p) => ({
        path: p,
        label: basename(p) || p,
        alwaysOn: false,
      }));
      return { canceled: false, sources };
    },
  );

  handle(
    IPC.invoke.employeesKnowledgeIndex,
    async (payload: { sources?: Array<EmployeeKnowledgeSource | string> } = {}) => {
      const host = getHost();
      return indexEmployeeKnowledge(payload.sources ?? [], host);
    },
  );

  handle(
    IPC.invoke.employeesKnowledgeSearch,
    async (
      payload: {
        sources?: Array<EmployeeKnowledgeSource | string>;
        query?: string;
        limit?: number;
      } = {},
    ) => {
      const host = getHost();
      return searchEmployeeKnowledge(
        payload.sources ?? [],
        payload.query ?? "",
        { limit: payload.limit },
        host,
      );
    },
  );

  handle(
    IPC.invoke.employeesKnowledgeRead,
    async (
      payload: {
        sources?: Array<EmployeeKnowledgeSource | string>;
        path?: string;
        startLine?: number;
        maxLines?: number;
      } = {},
    ) => {
      if (!payload.path) {
        throw Object.assign(new Error("Knowledge file path is required"), {
          errorCode: ErrorCodes.INVALID_ARGUMENT,
        });
      }
      const host = getHost();
      return readEmployeeKnowledgeFile(
        payload.sources ?? [],
        payload.path,
        { startLine: payload.startLine, maxLines: payload.maxLines },
        host,
      );
    },
  );

  handle(IPC.invoke.employeesMemoryGet, async (employeeId: string) => {
    return getEmployeeMemory(employeeId);
  });

  handle(
    IPC.invoke.employeesMemorySave,
    async (payload: { employeeId: string; content: string }) => {
      return saveEmployeeMemory(payload.employeeId, payload.content ?? "");
    },
  );

  handle(
    IPC.invoke.employeesGenerateAvatar,
    async (payload: GenerateEmployeeAvatarInput = {}) => {
      const host = requireHost(getHost);
      return generateEmployeeAvatar(payload, {
        host,
        starAi,
        resolveAuth,
        resolveImageModel,
        allowFakeIp,
        resizeImage: resizeAvatarWithNativeImage,
      });
    },
  );

  handle(
    IPC.invoke.employeesPickAvatarFile,
    async (payload: { employeeId?: string } = {}) => {
      const win = getMainWindow();
      const dialogOpts: Electron.OpenDialogOptions = {
        properties: ["openFile"],
        filters: [
          { name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] },
        ],
      };
      const res = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);
      if (res.canceled || !res.filePaths.length) {
        return { canceled: true as const };
      }
      const saved = await importEmployeeAvatarFromFile({
        filePath: res.filePaths[0],
        employeeId: payload.employeeId,
        resizeImage: resizeAvatarWithNativeImage,
      });
      return { canceled: false as const, ...saved };
    },
  );

  handle(
    IPC.invoke.sessionUpdateGroupConfig,
    async (payload: { sessionId?: string; groupConfig?: unknown } = {}) => {
      const host = requireHost(getHost);
      const sessionId = String(payload.sessionId ?? "").trim();
      if (!sessionId || !payload.groupConfig || typeof payload.groupConfig !== "object") {
        throw Object.assign(new Error("sessionId and groupConfig are required"), {
          errorCode: ErrorCodes.INVALID_ARGUMENT,
        });
      }
      const normalized = normalizeGroupChatConfig(payload.groupConfig as Record<string, unknown>);
      const res = await host.call<{ ok?: boolean }>("session.updateGroupConfig", {
        sessionId,
        groupConfig: normalized,
      });
      // A stopped run planned under the old roster, order or mode can no longer continue.
      groupOrchestrator?.configChanged(sessionId, normalized);
      sendToRenderer(IPC.event.sessionsChanged, { sessionId, reason: "group-config" });
      return { ok: res?.ok !== false, groupConfig: normalized };
    },
  );

  handle(
    IPC.invoke.sessionUpgradeToGroup,
    async (payload: { sessionId?: string; groupConfig?: Record<string, unknown>; title?: string } = {}) => {
      const sessionId = String(payload.sessionId ?? "").trim();
      if (!sessionId || !payload.groupConfig || typeof payload.groupConfig !== "object") {
        throw Object.assign(new Error("Invalid session upgrade request"), {
          errorCode: ErrorCodes.INVALID_ARGUMENT,
        });
      }
      const release = await acquireSessionOperation(sessionId);
      try {
        if (isSessionBusy(sessionId)) {
          throw Object.assign(new Error("Cannot upgrade a running session"), { errorCode: ErrorCodes.AGENT_BUSY });
        }
        const host = requireHost(getHost);
        const { session: current } = await host.call<{ session?: import("@pi-desktop/shared").SessionSummary }>(
          "session.get", { id: sessionId, messageLimit: 1 },
        );
        if (!current) {
          throw Object.assign(new Error("Session not found"), { errorCode: ErrorCodes.NOT_FOUND });
        }
        if (current.remoteWorkspace || current.source === "remote" || current.sessionKind === "group") {
          throw Object.assign(new Error("Only local direct and employee chats can be upgraded"), {
            errorCode: ErrorCodes.INVALID_ARGUMENT,
          });
        }
        const raw = payload.groupConfig;
        const memberIds = Array.isArray(raw.memberIds)
          ? raw.memberIds.map((id) => String(id).trim()).filter(Boolean) : [];
        if (current.sessionKind === "employee" && current.employeeId && !memberIds.includes(current.employeeId)) {
          memberIds.unshift(current.employeeId);
        }
        const normalized = normalizeGroupChatConfig({
          ...raw, memberIds,
          leaderId: typeof raw.leaderId === "string" && raw.leaderId.trim()
            ? raw.leaderId.trim() : (current.employeeId ?? memberIds[0]),
        });
        if (normalized.memberIds.length < 2) {
          throw Object.assign(new Error("Select at least 2 employees to form a group"), {
            errorCode: ErrorCodes.INVALID_ARGUMENT,
          });
        }
        const title = typeof payload.title === "string" ? payload.title.trim() : undefined;
        const res = await host.call<{ session: import("@pi-desktop/shared").SessionSummary }>(
          "session.updateGroupConfig", { sessionId, groupConfig: normalized, ...(title ? { title } : {}) },
        );
        sendToRenderer(IPC.event.sessionsChanged, { sessionId, reason: "session-upgraded-to-group" });
        return { ok: true, session: res.session, groupConfig: normalized };
      } finally {
        release();
      }
    },
  );

  const planning = new Map<string, AbortController>();
  onQuit?.(() => { for (const controller of planning.values()) controller.abort(); });
  handle(IPC.invoke.groupPlanGoal, async (payload: {
    requestId?: string; goal?: string; projectPath?: string; inputTypes?: ProposeGoalDeps["inputTypes"];
  } = {}) => {
    const { requestId, goal, projectPath, inputTypes } = payload ?? {};
    if (typeof requestId !== "string" || !/^[\w-]{1,80}$/u.test(requestId) || planning.has(requestId) || typeof goal !== "string" ||
        (projectPath !== undefined && (typeof projectPath !== "string" || projectPath.length > 4096 || projectPath.includes("\0")))) {
      throw invalidArgument("Invalid goal request");
    }
    if (!goalPlanner) throw new Error("Goal planning unavailable");
    const controller = new AbortController();
    planning.set(requestId, controller);
    try {
      return await proposeGoal({ ...goalPlanner, host: requireHost(getHost), project: projectPath, inputTypes, signal: controller.signal }, goal);
    } catch (error) {
      if (isAbortError(error)) throw groupActionError(error);
      // The generic IPC wrapper includes error messages and data. Never send
      // raw provider replies, credentials or the goal to the UI or to logs.
      const detail = extractGroupFailureDetail(error);
      const code = detail?.code;
      const errorCode = code && (Object.hasOwn(ErrorCodes, code) || code === "STARAI_LOGIN_REQUIRED" || code === "EMPTY_COMPLETION")
        ? code : ErrorCodes.INTERNAL;
      goalPlanner.onFailure?.({ ...detail, code: errorCode });
      throw Object.assign(new Error("Group goal planning failed"), { errorCode });
    } finally {
      planning.delete(requestId);
    }
  });
  handle(IPC.invoke.groupCancelGoal, async (payload: { requestId?: string } = {}) => {
    if (typeof payload?.requestId !== "string" || !/^[\w-]{1,80}$/u.test(payload.requestId)) throw invalidArgument("Invalid goal request");
    planning.get(payload.requestId)?.abort();
    return { ok: true };
  });

  handle(
    IPC.invoke.groupSend,
    async (
      payload: {
        sessionId?: string;
        text?: string;
        goalPlan?: import("@pi-desktop/shared").GroupGoalPlan;
        mentionedEmployeeIds?: string[];
        attachments?: AgentPromptAttachment[];
        truncateFromMessageId?: string;
      } = {},
    ) => {
      if (!groupOrchestrator) {
        throw Object.assign(new Error("Group orchestrator is unavailable"), {
          errorCode: ErrorCodes.INTERNAL,
        });
      }
      const sessionId = String(payload.sessionId ?? "").trim();
      const text = String(payload.text ?? "").trim();
      if (payload.goalPlan !== undefined && (typeof payload.text !== "string" || !payload.goalPlan)) throw invalidArgument("Invalid goal");
      const attachments = payload.attachments === undefined ? [] : payload.attachments;
      if (!sessionId || !Array.isArray(attachments) || (!text && !attachments.some(item => item?.kind !== "quote")) ||
          attachments.some((item) => item?.kind === "quote" ? !validMessageQuote(item) :
            !item || (item.kind !== "image" && item.kind !== "file") ||
            typeof item.path !== "string" || !item.path.trim() || typeof item.name !== "string" ||
            (item.localReference !== undefined && typeof item.localReference !== "string") ||
            (item.inlinePath !== undefined && typeof item.inlinePath !== "string") ||
            (item.mimeType !== undefined && typeof item.mimeType !== "string") ||
            (item.size !== undefined && (!Number.isSafeInteger(item.size) || item.size < 0)))) {
        throw Object.assign(new Error("Invalid group message or attachments"), {
          errorCode: ErrorCodes.INVALID_ARGUMENT,
        });
      }
      const truncateFromMessageId =
        typeof payload.truncateFromMessageId === "string" && payload.truncateFromMessageId.trim()
          ? payload.truncateFromMessageId.trim()
          : undefined;
      return groupOrchestrator.send({
        sessionId,
        text,
        ...(payload.goalPlan !== undefined ? { goalPlan: payload.goalPlan } : {}),
        attachments,
        mentionedEmployeeIds: Array.isArray(payload.mentionedEmployeeIds)
          ? payload.mentionedEmployeeIds.map((id) => String(id).trim()).filter(Boolean)
          : undefined,
        ...(truncateFromMessageId ? { truncateFromMessageId } : {}),
      }).catch((error: unknown) => { throw groupActionError(error); });
    },
  );

  handle(IPC.invoke.groupDecisions, async (payload: { sessionId?: string } = {}) => {
    const id = payload.sessionId;
    if (typeof id !== "string" || !id.trim() || id.length > 128) {
      throw Object.assign(new Error("Invalid group id"), { errorCode: ErrorCodes.INVALID_ARGUMENT });
    }
    return groupDecisions(requireHost(getHost), id);
  });

  handle(IPC.invoke.groupActivity, async (payload: { sessionId?: string } = {}) => {
    const id = payload.sessionId;
    if (typeof id !== "string" || !id.trim() || id.length > 128) {
      throw Object.assign(new Error("Invalid group id"), { errorCode: ErrorCodes.INVALID_ARGUMENT });
    }
    const live = groupOrchestrator?.liveRunSnapshot(id);
    return collectGroupActivity(getHost(), id, live?.toolState, live?.state);
  });

  handle(IPC.invoke.groupProposeLearning, async (payload: { sessionId?: string } = {}) => {
    const id = payload.sessionId;
    if (typeof id !== "string" || !id.trim() || id.length > 128) {
      throw Object.assign(new Error("Invalid group id"), { errorCode: ErrorCodes.INVALID_ARGUMENT });
    }
    if (!completeGroupLearning || !resolveGroupLaunch) {
      throw Object.assign(new Error("Skill distillation is unavailable"), { errorCode: ErrorCodes.INTERNAL });
    }
    return proposeGroupLearning(
      {
        host: requireHost(getHost),
        sendToRenderer,
        completeTurn: completeGroupLearning,
        resolveDecisionCandidates: resolveGroupDecisionCandidates,
        resolveGroupLaunch,
      },
      { sessionId: id.trim() },
    );
  });

  handle(
    IPC.invoke.groupApplyLearning,
    async (payload: { sessionId?: string; proposal?: import("@pi-desktop/shared").GroupLearningProposal } = {}) => {
      const id = payload.sessionId;
      if (typeof id !== "string" || !id.trim() || id.length > 128 || !payload.proposal) {
        throw Object.assign(new Error("Invalid learning proposal"), { errorCode: ErrorCodes.INVALID_ARGUMENT });
      }
      return applyGroupLearning(
        { host: requireHost(getHost), sendToRenderer },
        { sessionId: id.trim(), proposal: payload.proposal },
      );
    },
  );

  handle(IPC.invoke.groupRegenerate, async (payload: { sessionId?: string; messageId?: string } = {}) => {
    if (!groupOrchestrator) {
      throw Object.assign(new Error("Group orchestrator is unavailable"), { errorCode: ErrorCodes.INTERNAL });
    }
    const sessionId = typeof payload.sessionId === "string" ? payload.sessionId.trim() : "";
    const messageId = typeof payload.messageId === "string" ? payload.messageId.trim() : "";
    if (!sessionId || !messageId || sessionId.length > 128 || messageId.length > 256) {
      throw Object.assign(new Error("Invalid group reply"), { errorCode: ErrorCodes.INVALID_ARGUMENT });
    }
    return groupOrchestrator.regenerate({ sessionId, messageId })
      .catch((error: unknown) => { throw groupActionError(error); });
  });

  handle(IPC.invoke.groupContinue, async (payload: { sessionId?: string } = {}) => {
    if (!groupOrchestrator) {
      throw Object.assign(new Error("Group orchestrator is unavailable"), { errorCode: ErrorCodes.INTERNAL });
    }
    const sessionId = typeof payload.sessionId === "string" ? payload.sessionId.trim() : "";
    if (!sessionId || sessionId.length > 128) {
      throw Object.assign(new Error("Invalid group id"), { errorCode: ErrorCodes.INVALID_ARGUMENT });
    }
    return groupOrchestrator.continue({ sessionId })
      .catch((error: unknown) => { throw groupActionError(error); });
  });

  handle(IPC.invoke.groupStates, async () => ({
    states: groupOrchestrator ? await groupOrchestrator.hydrateFromHost() : [],
  }));

  handle(IPC.invoke.groupStop, async (payload: { sessionId?: string } = {}) => {
    if (!groupOrchestrator) {
      return { ok: true, stopped: false };
    }
    const sessionId = String(payload.sessionId ?? "").trim();
    const stopped = sessionId ? groupOrchestrator.stop(sessionId) : false;
    return { ok: true, stopped };
  });

  handle(
    IPC.invoke.employeesExportBundle,
    async (payload: {
      employeeIds: string[];
      includeKnowledge?: boolean;
      team?: EmployeeBundleTeamTemplate;
      defaultFileName?: string;
      outputPath?: string;
    }) => {
      const host = requireHost(getHost);
      const ids = Array.isArray(payload?.employeeIds)
        ? payload.employeeIds.map((s) => String(s).trim()).filter(Boolean)
        : [];
      if (!ids.length) {
        throw Object.assign(new Error("Select at least one employee to export"), {
          errorCode: ErrorCodes.INVALID_ARGUMENT,
        });
      }

      const employees: ExportableEmployee[] = [];
      for (const id of ids) {
        const res = await host.call<{ subagent?: UserSubagentRecord | null; body?: string }>(
          "agents.read",
          { id },
        );
        if (!res?.subagent) continue;
        employees.push({
          profile: employeeProfileFromSubagentRecord(res.subagent),
          body: res.body ?? "",
        });
      }
      if (!employees.length) {
        throw Object.assign(new Error("No matching employees found to export"), {
          errorCode: ErrorCodes.NOT_FOUND,
        });
      }

      let outputPath = payload.outputPath?.trim();
      if (!outputPath) {
        const win = getMainWindow();
        const fallbackName =
          payload.defaultFileName?.trim() ||
          (payload.team?.name
            ? `${payload.team.name}.starai-team.zip`
            : `${employees[0].profile.id}.starai-team.zip`);
        const saveOpts: Electron.SaveDialogOptions = {
          defaultPath: fallbackName,
          filters: [{ name: "StarAI Team Bundle", extensions: ["zip"] }],
        };
        const chosen = win
          ? await dialog.showSaveDialog(win, saveOpts)
          : await dialog.showSaveDialog(saveOpts);
        if (chosen.canceled || !chosen.filePath) {
          return { canceled: true };
        }
        outputPath = chosen.filePath.endsWith(".zip")
          ? chosen.filePath
          : `${chosen.filePath}.starai-team.zip`;
      }

      const exported = await exportEmployeeBundle({
        employees,
        team: payload.team,
        includeKnowledge: payload.includeKnowledge === true,
        outputPath,
      });
      return { canceled: false, ...exported };
    },
  );

  handle(
    IPC.invoke.employeesPreviewImportBundle,
    async (payload: { filePath?: string } = {}) => {
      const host = requireHost(getHost);
      let filePath = payload.filePath?.trim();
      if (!filePath) {
        const win = getMainWindow();
        const openOpts: Electron.OpenDialogOptions = {
          properties: ["openFile"],
          filters: [{ name: "StarAI Team Bundle", extensions: ["zip"] }],
        };
        const chosen = win
          ? await dialog.showOpenDialog(win, openOpts)
          : await dialog.showOpenDialog(openOpts);
        if (chosen.canceled || !chosen.filePaths.length) {
          return { canceled: true };
        }
        filePath = chosen.filePaths[0];
      }

      const listed = await host.call<{ subagents?: UserSubagentRecord[] }>("agents.list");
      const existingIds = (listed?.subagents ?? []).map((s) => s.id);
      const preview = await previewEmployeeBundle(filePath, existingIds);
      return { canceled: false, filePath, preview };
    },
  );

  handle(
    IPC.invoke.employeesConfirmImportBundle,
    async (payload: {
      filePath: string;
      approvedElevatedIds?: string[];
      conflictStrategy?: "rename" | "overwrite";
      modelOverrides?: Record<string, string | undefined>;
      createGroup?: boolean;
    }) => {
      const host = requireHost(getHost);
      if (!payload?.filePath?.trim()) {
        throw Object.assign(new Error("Bundle filePath is required"), {
          errorCode: ErrorCodes.INVALID_ARGUMENT,
        });
      }

      const listed = await host.call<{ subagents?: UserSubagentRecord[] }>("agents.list");
      const existingEmployeeIds = (listed?.subagents ?? []).map((s) => s.id);
      const availableModels = listAvailableModels ? await listAvailableModels() : undefined;

      const { preview, planned, idMap } = await prepareEmployeeBundleImport(payload.filePath, {
        approvedElevatedIds: payload.approvedElevatedIds,
        conflictStrategy: payload.conflictStrategy ?? "rename",
        existingEmployeeIds,
        modelOverrides: payload.modelOverrides,
        availableModels,
      });

      const imported: UserSubagentRecord[] = [];
      for (const item of planned) {
        if (item.overwrite) {
          const { id: _id, ...subagent } = item.input;
          const res = await host.call<{ subagent: UserSubagentRecord }>("agents.update", {
            id: item.targetId,
            subagent,
          });
          if (res?.subagent) imported.push(res.subagent);
        } else {
          const res = await host.call<{ subagent: UserSubagentRecord }>("agents.create", {
            subagent: item.input,
          });
          if (res?.subagent) imported.push(res.subagent);
        }
      }

      sendToRenderer(IPC.event.pluginChanged, { reason: "subagent" });

      let createdGroupSessionId: string | undefined;
      if (payload.createGroup && preview.manifest.team) {
        const mappedMembers = preview.manifest.team.memberIds
          .map((id) => idMap[id] ?? id)
          .filter(Boolean);
        if (mappedMembers.length >= 2) {
          const groupConfig = normalizeGroupChatConfig({
            memberIds: mappedMembers,
            leaderId: preview.manifest.team.leaderId
              ? idMap[preview.manifest.team.leaderId] ?? preview.manifest.team.leaderId
              : mappedMembers[0],
            mode: preview.manifest.team.mode,
            maxRounds: preview.manifest.team.maxRounds,
            topic: preview.manifest.team.topic,
          });
          const created = await host.call<{ session?: { id?: string } }>("session.create", {
            title: preview.manifest.team.name,
            mode: "agent",
            sessionKind: "group",
            groupConfig,
          });
          createdGroupSessionId = created?.session?.id;
          sendToRenderer(IPC.event.sessionsChanged, { reason: "group-import" });
        }
      }

      return {
        imported,
        idMap,
        downgradedIds: planned.filter((p) => p.downgradedPermission).map((p) => p.targetId),
        createdGroupSessionId,
      };
    },
  );
}
