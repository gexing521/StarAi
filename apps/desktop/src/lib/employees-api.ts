import {
  IPC,
  type AgentPromptAttachment,
  type EmployeeAvatarStyle,
  type EmployeeBundleImportPreview,
  type EmployeeBundleTeamTemplate,
  type EmployeeKnowledgeSource,
  type GroupChatConfig,
  type GroupGoalInputType,
  type GroupGoalPlan,
  type GroupKnowledgeCitation,
  type GroupRunState,
  type Result,
  type UserSubagentRecord,
} from "@pi-desktop/shared";

async function invokeResult<T>(channel: string, ...args: unknown[]): Promise<T> {
  if (!window.piDesktop?.invoke) {
    throw new Error("Desktop IPC bridge is unavailable");
  }
  const result = (await window.piDesktop.invoke(channel, ...args)) as Result<T>;
  if (!result || typeof result !== "object" || !("ok" in result)) {
    return result as T;
  }
  if (!result.ok) {
    throw Object.assign(new Error(result.error?.message || "IPC error"), {
      errorCode: result.error?.code,
      retriable: result.error?.retriable,
      details: result.error?.details,
    });
  }
  return result.data;
}

export type EmployeeKnowledgeIndexResult = {
  entries: Array<{
    path: string;
    label: string;
    sizeBytes: number;
    extension: string;
    root: string;
  }>;
  totalBytes: number;
  missingRoots: string[];
};

export type EmployeeKnowledgeSearchResult = {
  hits: Array<{ path: string; label: string; line: number; excerpt: string }>;
  citations: GroupKnowledgeCitation[];
};

export type EmployeeMemoryRecord = {
  employeeId: string;
  path: string;
  content: string;
  updatedAt?: string;
};

export type GeneratedEmployeeAvatarResult = {
  avatarImage: string;
  dataUrl: string;
  modelId: string;
  providerId: string;
  prompt: string;
};

export type PickEmployeeAvatarResult =
  | { canceled: true }
  | { canceled: false; avatarImage: string; dataUrl: string };

export type ExportBundleResult =
  | { canceled: true }
  | {
      canceled: false;
      outputPath: string;
      employeeCount: number;
      knowledgeFileCount: number;
      totalBytes: number;
      skippedFiles: string[];
    };

export type PreviewImportBundleResult =
  | { canceled: true }
  | {
      canceled: false;
      filePath: string;
      preview: EmployeeBundleImportPreview;
    };

export type ConfirmImportBundleResult = {
  imported: UserSubagentRecord[];
  idMap: Record<string, string>;
  downgradedIds: string[];
  createdGroupSessionId?: string;
};

export const employeesApi = {
  pickKnowledgePaths: (kind: "file" | "folder" | "both" = "both") =>
    invokeResult<{ canceled: boolean; sources: EmployeeKnowledgeSource[] }>(
      IPC.invoke.employeesPickKnowledgePaths,
      { kind },
    ),

  indexEmployeeKnowledge: (sources: Array<EmployeeKnowledgeSource | string>) =>
    invokeResult<EmployeeKnowledgeIndexResult>(IPC.invoke.employeesKnowledgeIndex, {
      sources,
    }),

  searchEmployeeKnowledge: (
    sources: Array<EmployeeKnowledgeSource | string>,
    query: string,
    limit?: number,
  ) =>
    invokeResult<EmployeeKnowledgeSearchResult>(IPC.invoke.employeesKnowledgeSearch, {
      sources,
      query,
      limit,
    }),

  readEmployeeKnowledge: (
    sources: Array<EmployeeKnowledgeSource | string>,
    path: string,
    opts?: { startLine?: number; maxLines?: number },
  ) =>
    invokeResult<{
      file: {
        path: string;
        label: string;
        content: string;
        truncated: boolean;
        startLine: number;
        endLine: number;
      };
      citation: GroupKnowledgeCitation;
    }>(IPC.invoke.employeesKnowledgeRead, {
      sources,
      path,
      ...opts,
    }),

  getEmployeeMemory: (employeeId: string) =>
    invokeResult<EmployeeMemoryRecord>(IPC.invoke.employeesMemoryGet, employeeId),

  saveEmployeeMemory: (employeeId: string, content: string) =>
    invokeResult<EmployeeMemoryRecord>(IPC.invoke.employeesMemorySave, {
      employeeId,
      content,
    }),

  generateEmployeeAvatar: (payload: {
    groupTitle?: string;
    employeeId?: string;
    displayName?: string;
    role?: string;
    description?: string;
    prompt?: string;
    style?: EmployeeAvatarStyle;
  }) =>
    invokeResult<GeneratedEmployeeAvatarResult>(
      IPC.invoke.employeesGenerateAvatar,
      payload,
    ),

  pickEmployeeAvatarFile: (employeeId?: string) =>
    invokeResult<PickEmployeeAvatarResult>(IPC.invoke.employeesPickAvatarFile, {
      ...(employeeId ? { employeeId } : {}),
    }),

  exportEmployeeBundle: (payload: {
    employeeIds: string[];
    includeKnowledge?: boolean;
    team?: EmployeeBundleTeamTemplate;
    defaultFileName?: string;
    outputPath?: string;
  }) => invokeResult<ExportBundleResult>(IPC.invoke.employeesExportBundle, payload),

  previewImportEmployeeBundle: (filePath?: string) =>
    invokeResult<PreviewImportBundleResult>(IPC.invoke.employeesPreviewImportBundle, {
      ...(filePath ? { filePath } : {}),
    }),

  confirmImportEmployeeBundle: (payload: {
    filePath: string;
    approvedElevatedIds?: string[];
    conflictStrategy?: "rename" | "overwrite";
    modelOverrides?: Record<string, string | undefined>;
    createGroup?: boolean;
  }) =>
    invokeResult<ConfirmImportBundleResult>(
      IPC.invoke.employeesConfirmImportBundle,
      payload,
    ),

  updateSessionGroupConfig: (sessionId: string, groupConfig: GroupChatConfig) =>
    invokeResult<{ ok: boolean; groupConfig: GroupChatConfig }>(
      IPC.invoke.sessionUpdateGroupConfig,
      { sessionId, groupConfig },
    ),

  upgradeSessionToGroup: (sessionId: string, groupConfig: GroupChatConfig, title?: string) =>
    invokeResult<{ ok: boolean; session?: import("@pi-desktop/shared").SessionSummary; groupConfig: GroupChatConfig }>(
      IPC.invoke.sessionUpgradeToGroup,
      { sessionId, groupConfig, ...(title ? { title } : {}) },
    ),

  groupDecisions: (sessionId: string) =>
    invokeResult<import("@pi-desktop/shared").GroupDecision[]>(IPC.invoke.groupDecisions, { sessionId }),

  groupActivity: (sessionId: string) =>
    invokeResult<import("@pi-desktop/shared").GroupActivitySnapshot>(IPC.invoke.groupActivity, { sessionId }),

  proposeGroupLearning: (sessionId: string) =>
    invokeResult<import("@pi-desktop/shared").GroupLearningProposeResult>(
      IPC.invoke.groupProposeLearning,
      { sessionId },
    ),

  applyGroupLearning: (
    sessionId: string,
    proposal: import("@pi-desktop/shared").GroupLearningProposal,
  ) =>
    invokeResult<import("@pi-desktop/shared").GroupLearningApplyResult>(
      IPC.invoke.groupApplyLearning,
      { sessionId, proposal },
    ),

  planGroupGoal: (payload: { goal: string; projectPath?: string; requestId: string; inputTypes?: GroupGoalInputType[] }) =>
    invokeResult<{ plan: GroupGoalPlan; eligibleIds: string[]; ownerIdsByTask?: string[][] }>(IPC.invoke.groupPlanGoal, payload),

  cancelGroupGoal: (requestId: string) =>
    invokeResult<{ ok: true }>(IPC.invoke.groupCancelGoal, { requestId }),

  sendGroupMessage: (payload: {
    sessionId: string;
    text: string;
    goalPlan?: GroupGoalPlan;
    mentionedEmployeeIds?: string[];
    truncateFromMessageId?: string;
    attachments?: AgentPromptAttachment[];
  }) =>
    invokeResult<{ ok: boolean; runId: string; userMessageId: string }>(
      IPC.invoke.groupSend,
      payload,
    ),

  regenerateGroupReply: (sessionId: string, messageId: string) =>
    invokeResult<{ ok: boolean; runId: string }>(IPC.invoke.groupRegenerate, { sessionId, messageId }),

  continueGroupRun: (sessionId: string) =>
    invokeResult<{ ok: boolean; runId: string }>(IPC.invoke.groupContinue, { sessionId }),

  /** Runs still replying and settled runs that can continue, for a renderer that just loaded. */
  groupRunStates: () => invokeResult<{ states: GroupRunState[] }>(IPC.invoke.groupStates, {}),

  stopGroupRun: (sessionId: string) =>
    invokeResult<{ ok: boolean; stopped: boolean }>(IPC.invoke.groupStop, {
      sessionId,
    }),

  onGroupStateChanged: (listener: (state: GroupRunState) => void) => {
    if (!window.piDesktop?.on) return () => undefined;
    return window.piDesktop.on(IPC.event.groupStateChanged, (payload) =>
      listener(payload as GroupRunState),
    );
  },
};
