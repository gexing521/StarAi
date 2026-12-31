import { createHash } from "node:crypto";
import {
  findStarAiDefaultGptGroup,
  isStarAiDefaultGptGroup,
  sortStarAiModels,
  STARAI_PROVIDER_ID,
  type StarAiCatalog,
  type StarAiSelection,
  type StarAiStudioDefaults,
} from "@pi-desktop/shared";
import type { BrowserWindow } from "electron";
import type { HostProcess } from "./host-process";
import { hasStarAiCookie, openStarAiLogin, starAiPartition } from "./star-ai-login";
import type { StarAiRequestObserver } from "./star-ai-request-capture";
import { closeStarAiTopUp, openStarAiTopUp } from "./star-ai-topup";
import { StarAiSession, starAiError } from "./star-ai-session";
import { createStarAiBindings, StarAiPublicationError, type StarAiBindingOptions, type StarAiRoute as Route } from "./star-ai-bindings";

type Choice = { group: string; model: string };
type Directory = {
  accountId: string;
  groups: Route[];
  selection: StarAiSelection | null;
  studioDefaults?: StarAiStudioDefaults;
  videoPreference?: string;
};
type Legacy = { accountId: string; group: string; model: string; models: string[] };
const signedOut: StarAiCatalog = { account: null, selection: null, groups: [] };

function normalizeSaved(value: Directory | Legacy | null): Directory | null {
  if (!value) return null;
  if ("groups" in value) {
    // Older directories stored the description in label. Keep it as help text
    // while restoring the exact billing name even before an online refresh.
    return { ...value, groups: value.groups.map((group) => ({
      ...group, label: group.id,
      ...(!group.description && group.label !== group.id && { description: group.label }),
    })) };
  }
  return {
    accountId: value.accountId,
    groups: [{ id: value.group, label: value.group, models: value.models, providerId: STARAI_PROVIDER_ID }],
    selection: { group: value.group, model: value.model, providerId: STARAI_PROVIDER_ID },
  };
}

export function createStarAiAccount(
  getHost: () => HostProcess | null,
  getWindow: () => BrowserWindow | null,
  options?: StarAiBindingOptions & {
    ensureCatalogLoaded?: () => Promise<unknown>;
    resolveModelReleaseDate?: (modelId: string) => string | undefined;
    observeRequest?: StarAiRequestObserver;
    clientVersion?: string;
    onDirectoryRecovered?: (catalog: StarAiCatalog) => void;
    onDirectoryStatus?: (status: import("@pi-desktop/shared").StarAiDirectoryStatus) => void;
  },
) {
  const partition = starAiPartition();
  const account = new StarAiSession(
    (url, init) => partition.fetch(url, init), () => hasStarAiCookie(partition),
    options?.observeRequest, options?.clientVersion,
  );
  const bindings = createStarAiBindings(account, options);
  let latestStudioDefaults: StarAiStudioDefaults | undefined;
  let latestVideoModels: StarAiCatalog["videoModels"];
  const host = () => {
    const current = getHost();
    if (!current) throw starAiError("HOST_UNAVAILABLE", "Host unavailable.");
    return current;
  };
  const saved = async () => normalizeSaved((await host().call<{ selection: Directory | Legacy | null }>("providers.starAiSelection", {})).selection);
  const close = () => {
    latestVideoModels = undefined;
    latestStudioDefaults = undefined;
    closeStarAiTopUp();
    bindings.close();
  };
  const disconnect = async () => { close(); await host().call("providers.starAiDisconnect", {}); };
  const suspend = async () => {
    // Withdraw the host catalog immediately so new launches cannot use stale grants,
    // while retiring transports gracefully so in-flight streams finish instead of aborting.
    bindings.suspend();
    await host().call("providers.starAiSuspend", {});
  };
  let tail: Promise<unknown> = Promise.resolve();
  function serial<T>(op: () => Promise<T>) {
    const next = tail.then(op, op);
    tail = next.catch(() => {});
    return next;
  }

  // Suspension deletes the host catalog. Retain only display text in memory, never bindings.
  let preview: { accountId: string; names: string[] } | undefined;
  const status = options?.onDirectoryStatus;
  const timing = options?.timing;
  let signingOut = false;
  let disposed = false;
  const stopped = () => signingOut || disposed;
  async function catalog(choice?: Choice, video?: { accountId: number; model: string }): Promise<StarAiCatalog> {
    if (stopped()) throw starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
    const start = performance.now();
    if (!bindings.size) status?.({ phase: "connecting" });
    try {
      const result = await loadDirectory(choice, video);
      if (stopped()) throw starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
      status?.({ phase: result.account ? "ready" : "signedOut" });
      return result;
    } catch (error) {
      if (!stopped()) {
        const code = (error as { errorCode?: string })?.errorCode;
        if (error instanceof StarAiPublicationError) {
          // The relay confirmed the remaining grants. Do not retire their
          // listeners just because the Host rolled back its local write.
          status?.({ phase: "failed" });
          throw error.cause;
        }
        if (code === "STARAI_MODEL_UNAVAILABLE") {
          status?.({ phase: "ready" });
        } else {
          if (code === "STARAI_LOGIN_REQUIRED") close();
          try { await suspend(); } finally { status?.({ phase: "failed" }); }
        }
      }
      throw error;
    } finally {
      preview = undefined;
      timing?.("total", performance.now() - start);
    }
  }

  async function loadDirectory(choice?: Choice, video?: { accountId: number; model: string }): Promise<StarAiCatalog> {
    const start = performance.now();
    const priorAccount = bindings.accountId;
    const session = await account.session().finally(() => timing?.("auth", performance.now() - start));
    if (stopped()) throw starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
    const confirmed = performance.now();
    let previous = await saved();
    if (!session) {
      if (previous || priorAccount !== undefined) await disconnect();
      return signedOut;
    }
    const accountId = String(session.account.id);
    if ((previous && previous.accountId !== accountId) || (priorAccount !== undefined && priorAccount !== session.account.id)) {
      await disconnect();
      previous = null;
      status?.({ phase: "signedOut" });
    }
    if (stopped()) throw starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
    if (!bindings.size) {
      const names = previous && preview?.accountId === accountId ? preview.names : [];
      status?.({ phase: "syncing", preview: names });
      timing?.("preview", performance.now() - confirmed);
    }
    const { groups: rawGroups, defaultSelection, studioDefaults, videoModels } = await account.directory(session, timing);
    if (stopped()) throw starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
    bindings.restrict(rawGroups, { accountId: session.account.id, sid: session.sid, signal: account.loginSignal(session) });
    const available = (id?: string) => videoModels?.some((entry) => entry.model === id);
    if (video && (video.accountId !== session.account.id || (video.model && !available(video.model)))) {
      throw starAiError("STARAI_MODEL_UNAVAILABLE", "Refresh the StarAI video catalog.");
    }
    const requested = video?.model ?? previous?.videoPreference;
    const videoPreference = requested && available(requested) ? requested : undefined;
    const effective = videoPreference ?? studioDefaults?.videoModel;
    await options?.ensureCatalogLoaded?.().catch(() => {});
    const sortOptions = options?.resolveModelReleaseDate
      ? { getReleaseDate: options.resolveModelReleaseDate }
      : undefined;
    const groups = rawGroups.map((group) => {
      const groupSort = group.recommendedModels?.length
        ? { ...sortOptions, recommendedModels: group.recommendedModels }
        : sortOptions;
      return {
        ...group,
        models: sortStarAiModels(group.models, groupSort),
        ...(group.chatModels ? { chatModels: sortStarAiModels(group.chatModels, groupSort) } : {}),
      };
    });
    const routes = groups.filter((group) => group.models.length).map((group): Route => ({
      ...group, providerId: previous?.groups.find((old) => old.id === group.id)?.providerId ??
        `${STARAI_PROVIDER_ID}-${createHash("sha256").update(accountId + "\0" + group.id).digest("hex")}`,
    }));
    const settings = await host().call<{ defaultProviderId?: string; defaultModelId?: string }>("settings.get");
    const find = (group: Route | undefined, model?: string): StarAiSelection | null =>
      group && model && group.chatModels?.includes(model)
        ? { providerId: group.providerId, group: group.id, model } : null;
    const byGroup = (id?: string) => routes.find((group) => group.id === id);
    const defaultGptGroup = findStarAiDefaultGptGroup(
      routes.filter((group) => (group.chatModels?.length ?? 0) > 0),
    );
    const relayDefaultSelection = (): StarAiSelection | null => {
      if (!defaultSelection) return null;
      const targetGroup = defaultSelection.group ? byGroup(defaultSelection.group) : undefined;
      if (defaultSelection.group && defaultSelection.model) {
        return find(targetGroup, defaultSelection.model);
      }
      if (defaultSelection.group) {
        return find(targetGroup, targetGroup?.chatModels?.[0]);
      }
      if (defaultSelection.model) {
        return find(defaultGptGroup, defaultSelection.model)
          ?? routes.map((route) => find(route, defaultSelection.model)).find((hit): hit is StarAiSelection => hit !== null)
          ?? null;
      }
      return null;
    };
    let selection = choice ? find(byGroup(choice.group), choice.model) : null;
    const choiceAvailable = selection !== null;
    selection ??= find(routes.find((group) => group.providerId === settings.defaultProviderId), settings.defaultModelId);
    selection ??= find(byGroup(previous?.selection?.group), previous?.selection?.model);
    if (!previous?.selection) {
      selection ??= relayDefaultSelection()
        ?? find(defaultGptGroup, "gpt-6.2-astra")
        ?? find(defaultGptGroup, defaultGptGroup?.chatModels?.[0]);
    } else if (!byGroup(previous.selection.group) && isStarAiDefaultGptGroup(previous.selection.group)) {
      selection ??=
        find(defaultGptGroup, previous.selection.model)
        ?? relayDefaultSelection()
        ?? find(defaultGptGroup, "gpt-6.2-astra")
        ?? find(defaultGptGroup, defaultGptGroup?.chatModels?.[0]);
    }
    for (const group of [byGroup(previous?.selection?.group), defaultGptGroup, byGroup("default"), ...routes]) {
      selection ??= find(group, group?.chatModels?.[0]);
    }
    if (stopped()) throw starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
    await bindings.configure(routes, boundGroups => host().call("providers.starAiConfigure", {
      accountId, groups: boundGroups, selection, forceDefault: choiceAvailable,
      ...(videoPreference ? { videoPreference } : {}), ...(studioDefaults ? { studioDefaults } : {}),
    }));
    latestStudioDefaults = effective ? { ...studioDefaults, videoModel: effective } : studioDefaults;
    latestVideoModels = videoModels;
    if (choice && !choiceAvailable) throw starAiError("STARAI_MODEL_UNAVAILABLE", "This chat model is unavailable in this group.");
    return { account: session.account, groups, selection, ...(studioDefaults ? { studioDefaults } : {}),
      ...(videoModels ? { videoModels } : {}), ...(videoPreference ? { videoPreference } : {}) };
  }

  let directorySync: Promise<StarAiCatalog> | undefined;
  function syncDirectory(choice?: Choice, cookieFlush?: Promise<void>) {
    // Called inside serial(). Chat can join publication without waiting on a login window.
    directorySync = (cookieFlush ?? Promise.resolve())
      .then(() => catalog(choice))
      .finally(() => { directorySync = undefined; });
    return directorySync;
  }

  let pendingLogin: Promise<StarAiCatalog> | null = null;
  let manualLoginCount = 0;
  function login(canOpen?: () => boolean) {
    if (pendingLogin) return pendingLogin;
    pendingLogin = serial(async () => {
      const current = await syncDirectory();
      if (current.account) return current;
      await openStarAiLogin(getWindow(), partition, canOpen);
      account.forget();
      return syncDirectory(undefined, partition.cookies.flushStore());
    }).finally(() => { pendingLogin = null; });
    return pendingLogin;
  }

  let recovery: Promise<StarAiCatalog> | undefined;
  function recoverDirectory() {
    if (recovery || directorySync) return recovery ?? directorySync;
    // Never queue a chat behind an interactive sign-in. Share the operation
    // even before serial() starts it, and release it on failure as well.
    if (pendingLogin) return undefined;
    recovery = serial(() => syncDirectory()).then((catalog) => {
      if (catalog.account) options?.onDirectoryRecovered?.(catalog);
      return catalog;
    }).finally(() => { recovery = undefined; });
    return recovery;
  }

  return {
    recoverDirectory,
    pendingDirectorySync: () => directorySync ?? recovery,
    catalog: () => serial(() => syncDirectory()),
    login: () => { manualLoginCount++; return login(); },
    setupOnOpen: async (canOpen: () => boolean): Promise<StarAiCatalog | null> => {
      if (pendingLogin) return null;
      if (!canOpen()) throw starAiError("STARAI_LOGIN_DEFERRED", "The main window is not active.");
      const manualCount = manualLoginCount;
      try {
        const result = await login(canOpen);
        return manualCount === manualLoginCount ? result : null;
      } catch (error) {
        if (manualCount !== manualLoginCount) return null;
        throw error;
      }
    },
    setVideoModel: (input: unknown) => serial(async () => {
      const value = input as { accountId?: unknown; model?: unknown } | null;
      if (typeof value?.accountId !== "number" || !Number.isSafeInteger(value.accountId) || typeof value.model !== "string" || value.model.length > 128) {
        throw starAiError("INVALID_ARGUMENT", "Select an account video model.");
      }
      return catalog(undefined, { accountId: value.accountId, model: value.model });
    }),
    activate: (input: unknown) => serial(async () => {
      const choice = input as Partial<Choice> | null;
      if (typeof choice?.group !== "string" || !choice.group || typeof choice.model !== "string" || !choice.model) {
        throw starAiError("INVALID_ARGUMENT", "Choose a StarAI group and model.");
      }
      const next = await syncDirectory({ group: choice.group, model: choice.model });
      const { selection } = next;
      if (!selection) throw starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
      return { providerId: selection.providerId, model: selection.model, catalog: next };
    }),
    restore: () => serial(async () => {
      const previous = await saved();
      if (!previous) return;
      if (!await hasStarAiCookie(partition)) { await disconnect(); return; }
      // A previous session's model list can be broader than today's published directory.
      // Withdraw it before the first renderer/agent can load providers. Startup sync
      // republishes only after the current account and marketplace both answer.
      await suspend();
      const names = previous.groups.flatMap(group => group.chatModels ?? group.models);
      preview = { accountId: previous.accountId, names: [...new Set(names.filter(name =>
        typeof name === "string" && name.length > 0 && name.length <= 256 && !/\p{Cc}/u.test(name)))].slice(0, 200) };
    }),
    logout: () => {
      signingOut = true;
      preview = undefined;
      status?.({ phase: "signedOut" });
      close();
      return serial(async () => {
        close();
        try { await account.revoke().catch(() => {}); }
        finally {
          account.forget();
          try { await partition.clearStorageData(); await partition.cookies.flushStore(); }
          finally { await host().call("providers.starAiDisconnect", {}); }
        }
        return { ok: true };
      }).finally(() => { signingOut = false; });
    },
    isSignedIn: async () => Boolean(await account.session().catch(() => null)),
    balance: () => account.balance(),
    topUp: async () => {
      const session = await account.session();
      if (!session) throw starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
      await openStarAiTopUp(getWindow(), partition);
      const balance = await account.balance().catch(() => null);
      return { ok: true, balance };
    },
    workbenchChat: async (model: string, body: Record<string, unknown>, signal: AbortSignal) => {
      await (directorySync ?? recovery);
      const selected = (await saved())?.selection;
      if (stopped()) throw starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
      return bindings.workbenchChat(model, body, signal, selected?.providerId);
    },
    studioDefaults: () => latestStudioDefaults,
    videoModels: () => latestVideoModels,
    studioAudio: () => {
      if (signingOut) throw starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
      return account.studioAudio(() => signingOut);
    },
    studioMedia: {
      submit: (form: FormData, signal: AbortSignal) => account.submitStudioGeneration(form, signal),
      get: (id: string, signal: AbortSignal) => account.getStudioGeneration(id, signal),
      download: (path: string, signal: AbortSignal) => account.downloadStudioContent(path, signal),
    },
    close: () => { disposed = true; close(); },
  };
}
export type StarAiAccount = ReturnType<typeof createStarAiAccount>;
