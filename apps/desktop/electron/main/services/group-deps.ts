import type { Context } from "@earendil-works/pi-ai";
import type { GroupDynamicToolSpec, GroupProtocolSignals, RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import type {
  AgentEventEnvelope, AgentPromptAttachment, CommandShellOption, EmployeeProfile, GroupGoalPlan, GroupRunState, SessionDetail, ThinkingLevel, UiMessage,
} from "@pi-desktop/shared";
import type { KnowledgeHostClient } from "./employee-knowledge-service.ts";
import type { GroupSkillCatalogEntry } from "./group-tool-bridge.ts";
import type { GroupToolDeps, GroupToolRun } from "./group-tools.ts";

export type GroupRoutine = {
  isCurrent: () => boolean;
  onFinished: (status: "completed" | "aborted" | "error") => void;
};

export type GroupSendInput = {
  sessionId: string;
  text: string;
  goalPlan?: GroupGoalPlan;
  attachments?: AgentPromptAttachment[];
  mentionedEmployeeIds?: string[];
  truncateFromMessageId?: string;
  /** Internal only: renderer messages cannot claim a scheduled run. */
  routine?: GroupRoutine;
};

export type GroupStopReason = "stop" | "send" | "truncate";

export type ActiveGroupRun = {
  runId: string;
  seq: number;
  controller: AbortController;
  state: GroupRunState;
  tools: GroupToolRun;
  /** Resolves once every speaker of this run has settled its persistence. */
  settled?: Promise<void>;
  /** Keep a stopped speaker's partial text, unless a revision replaces the turn. */
  keepPartial: boolean;
  stopReason?: GroupStopReason;
  /** Absent only for an isolated rewrite, which must never continue the group. */
  request?: { id: string; mentionedEmployeeIds: readonly string[]; configKey: string };
  onFinished?: GroupRoutine["onFinished"];
};

export type GroupCompletionRetryInfo = {
  attempt: number;
  maxAttempts: number;
  code?: string;
  delayMs: number;
};

export type GroupCompletionFn = (
  provider: RuntimeProviderConfig,
  context: Context,
  thinkingLevel: ThinkingLevel,
  options?: {
    signal?: AbortSignal;
    maxOutputTokens?: number;
    jsonObject?: boolean;
    maxTransientRetries?: number;
    maxRateLimitRetries?: number;
    sessionId?: string;
    onText?: (text: string) => void;
    onThinking?: (summary: string) => void;
    onUsage?: (usage: NonNullable<UiMessage["usage"]>) => void;
    onRetry?: (info: { error: { code: string }; phase: "request" | "stream"; attempt: number; delayMs: number }) => void;
    onTransportRebuild?: () => void;
  },
) => Promise<{ text: string; usage?: UiMessage["usage"]; protocolSignals?: GroupProtocolSignals }>;

export type ResolvedGroupLaunch = {
  provider: RuntimeProviderConfig;
  providerId: string;
  modelId: string;
  thinkingLevel: ThinkingLevel;
  commandShell?: Pick<CommandShellOption, "id" | "dialect">;
  pluginTools?: GroupDynamicToolSpec[];
  pluginSkills?: GroupSkillCatalogEntry[];
  computerUseEnabled?: boolean;
};

export type GroupDecisionPin = { providerId: string; modelId: string };

/** External boundaries shared by the scheduler, tool-free supervisor and employee turns. */
export type GroupOrchestratorDeps = GroupToolDeps & {
  dataDir: string;
  getHost: () => KnowledgeHostClient | null;
  emitAgentEvent: (envelope: AgentEventEnvelope) => void;
  emitGroupState: (state: GroupRunState) => void;
  emitSessionsChanged?: (payload: { sessionId: string; reason: string }) => void;
  recordDecision?: (sessionId: string, data: {
    round: number; phase: "brief" | "stage" | "board" | "interruption";
    result: "done" | "wait" | "continue" | "recover" | "plan" | "blocked" | "fallback" | "unavailable" | "cancelled";
    issue?: "format" | "recipient" | "schema" | "incomplete" | "unsubstantiatedWait" | "provider" | "timeout";
    correction?: boolean;
    attempt?: number;
    validationCode?: string;
    field?: string;
    taskCount?: number;
    returnAssignment?: boolean;
    /** Decision context only. Never log names, message text or raw provider output. */
    hasPriorGoal: boolean;
    candidateCount: number;
    reviewerCount: number;
    waitEligible: boolean;
  }) => void;
  resolveDecisionPin?: (sessionProviderId?: string) => Promise<GroupDecisionPin | undefined>;
  /** Ordered fallback decision pins (tried after primary Flash pin fails or is unavailable). */
  resolveDecisionCandidates?: (sessionProviderId?: string, leaderPin?: GroupDecisionPin) => Promise<GroupDecisionPin[]>;
  onTransportRebuild?: () => void;
  resolveEmployeeLaunch: (params: {
    sessionId: string;
    session: SessionDetail;
    employee?: EmployeeProfile;
    overridePin?: GroupDecisionPin | null;
    overrideThinking?: ThinkingLevel;
  }) => Promise<ResolvedGroupLaunch>;
  completeTurn: GroupCompletionFn;
  memoryBaseDir?: string;
  /** Optional override for transient retry backoff delays in ms (for deterministic tests). */
  retryDelaysMs?: readonly number[];
};
