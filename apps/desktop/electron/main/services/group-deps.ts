import type { Context } from "@earendil-works/pi-ai";
import type { RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import type {
  AgentEventEnvelope, CommandShellOption, EmployeeProfile, GroupRunState, SessionDetail, ThinkingLevel, UiMessage,
} from "@pi-desktop/shared";
import type { KnowledgeHostClient } from "./employee-knowledge-service.ts";
import type { GroupToolDeps } from "./group-tools.ts";

export type GroupCompletionFn = (
  provider: RuntimeProviderConfig,
  context: Context,
  thinkingLevel: ThinkingLevel,
  options?: {
    signal?: AbortSignal;
    maxOutputTokens?: number;
    sessionId?: string;
    onText?: (text: string) => void;
    onThinking?: (summary: string) => void;
    onUsage?: (usage: NonNullable<UiMessage["usage"]>) => void;
  },
) => Promise<{ text: string; usage?: UiMessage["usage"] }>;

export type ResolvedGroupLaunch = {
  provider: RuntimeProviderConfig;
  providerId: string;
  modelId: string;
  thinkingLevel: ThinkingLevel;
  commandShell?: Pick<CommandShellOption, "id" | "dialect">;
};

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
    issue?: "format" | "recipient" | "schema" | "incomplete" | "provider" | "timeout";
    correction?: boolean;
  }) => void;
  resolveDecisionPin?: (sessionProviderId?: string) => Promise<{ providerId: string; modelId: string } | undefined>;
  resolveEmployeeLaunch: (params: {
    sessionId: string;
    session: SessionDetail;
    employee?: EmployeeProfile;
    overridePin?: { providerId: string; modelId: string } | null;
    overrideThinking?: ThinkingLevel;
  }) => Promise<ResolvedGroupLaunch>;
  completeTurn: GroupCompletionFn;
  memoryBaseDir?: string;
  /** Optional override for transient retry backoff delays in ms (for deterministic tests). */
  retryDelaysMs?: readonly number[];
};
