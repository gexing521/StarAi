import { join } from "node:path";
import { dialog, shell, type BrowserWindow, type IpcMain, type IpcMainInvokeEvent } from "electron";
import { err, ErrorCodes, IPC, ok, type LifecycleDialogChoice, type Result } from "@pi-desktop/shared";
import type { AgentHostBridge } from "../agent-host-bridge";
import { groupEmployeeOverrides } from "../runtime/session-employee";
import { loadGoalProvider } from "../runtime/one-shot-provider.ts";
import { groupDecisionRoute, groupDecisionRoutes } from "../../../common/employee-routing";
import type { AgentSidecar } from "../agent-sidecar";
import type { HostProcess } from "../host-process";
import { ROUTE_LOCAL, type BackendRouter } from "../remote/backend-router";
import { assertTaskAdmission } from "../star-ai-task-admission.ts";
import { registerAgentExtensionIpc } from "../agent-extensions-ipc";
import { readNpmPath, writeNpmPath } from "../npm-preferences";
import { canvasMcp } from "../infinite-canvas-mcp";
import { registerAgentIpc } from "./agent-ipc";
import { registerAppIpc } from "./app-ipc";
import { registerDiagnosticsIpc } from "./diagnostics-ipc";
import { registerStartupAnimationIpc } from "./startup-animation-ipc";
import { registerMarketIpc } from "./market-ipc";
import { registerMcpIpc } from "./mcp-ipc";
import type { McpOAuthManager } from "../mcp-oauth";
import { searchMcpMarket } from "../mcp-registry-catalog";
import { registerNotificationIpc } from "./notification-ipc";
import { registerPluginIpc } from "./plugin-ipc";
import { registerPluginUiIpc } from "./plugin-ui-ipc";
import { registerPluginLauncherIpc } from "./plugin-launcher-ipc";
import { registerComputerIpc } from "./computer-ipc";
import { registerJevIpc } from "./jev-ipc";
import { registerModesIpc } from "./modes-ipc";
import type { ModeServices } from "../runtime/mode-services";
import { enabledModeSkills } from "../runtime/mode-skills";
import { registerProviderIpc } from "./provider-ipc";
import { registerStarAiIpc } from "./star-ai-ipc";
import type { StarAiAccount } from "../star-ai-account";
import { registerScheduledIpc } from "./scheduled-ipc";
import { createGroupRoutineDispatcher } from "../runtime/scheduled-group";
import { registerSessionIpc } from "./session-ipc";
import { registerSettingsIpc } from "./settings-ipc";
import { registerStorageIpc } from "../storage/ipc";
import { registerConfigSyncIpc } from "./config-sync-ipc";
import { registerBackgroundTasksIpc } from "./background-tasks-ipc";
import { registerSkillsIpc } from "./skills-ipc";
import { registerEmployeesIpc } from "./employees-ipc";
import { relaxedNetworkPolicyEnabled } from "../endpoint-policy";
import { completeOneShot, rebuildNodeNetworkTransport, type RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import { GroupOrchestrator } from "../services/group-orchestrator";
import { registerAgentImportIpc } from "./agent-import-ipc";
import { registerRemoteHostIpc } from "./remote-host-ipc";
import { fetchSkillMarketDocument, searchSkillMarket } from "../skill-market-catalog";
import { registerWindowIpc } from "./window-ipc";
import { registerWorktreeIpc } from "./worktree-ipc";
import { createComposerTemplateLoader, registerWorkspaceIpc } from "./workspace-ipc";
import { registerComposerIpc } from "./composer-ipc";
import { registerSpeechIpc } from "./speech-ipc";
import { registerVoiceIpc } from "./voice-ipc";
import { registerLiveVoiceIpc } from "./live-voice-ipc";
import type { LiveCallService } from "../live-voice/call-service";
import type { ComposerSuggestionAnswer } from "../services/composer-suggestion";
import type { LiveVoiceWidget } from "../live-voice/widget-window";
import type { IpcRegistrar } from "./types";
import type { createTraySessions } from "../tray-sessions";
import type { createTaskbarUnreadBadge } from "../taskbar-unread-badge";
import { onConfirmedQuit } from "../bootstrap/confirmed-quit";

export type RegisterIpcDependencies = {
  starAi?: StarAiAccount;
  isQuitting: () => boolean;
  ipcMain: IpcMain;
  getMainWindow: () => BrowserWindow | null;
  getHost: () => HostProcess | null;
  /** Push the live computer-use grant to the renderer's indicator. */
  publishComputerGrant: (grant: import("@pi-desktop/shared").ComputerGrantView | null) => void;
  respondComputerConsent?: (
    requestId: string,
    decision: import("@pi-desktop/shared").ComputerConsentDecision,
  ) => boolean;
  onComputerPermissionState?: (granted: boolean) => void;
  traySessions: ReturnType<typeof createTraySessions>;
  taskbarUnreadBadge: ReturnType<typeof createTaskbarUnreadBadge>;
  getSidecar: () => AgentSidecar | null;
  activeToolCalls: Map<string, { toolName: string; args: unknown; agentName?: string; createdAt: string; turnId?: string }>;
  activeToolCallKey: (sessionId: string, toolCallId: string) => string;
  getAgentHostBridge: () => AgentHostBridge | null;
  /**
   * Resolves the remote backend router once it exists. Renderer IPC calls whose
   * session is owned by a paired remote host are forwarded through it; every
   * other call — including all internal invokes — runs the local handler
   * unchanged. Null until the router is wired (and in tests).
   */
  getBackendRouter?: () => BackendRouter | null;
  getNotificationViewingSessionId: () => string | null;
  setNotificationViewingSessionId: (sessionId: string | null) => void;
  /** The session on screen, as the shell reported it (plugin `session:activated`). */
  setActivePluginSession: (
    next: { sessionId: string; projectPath: string | null } | null,
  ) => void;
  /** The shell's answer to a composer suggestion it was offered (ADR 0333). */
  settleComposerSuggestion: (answer: ComposerSuggestionAnswer) => boolean;
  activeUserSubagentDocuments: (...args: any[]) => Promise<any>;
  disabledBuiltinSubagents: () => Promise<string[]>;
  disabledBuiltinSkills: () => Promise<string[]>;
  /** Host activation plus the inline-visualization switch, for runtime consumers. */
  runtimeDisabledBuiltinSkills: () => Promise<string[]>;
  completionNoticeTurns: Set<string>;
  /** Mode definition catalog and staged run coordination (ADR mode-definitions). */
  modeServices: ModeServices;
  liveCallService?: LiveCallService;
  liveVoiceWidget?: LiveVoiceWidget;
  restartForStorage: () => void;
  mcpOAuth?: McpOAuthManager;
  markLifecycleDialogRendererReady: (window: BrowserWindow) => boolean;
  respondLifecycleDialog: (senderWindowId: number, requestId: unknown, choice: LifecycleDialogChoice) => boolean;
  [name: string]: any;
};

function wrap<T>(fn: () => Promise<T>): Promise<Result<T>> {
  return fn()
    .then((data) => ok(data))
    .catch((e: any) =>
      err(
        e?.data?.errorCode || e?.errorCode || ErrorCodes.INTERNAL,
        e instanceof Error ? e.message : String(e),
        { retriable: e?.data?.retriable === true, details: e?.data },
      ),
    );
}

export function registerIpcHandlers(dependencies: RegisterIpcDependencies) {
  const {
    ipcMain,
    getMainWindow,
    getHost,
    publishComputerGrant,
    respondComputerConsent,
    onComputerPermissionState,
    getSidecar,
    getAgentHostBridge,
    getBackendRouter,
    getNotificationViewingSessionId,
    setNotificationViewingSessionId,
    setActivePluginSession,
    settleComposerSuggestion,
    getPluginLauncherWindow,
    togglePluginLauncher,
    openPluginMarket,
    safeOpenExternal,
    updater,
    dataDir,
    activeTurns,
    completionNoticeTurns,
    isTurnDispatchable,
    sessionProjects,
    persistenceOutbox,
    logger,
    plugins,
    localApps,
    speech,
    sessionCapabilityContext,
    enrichSession,
    acquireSessionOperation,
    beginTranscriptRewrite,
    forgetTranscriptRewriteHistory,
    recordTurnStart,
    stripWinLongPrefix,
    normalizeSettings,
    validateSettingsWrite,
    testNetworkProxy,
    applyNetworkProxyFromAppSettings,
    currentNetworkProxy,
    applyApplicationMenuSettings,
    applyDeveloperMode,
    applyPreventScreenSleep,
    applyKeepAwakeWhileRunning,
    resolveEffectiveCommandShell,
    modelsDevCatalog,
    vendorOAuth,
    enrichProvider,
    listRuntimeProviders,
    enrichProviderList,
    bindingForModel,
    agentExtensions,
    activeUserSkills,
    activeUserSubagentDocuments,
    disabledBuiltinSubagents,
    disabledBuiltinSkills,
    runtimeDisabledBuiltinSkills,
    pluginActiveInProject,
    getWorkPanelReservationWidth,
    setWorkPanelReservationWidth,
    setWorkPanelReservation,
    getWorkPanelChatWidthSetter,
    applyCloseBehavior,
    getCloseBehavior,
    isMacosWindowTranslucent,
    markMenuRendererReady,
    markLifecycleDialogRendererReady,
    respondLifecycleDialog,
    traySessions,
    taskbarUnreadBadge,
    executeNativeMenuAction,
    scheduledRunsBySession,
    isDevelopmentBuild,
    browserHost,
    clipboardHistory,
    recordPastedClipboardFiles,
    currentWorkspacePath,
    setCurrentWorkspacePath,
    withGitBranch,
    activeTurnUsages,
    approvedExecutionIdsBySession,
    claimedExecutionSessions,
    resolveAgentRuntimeLaunch,
    finishTurn,
    lockAbortReason,
    finishApprovedExecution,
    dispatchApprovedPlan,
    dispatchExecutionForProposal,
    emitAgentEvent,
    userMcp,
    mcpOAuth,
    refreshUserMcp,
    describeError,
    pluginViews,
    pluginScopes,
    rememberPluginScopes,
    pluginPanels,
    getUpdaterLocale,
    getPluginPanelTheme,
    isDeveloperMode,
    sendToRenderer,
    voiceService,
    liveCallService,
    liveVoiceWidget,
  } = dependencies;


  const ipcHandlers = new Map<string, (...args: any[]) => Promise<any>>();
  const handle = (channel: string, fn: (...args: any[]) => Promise<any>) => {
    const handler = async (...args: any[]) => {
      assertTaskAdmission(channel);
      const result = await fn(...args);
      traySessions.observeInvoke(channel);
      taskbarUnreadBadge.observeInvoke(channel);
      return result;
    };
    ipcHandlers.set(channel, handler);
    // The interception seam for remote-host routing: a renderer call whose
    // session is owned by a paired remote host is served over RACP-WS; every
    // other call (and every internal invoke, which never reaches this wrapper)
    // runs the existing local handler byte-for-byte unchanged.
    ipcMain.handle(channel, async (_event, ...args) =>
      wrap(async () => {
        assertTaskAdmission(channel);
        const router = getBackendRouter?.();
        if (router) {
          const outcome = await router.route(channel, args);
          if (outcome !== ROUTE_LOCAL) return outcome.value;
        }
        return handler(...args);
      }),
    );
  };
  const handleWithEvent = (
    channel: string,
    fn: (event: IpcMainInvokeEvent, ...args: any[]) => Promise<any>,
  ) => {
    ipcMain.handle(channel, async (event, ...args) =>
      wrap(async () => {
        assertTaskAdmission(channel);
        return fn(event, ...args);
      }),
    );
  };
  const assertMainWindowSender = (event: IpcMainInvokeEvent): void => {
    if (event.sender.id !== getMainWindow()?.webContents.id) {
      throw Object.assign(new Error("renderer is not the main window"), {
        errorCode: "PERMISSION_DENIED",
      });
    }
  };

  const optionalWorkspaceRoot = async (): Promise<string | null> => {
    const currentHost = getHost();
    if (!currentHost) return null;
    try {
      const result = (await currentHost.call("workspace.get")) as {
        workspace: { path?: string } | null;
      };
      return result.workspace?.path ?? null;
    } catch {
      return null;
    }
  };

  const registrar: IpcRegistrar = {
    ipcMain,
    handle,
    handleWithEvent,
    assertMainWindowSender,
  };

  if (dependencies.starAi) registerStarAiIpc(registrar, dependencies.starAi, getHost);

  registerAppIpc({
    registrar,
    getHost,
    getPluginLauncherWindow,
    togglePluginLauncher,
    safeOpenExternal,
    updater,
  });
  registerStorageIpc({ registrar, getMainWindow, restart: dependencies.restartForStorage });
  registerNotificationIpc({
    registrar,
    getHost,
    getMainWindow,
    getViewingSessionId: getNotificationViewingSessionId,
    setViewingSessionId: setNotificationViewingSessionId,
    sendToRenderer,
  });
  registerSessionIpc({
    registrar,
    getHost,
    getSidecar,
    dataDir,
    activeTurns,
    sessionProjects,
    persistenceOutbox,
    logger,
    plugins,
    sessionCapabilityContext,
    enrichSession,
    acquireSessionOperation,
    beginTranscriptRewrite,
    forgetTranscriptRewriteHistory,
    stripWinLongPrefix,
    modeCatalog: dependencies.modeServices.catalog,
  });
  registerSettingsIpc({
    registrar,
    sendToRenderer,
    getHost,
    getSidecar,
    dataDir,
    normalizeSettings,
    validateSettingsWrite,
    testNetworkProxy,
    applyNetworkProxyFromAppSettings,
    currentNetworkProxy,
    applyApplicationMenuSettings,
    applyDeveloperMode,
    applyPreventScreenSleep,
    applyKeepAwakeWhileRunning,
    applyUpdatePreference: (preference) => updater.setPreference(preference),
    resolveEffectiveCommandShell,
    liveCallService,
  });
  registerConfigSyncIpc({
    registrar,
    getHost,
    sendToRenderer,
  });
  registerBackgroundTasksIpc({
    registrar,
    getHost,
  });
  registerProviderIpc({
    registrar,
    getHost,
    modelsDevCatalog,
    vendorOAuth,
    logger,
    enrichProvider,
    listRuntimeProviders,
    enrichProviderList,
    bindingForModel,
    onProviderInvalidated: (providerId) => liveCallService?.invalidateProvider(providerId),
  });
  registerJevIpc({ registrar, logger });
  registerModesIpc({
    registrar,
    catalog: dependencies.modeServices.catalog,
    runs: dependencies.modeServices.runs,
    // Opening a mode's `skills/` folder is the only path this feature hands to
    // the OS, and the path is the one the catalog derived for that mode id.
    openPath: (path) => shell.openPath(stripWinLongPrefix(path)),
  });
  registerComputerIpc({
    registrar,
    getHost,
    publishGrant: publishComputerGrant,
    respondConsent: respondComputerConsent,
    onPermissionState: onComputerPermissionState,
  });
  registerWorktreeIpc({
    registrar,
    getHost,
    logger,
    openPath: (path) => shell.openPath(path),
    stripWinLongPrefix,
  });
  const loadComposerTemplatesCached = createComposerTemplateLoader(logger);
  const composerCommandService = registerComposerIpc({
    registrar,
    userMcp,
    refreshUserMcp,
    plugins,
    agentExtensions,
    optionalWorkspaceRoot,
    activeUserSkills,
    disabledBuiltinSkills: runtimeDisabledBuiltinSkills,
    modeSkills: (mode) => enabledModeSkills(dependencies.modeServices.catalog, mode).catch(() => []),
    pluginActiveInProject,
    loadComposerTemplatesCached,
  });
  registerWindowIpc({
    setTraySessionPreferences: traySessions.setPreferences,
    registrar,
    getMainWindow,
    getWorkPanelReservationWidth,
    setWorkPanelReservationWidth,
    setWorkPanelReservation,
    getWorkPanelChatWidthSetter,
    applyCloseBehavior,
    getCloseBehavior,
    isMacosWindowTranslucent,
    markMenuRendererReady,
    markLifecycleDialogRendererReady,
    respondLifecycleDialog,
    executeNativeMenuAction,
  });
  registerScheduledIpc({
    registrar,
    getHost,
    scheduledRunsBySession,
    dispatchGroup: createGroupRoutineDispatcher(() => groupOrchestrator, (error, sessionId, runId) => {
      logger.app("runtime", "warn", "Failed to finish scheduled group run", {
        sessionId, data: { runId, error: describeError(error) },
      });
    }),
    isQuitting: dependencies.isQuitting,
    invoke: async (channel, args) => {
      const handler = ipcHandlers.get(channel);
      if (!handler) throw new Error("scheduled prompt handler unavailable");
      return handler(...args);
    },
  });
  registerWorkspaceIpc({
    registrar,
    getMainWindow,
    getHost,
    getSidecar,
    dataDir,
    isDevelopmentBuild,
    plugins,
    browserHost,
    clipboardHistory,
    recordPastedClipboardFiles,
    currentWorkspacePath,
    setCurrentWorkspacePath,
    withGitBranch,
    stripWinLongPrefix,
  });

  registerAgentExtensionIpc({
    handle,
    bridge: agentExtensions,
    window: getMainWindow,
    dialogs: dialog,
    getLocale: getUpdaterLocale,
    getNpmPath: () => readNpmPath(dataDir),
    setNpmPath: (path) => writeNpmPath(dataDir, path),
    importRoot: join(dataDir, "plugins", "imported"),
    loadDevPlugin: async (path) => {
      const currentHost = getHost();
      if (!currentHost) throw new Error("host unavailable");
      const loaded = await currentHost.call<{ plugin: any }>("plugins.loadDev", { path });
      await plugins.loadFromPath(path, loaded.plugin?.permissions ?? [], { development: true });
      if (loaded.plugin?.id) plugins.watchDevPlugin(loaded.plugin.id);
      sendToRenderer(IPC.event.pluginChanged, { reason: "importExtension", pluginId: loaded.plugin?.id });
      return loaded;
    },
    runCommand: async (input) => {
      const currentSidecar = getSidecar();
      if (!currentSidecar) throw new Error("agent sidecar unavailable");
      return currentSidecar.call<{ handled: boolean }>("extensions.command.run", input);
    },
  });
  registerAgentIpc({
    registrar,
    getHost,
    getSidecar,
    getAgentHostBridge,
    canvas: canvasMcp,
    cancelSessionTools: (sessionId: string, reason?: string) => {
      canvasMcp.cancel(sessionId);
      plugins.cancelSessionTools(sessionId, reason);
      userMcp.cancelSessionCalls(sessionId);
    },
    logger,
    agentExtensions,
    persistenceOutbox,
    dataDir,
    activeTurns,
    completionNoticeTurns,
    recordTurnStart,
    observePersistedUserMessage: dependencies.observePersistedUserMessage,
    scheduledRunsBySession,
    isTurnDispatchable,
    activeTurnUsages,
    approvedExecutionIdsBySession,
    claimedExecutionSessions,
    resolveAgentRuntimeLaunch,
    acquireSessionOperation,
    finishTurn,
    lockAbortReason,
    finishApprovedExecution,
    dispatchApprovedPlan,
    dispatchExecutionForProposal,
    emitAgentEvent,
    setNotificationViewingSessionId,
    optionalWorkspaceRoot,
    composerCommandService,
    loadComposerTemplatesCached,
    modeRuns: dependencies.modeServices.runs,
  });

  registerPluginIpc({
    registrar,
    getHost,
    plugins,
    agentExtensions,
    browserHost,
    pluginViews,
    pluginScopes,
    rememberPluginScopes,
    sendToRenderer,
    logger,
  });


  registerMcpIpc({
    registrar,
    getHost,
    userMcp,
    oauth: mcpOAuth,
    currentWorkspacePath,
    refreshUserMcp,
    describeError,
    sendToRenderer,
    searchMcpMarket,
  });


  registerSkillsIpc({
    modeCatalog: dependencies.modeServices.catalog,
    registrar,
    getHost,
    searchSkillMarket,
    fetchSkillMarketDocument,
    optionalWorkspaceRoot,
    activeUserSubagentDocuments,
    disabledBuiltinSubagents,
    disabledBuiltinSkills,
    stripWinLongPrefix,
    sendToRenderer,
    logger,
  });

  const resolveGroupDecisionCandidates = async (
    sessionProviderId?: string,
    leaderPin?: { providerId: string; modelId: string },
  ) => {
    const { providers, defaults } = await sessionCapabilityContext();
    return groupDecisionRoutes(providers, sessionProviderId ?? defaults.defaultProviderId, leaderPin);
  };
  const resolveGroupLaunch = async (input: {
    sessionId: string;
    session: any;
    employee?: any;
    overridePin?: { providerId: string; modelId: string } | null;
    overrideThinking?: any;
  }) => {
    const host = getHost();
    if (!host) throw new Error("Host process is unavailable");
    const settings = await host.call<any>("settings.get");
    const launch = await resolveAgentRuntimeLaunch(input.sessionId, input.session, settings, groupEmployeeOverrides(input));
    const provider = {
      ...launch.sidecarParams.provider,
      ...(launch.sidecarParams.provider.authKind === "oauth"
        ? { resolveAuth: () => vendorOAuth.resolveAuth(launch.providerId) }
        : {}),
    } as RuntimeProviderConfig;
    return {
      provider,
      providerId: launch.providerId,
      modelId: launch.modelId,
      thinkingLevel: launch.sidecarParams.thinkingLevel ?? "off",
      commandShell: launch.sidecarParams.commandShell,
      pluginTools: launch.sidecarParams.pluginTools,
      pluginSkills: launch.sidecarParams.pluginSkills,
      computerUseEnabled: launch.sidecarParams.computerUseEnabled,
    };
  };

  const groupOrchestrator = new GroupOrchestrator({
    getHost,
    dataDir,
    // Group runs are owned by GroupOrchestrator (turnId = group-run:*), not by
    // sidecar's activeTurns map; forward directly so agent_end is never dropped
    // by sidecar's isStaleTerminalEvent guard.
    emitAgentEvent: (envelope) => {
      const { event, sessionId, turnId, agentName, ts } = envelope;
      if (event.type === "tool_start") {
        dependencies.activeToolCalls.set(dependencies.activeToolCallKey(sessionId, event.toolCallId), {
          toolName: event.toolName, args: event.args, createdAt: new Date(ts).toISOString(), turnId, agentName,
        });
      } else if (event.type === "tool_end") {
        dependencies.activeToolCalls.delete(dependencies.activeToolCallKey(sessionId, event.toolCallId));
      }
      sendToRenderer(IPC.event.agentMessage, envelope);
    },
    emitGroupState: (state) => sendToRenderer(IPC.event.groupStateChanged, state),
    emitSessionsChanged: (payload) => sendToRenderer(IPC.event.sessionsChanged, payload),
    recordDecision: (sessionId, data) => logger.app("session", "info", "Group handoff supervision", {
      event: "group.handoff.decision", sessionId, data,
    }),
    completeTurn: completeOneShot,
    registerGroupToolTurn: dependencies.registerGroupToolTurn,
    executeTool: async (params, signal) => {
      const sidecar = getSidecar();
      if (!sidecar) throw new Error("Group tools unavailable");
      return sidecar.executeGroupTool(params, signal);
    },
    resolveDecisionPin: async (sessionProviderId) => {
      const { providers, defaults } = await sessionCapabilityContext();
      return groupDecisionRoute(providers, sessionProviderId ?? defaults.defaultProviderId);
    },
    resolveDecisionCandidates: resolveGroupDecisionCandidates,
    onTransportRebuild: () => {
      const result = rebuildNodeNetworkTransport();
      if (result.rebuilt) {
        logger.app("provider", "info", "Rebuilt HTTP transport after consecutive group failures", {
          data: { route: result.route },
        });
      }
    },
    resolveEmployeeLaunch: resolveGroupLaunch,
  });

  // `before-quit` also fires for a quit the user then cancels; stop group runs
  // only once the quit is committed (issue #2048).
  onConfirmedQuit(() => groupOrchestrator.stopAll());
  registerEmployeesIpc({
    registrar,
    getHost,
    getMainWindow,
    sendToRenderer,
    groupOrchestrator,
    acquireSessionOperation,
    isSessionBusy: dependencies.isSessionBusy,
    completeGroupLearning: completeOneShot,
    onQuit: onConfirmedQuit,
    goalPlanner: {
      completeTurn: completeOneShot,
      onFailure: data => logger.app("provider", "warn", "Group goal planning failed", { data }),
      resolveProvider: async () => {
        const host = getHost();
        if (!host) throw new Error("Host process is unavailable");
        return loadGoalProvider({
          host, logger, catalog: modelsDevCatalog, vendorOAuth,
          getPendingStarAiSync: () => dependencies.starAi?.pendingDirectorySync(),
          recoverStarAiDirectory: () => dependencies.starAi?.recoverDirectory(),
        });
      },
    },
    resolveGroupDecisionCandidates,
    resolveGroupLaunch,
    starAi: dependencies.starAi,
    resolveAuth: (providerId) => vendorOAuth.resolveAuth(providerId),
    resolveImageModel: async (provider, modelId) => {
      await modelsDevCatalog.ensureLoaded();
      return modelsDevCatalog.findModelOfType("image", {
        providerId: provider.id,
        vendorKey: provider.vendorKey,
        baseUrl: provider.baseUrl,
        modelId,
      });
    },
    allowFakeIp: () => relaxedNetworkPolicyEnabled(),
    listAvailableModels: async () => {
      const { providers } = await sessionCapabilityContext();
      const out: Array<{ providerId: string; modelId: string }> = [];
      for (const provider of providers ?? []) {
        const models = Array.isArray((provider as { models?: unknown[] }).models)
          ? ((provider as { models?: Array<{ id?: string }> }).models ?? [])
          : [];
        for (const model of models) {
          if (typeof model?.id === "string" && model.id.trim()) {
            out.push({ providerId: String(provider.id), modelId: model.id.trim() });
          }
        }
      }
      return out;
    },
  });


  registerAgentImportIpc({
    registrar,
    getHost,
    sendToRenderer,
    refreshUserMcp,
    currentWorkspacePath,
  });

  registerPluginUiIpc({
    registrar,
    plugins,
    browserHost,
    pluginViews,
    pluginPanels,
    pluginActiveInProject,
    currentWorkspacePath,
    getUpdaterLocale,
    getPluginPanelTheme,
    setActivePluginSession,
    settleComposerSuggestion,
  });
  registerPluginLauncherIpc({
    registrar,
    getHost,
    getPluginLauncherWindow,
    plugins,
    localApps,
    getLocale: getUpdaterLocale,
    openPluginMarket,
  });
  registerSpeechIpc({ registrar, speech });

  if (voiceService) {
    registerVoiceIpc({ registrar, voiceService });
  }
  if (liveCallService && liveVoiceWidget) {
    registerLiveVoiceIpc({ registrar, service: liveCallService, getMainWindow, widget: liveVoiceWidget });
  }

  registerRemoteHostIpc({ registrar });

  registerMarketIpc({
    registrar,
    getHost,
    plugins,
    agentExtensions,
    optionalWorkspaceRoot,
    pluginActiveInProject,
    sendToRenderer,
  });


  registerDiagnosticsIpc({
    registrar,
    dataDir,
    stripWinLongPrefix,
    isDeveloperMode,
    getMainWindow,
  });

  registerStartupAnimationIpc({ registrar, dataDir, stripWinLongPrefix });


  return async (channel: string, args: readonly unknown[] = []) => {
    const handler = ipcHandlers.get(channel);
    if (!handler) {
      throw Object.assign(new Error(`IPC channel is not available to external agents: ${channel}`), {
        errorCode: ErrorCodes.NOT_FOUND,
      });
    }
    return handler(...args);
  };
}
