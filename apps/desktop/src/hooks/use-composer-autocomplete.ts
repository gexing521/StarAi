import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyCompletion,
  compareMatches,
  DEFAULT_BUILTIN_MODE,
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  detectTrigger,
  fileReferenceLabel,
  formatCommandInsert,
  formatFileInsert,
  groupMentionHandle,
  fuzzyMatchCommand,
  fuzzyMatchPath,
  selectBestMatches,
  type ComposerCommand,
  type ComposerTrigger,
  type EmployeeAvatarTone,
  type EmployeeProfile,
  type FsIndexEntry,
  type FuzzyMatch,
} from "@pi-desktop/shared";
import { api } from "../lib/api";
import {
  commandsForSession,
  fetchComposerCommands,
  prewarmComposerCommands,
  readComposerCommandsCache,
} from "../lib/composer-command-source";
import { useAppStore } from "../stores/app-store";
import { useEmployeesStore } from "../stores/employees-store";

/**
 * Composer autocomplete state machine (D123–D125): trigger detection over
 * draft+cursor, lazily fetched command/file sources, local fuzzy filtering
 * (with a main-process search past a truncated file index, D669), and
 * insert-on-accept. IME freezing and key routing live in the Composer;
 * this hook only refuses to update while `composing` is true.
 */

const MAX_FILE_ITEMS = 50;
const SOURCE_TTL_MS = 10_000;
/** Typing pause before a query searches past a truncated file index. */
const FILE_SEARCH_DEBOUNCE_MS = 150;

export type AutocompleteAgent = {
  name: string;
  description: string;
  displayName?: string;
  role?: string;
  avatarTone?: EmployeeAvatarTone;
  avatarGlyph?: string;
  avatarImage?: string;
};

export type AutocompleteEmployee = {
  id: string;
  name?: string;
  displayName: string;
  role: string;
  description: string;
  avatarTone: EmployeeAvatarTone;
  avatarGlyph: string;
  avatarImage?: string;
  isLeader?: boolean;
  muted?: boolean;
};

export type AutocompleteItem =
  | { kind: "command"; command: ComposerCommand; match: FuzzyMatch }
  | {
      kind: "employee";
      employee: AutocompleteEmployee;
      match: FuzzyMatch;
      nameRanges: Array<[number, number]>;
      roleRanges: Array<[number, number]>;
    }
  | {
      kind: "agent";
      agent: AutocompleteAgent;
      match: FuzzyMatch;
      displayNameRanges?: Array<[number, number]>;
      roleRanges?: Array<[number, number]>;
    }
  | { kind: "path"; entry: FsIndexEntry; match: FuzzyMatch };

/**
 * Module-level TTL cache so re-triggering stays IPC-free. The `/` command
 * source itself lives in `lib/composer-command-source`, because the launch
 * pre-warm (#1543) must seed it before this hook mounts.
 */
let filesCache: {
  key: string;
  at: number;
  entries: FsIndexEntry[];
  truncated: boolean;
} | null = null;

/** The delegation catalog `Task` offers, for the `@` menu's Agents group (ADR 0346). */

const COMMAND_GROUP_ORDER = {
  template: 0,
  builtin: 1,
  plugin: 2,
  extension: 3,
  mcp: 4,
  skill: 5,
} as const;

function filterCommands(
  commands: ComposerCommand[],
  query: string,
  skillsOnly = false,
): AutocompleteItem[] {
  const matched: Array<{
    command: ComposerCommand;
    match: FuzzyMatch;
    sortText: string;
  }> = [];
  for (const command of commands) {
    if (skillsOnly && command.kind !== "skill") continue;
    const byName = fuzzyMatchCommand(query, command.name);
    if (byName) {
      matched.push({ command, match: byName, sortText: command.name });
      continue;
    }
    // Title/description hits keep the row findable, without name highlights.
    const byTitle =
      fuzzyMatchCommand(query, command.title) ??
      (command.description
        ? fuzzyMatchCommand(query, command.description)
        : null);
    if (byTitle) {
      matched.push({
        command,
        match: { score: Math.max(0, byTitle.score - 20), ranges: [] },
        sortText: command.name,
      });
    }
  }
  matched.sort((a, b) => {
    const groupDelta =
      COMMAND_GROUP_ORDER[a.command.kind] - COMMAND_GROUP_ORDER[b.command.kind];
    if (groupDelta !== 0) return groupDelta;
    return compareMatches(
      { score: a.match.score, text: a.sortText },
      { score: b.match.score, text: b.sortText },
    );
  });
  return matched.map(({ command, match }) => ({ kind: "command", command, match }));
}

/**
 * Group chat members matching the `@` query by displayName, role, id, or
 * description. Preserves the group's member roster order when `query` is empty
 * (active members ahead of muted ones).
 */
function filterGroupEmployees(
  members: readonly AutocompleteEmployee[],
  query: string,
): AutocompleteItem[] {
  const matched: Array<{
    employee: AutocompleteEmployee;
    match: FuzzyMatch;
    nameRanges: Array<[number, number]>;
    roleRanges: Array<[number, number]>;
    order: number;
  }> = [];

  for (let i = 0; i < members.length; i += 1) {
    const employee = members[i];
    if (!query) {
      matched.push({
        employee,
        match: { score: employee.muted ? -10 : 0, ranges: [] },
        nameRanges: [],
        roleRanges: [],
        order: i,
      });
      continue;
    }
    const byDisplayName = fuzzyMatchCommand(query, employee.displayName);
    const byRole = employee.role ? fuzzyMatchCommand(query, employee.role) : null;
    const byId = fuzzyMatchCommand(query, employee.id);
    const byDesc = employee.description ? fuzzyMatchCommand(query, employee.description) : null;

    let best: FuzzyMatch | null = null;
    if (byDisplayName) {
      best = byDisplayName;
    } else if (byRole) {
      best = { score: Math.max(0, byRole.score - 5), ranges: [] };
    } else if (byId) {
      best = { score: Math.max(0, byId.score - 10), ranges: [] };
    } else if (byDesc) {
      best = { score: Math.max(0, byDesc.score - 20), ranges: [] };
    }

    if (best) {
      matched.push({
        employee,
        match: best,
        nameRanges: byDisplayName?.ranges ?? [],
        roleRanges: byRole?.ranges ?? [],
        order: i,
      });
    }
  }

  matched.sort((a, b) => {
    if (a.match.score !== b.match.score) return b.match.score - a.match.score;
    return a.order - b.order;
  });

  return matched.map(({ employee, match, nameRanges, roleRanges }) => ({
    kind: "employee",
    employee,
    match,
    nameRanges,
    roleRanges,
  }));
}

/**
 * Agents matching the `@` query, by displayName, role, slug name, or
 * description. A root entry of the same name hides its agent: send-time
 * resolution gives that token to the file, so the menu must not offer a
 * delegation it would not perform.
 */
function filterAgents(
  agents: readonly AutocompleteAgent[],
  query: string,
  entries: readonly FsIndexEntry[],
): AutocompleteItem[] {
  const shadowed = new Set(entries.map((entry) => entry.path));
  const matched: Array<{
    agent: AutocompleteAgent;
    match: FuzzyMatch;
    displayNameRanges?: Array<[number, number]>;
    roleRanges?: Array<[number, number]>;
  }> = [];
  for (const agent of agents) {
    if (shadowed.has(agent.name)) continue;
    const byDisplayName = agent.displayName
      ? fuzzyMatchCommand(query, agent.displayName)
      : null;
    const byName = fuzzyMatchCommand(query, agent.name);
    const byRole = agent.role ? fuzzyMatchCommand(query, agent.role) : null;
    const byDescription =
      byDisplayName || byName || byRole
        ? null
        : fuzzyMatchCommand(query, agent.description);

    let match: FuzzyMatch | null = null;
    if (byName) {
      match = byName;
    } else if (byDisplayName) {
      match = { score: byDisplayName.score, ranges: [] };
    } else if (byRole) {
      match = { score: Math.max(0, byRole.score - 5), ranges: [] };
    } else if (byDescription) {
      match = { score: Math.max(0, byDescription.score - 20), ranges: [] };
    }

    if (match) {
      matched.push({
        agent,
        match,
        displayNameRanges: byDisplayName?.ranges,
        roleRanges: byRole?.ranges,
      });
    }
  }
  matched.sort((a, b) => {
    // When browsing with empty query, place named AI employees ahead of raw built-in subagents.
    if (!query) {
      const aEmp = a.agent.displayName ? 0 : 1;
      const bEmp = b.agent.displayName ? 0 : 1;
      if (aEmp !== bEmp) return aEmp - bEmp;
    }
    return compareMatches(
      { score: a.match.score, text: a.agent.name },
      { score: b.match.score, text: b.agent.name },
    );
  });
  return matched.map(({ agent, match, displayNameRanges, roleRanges }) => ({
    kind: "agent",
    agent,
    match,
    displayNameRanges,
    roleRanges,
  }));
}

function filterFiles(entries: FsIndexEntry[], query: string): AutocompleteItem[] {
  const matched: Array<{ entry: FsIndexEntry; match: FuzzyMatch }> = [];
  // Rows found by the main-process search may repeat index entries.
  const seen = new Set<string>();
  for (const entry of entries) {
    const match = fuzzyMatchPath(query, entry.path, entry.kind);
    if (!match || seen.has(entry.path)) continue;
    seen.add(entry.path);
    matched.push({ entry, match });
  }
  // The index can hold thousands of entries while the menu shows at most
  // MAX_FILE_ITEMS, so only the bounded top slice is ever ordered.
  return selectBestMatches(matched, MAX_FILE_ITEMS, ({ entry, match }) => ({
    score: match.score,
    text: entry.path,
  })).map(({ entry, match }) => ({ kind: "path", entry, match }));
}

/**
 * Result of resolving one typed "/name" at send time.
 *
 * `unavailable` is the branch that keeps a failed source read from looking like
 * "no such command": the composer can only guess whether `/compact` is a
 * builtin it must not send to the model, so it refuses the submission instead
 * of degrading a control command into prompt text (issue #795).
 */
export type ComposerCommandResolution =
  | { status: "resolved"; command: ComposerCommand }
  | { status: "unknown" }
  | { status: "unavailable"; error: Error };

/**
 * Resolve a typed "/name" against the merged command and skill list at send
 * time (builtin/plugin dispatch and skill validation); templates, non-command
 * names, and unknown names stay on the prompt path. Reuses the menu's TTL cache
 * when warm, so a warm cache keeps resolving through a source blip.
 */
/**
 * Whether the active session runs against a remote host workspace. The menu
 * and the send-time resolver share this so they offer the same commands.
 */
function activeSessionHasRemoteWorkspace(state: ReturnType<typeof useAppStore.getState>): boolean {
  return Boolean(state.sessions.find((session) => session.id === state.activeSessionId)?.remoteWorkspace);
}

/**
 * Mode the composer is currently composing for. A mode's private skills are
 * part of the `/` source (issue #2544 §3), so the resolver must ask for the same
 * mode the menu showed; reading it here keeps both paths on one identity.
 */
function activeSessionMode(state: ReturnType<typeof useAppStore.getState>): string {
  const sessionMode = state.sessions.find((session) => session.id === state.activeSessionId)?.mode;
  if (typeof sessionMode === "string" && sessionMode) return sessionMode;
  const draftMode = (state.draftConfiguration as { mode?: unknown } | null)?.mode;
  if (typeof draftMode === "string" && draftMode) return draftMode;
  const defaultMode = (state.settings as { defaultMode?: unknown } | undefined)?.defaultMode;
  return typeof defaultMode === "string" && defaultMode ? defaultMode : DEFAULT_BUILTIN_MODE;
}

export async function resolveComposerCommand(
  name: string,
): Promise<ComposerCommandResolution> {
  const state = useAppStore.getState();
  const key = state.workspace?.path ?? "";
  const mode = activeSessionMode(state);
  let commands = readComposerCommandsCache(key, Date.now(), mode);
  if (!commands) {
    try {
      commands = await fetchComposerCommands(key, mode);
    } catch (error) {
      // Deliberately leaves the cache cold: the next attempt re-reads the
      // source, which is what makes the refusal retriable.
      return {
        status: "unavailable",
        error: error instanceof Error ? error : new Error(String(error)),
      };
    }
  }
  const command = commandsForSession(commands, {
    remote: activeSessionHasRemoteWorkspace(useAppStore.getState()),
  }).find((c) => c.name === name);
  return command ? { status: "resolved", command } : { status: "unknown" };
}

export function useComposerAutocomplete({
  value,
  cursor,
  composing,
  enabled,
  agentsEnabled = false,
  agentMode = "agent",
}: {
  value: string;
  cursor: number;
  composing: boolean;
  enabled: boolean;
  /** Offer subagents in the `@` menu; only Agent mode may delegate (ADR 0346). */
  agentsEnabled?: boolean;
  agentMode?: string;
}) {
  const sessionId = useAppStore((s) => s.activeSessionId);
  const activeSession = useAppStore(
    (s) => s.sessions.find((session) => session.id === s.activeSessionId) ?? null,
  );
  const isGroupSession = activeSession?.sessionKind === "group";
  const employees = useEmployeesStore((s) => s.employees);
  const employeesLoaded = useEmployeesStore((s) => s.loaded);
  const remoteSession = useAppStore(activeSessionHasRemoteWorkspace);
  const workspaceKey = useAppStore((s) => s.workspace?.path ?? "");
  const hasWorkspace = workspaceKey !== "" && (!isGroupSession || (!remoteSession &&
    activeSession.capabilities?.canAttach !== false && activeSession.capabilities?.canReadWorkspace !== false));
  const ready = useAppStore((s) => s.ready);
  const [commands, setCommands] = useState<ComposerCommand[] | null>(null);
  const [files, setFiles] = useState<{
    entries: FsIndexEntry[];
    truncated: boolean;
  } | null>(null);
  const [found, setFound] = useState<{
    scope: string;
    entries: FsIndexEntry[];
    truncated: boolean;
  } | null>(null);
  const agentKey = JSON.stringify([workspaceKey, sessionId, agentMode]);
  const [agentRows, setAgentRows] = useState<{key: string; rows: AutocompleteAgent[]} | null>(null);
  const agents = agentRows?.key === agentKey ? agentRows.rows : null;
  const [highlight, setHighlight] = useState(0);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const frozenRef = useRef<ComposerTrigger | null>(null);

  const liveTrigger = useMemo(
    () => {
      const next = enabled ? detectTrigger(value, cursor) : null;
      return isGroupSession && next?.mode === "slash" ? null : next;
    },
    [enabled, value, cursor, isGroupSession],
  );
  // During IME composition the menu freezes: no opening, closing, or
  // re-filtering until compositionend re-evaluates (D125).
  const candidate = enabled && composing ? frozenRef.current : liveTrigger;
  const trigger = isGroupSession && candidate?.mode === "slash" ? null : candidate;
  useEffect(() => {
    if (!composing) frozenRef.current = liveTrigger;
  }, [composing, liveTrigger]);

  const triggerKey = trigger ? `${trigger.mode}:${trigger.tokenStart}` : null;
  const dismissed = triggerKey !== null && triggerKey === dismissedKey;

  // Escape-dismissal clears once the trigger token goes away.
  useEffect(() => {
    if (dismissedKey && triggerKey !== dismissedKey) setDismissedKey(null);
  }, [triggerKey, dismissedKey]);

  // Lazy source fetch with a short TTL, keyed by workspace and mode: a mode
  // switch must show that mode's own skills, never the previous list.
  useEffect(() => {
    if (!trigger || dismissed) return;
    const now = Date.now();
    if (trigger.mode === "slash") {
      const cached = readComposerCommandsCache(workspaceKey, Date.now(), agentMode);
      if (cached) {
        setCommands(cached);
        return;
      }
      let cancelled = false;
      void fetchComposerCommands(workspaceKey, agentMode)
        .then((commands) => {
          if (!cancelled) setCommands(commands);
        })
        .catch(() => {
          if (!cancelled) setCommands([]);
        });
      return () => {
        cancelled = true;
      };
    }
    if (!hasWorkspace) {
      setFiles({ entries: [], truncated: false });
      return;
    }
    if (
      filesCache &&
      filesCache.key === workspaceKey &&
      now - filesCache.at < SOURCE_TTL_MS
    ) {
      setFiles({ entries: filesCache.entries, truncated: filesCache.truncated });
      return;
    }
    let cancelled = false;
    void api
      .fsIndex(sessionId)
      .then((res) => {
        filesCache = {
          key: workspaceKey,
          at: Date.now(),
          entries: res.entries,
          truncated: res.truncated,
        };
        if (!cancelled) setFiles({ entries: res.entries, truncated: res.truncated });
      })
      .catch(() => {
        if (!cancelled) setFiles({ entries: [], truncated: false });
      });
    return () => {
      cancelled = true;
    };
  }, [trigger?.mode, dismissed, workspaceKey, hasWorkspace, sessionId, agentMode]);

  // Load AI employees on demand when `@` opens so group members and employee
  // subagents show their displayName, role, and avatar instead of raw slugs.
  const wantEmployees =
    trigger?.mode === "file" && !dismissed && (isGroupSession || agentsEnabled);
  useEffect(() => {
    if (!wantEmployees || employeesLoaded) return;
    if (typeof api.listUserSubagents !== "function") return;
    void useEmployeesStore.getState().ensureLoaded();
  }, [wantEmployees, employeesLoaded]);

  // The Agents group reads the same catalog `Task` is built from. Group chats
  // show their own members directly instead of mixing built-in coding subagents.
  const wantAgents =
    agentsEnabled && !isGroupSession && trigger?.mode === "file" && !dismissed;
  useEffect(() => {
    if (!wantAgents) return;
    let cancelled = false;
    void api
      .subagentCatalog({ mode: agentMode, sessionId: sessionId ?? undefined })
      .then((catalog) => {
        const next = catalog.subagents.map(({ name, description }) => ({ name, description }));
        if (!cancelled) setAgentRows({ key: agentKey, rows: next });
      })
      .catch(() => {
        if (!cancelled) setAgentRows(null);
      });
    return () => {
      cancelled = true;
    };
  }, [wantAgents, agentKey, agentMode, sessionId]);

  const employeesBySlug = useMemo(() => {
    const map = new Map<string, EmployeeProfile>();
    for (const emp of employees) {
      map.set(emp.id, emp);
      if (emp.name) map.set(emp.name, emp);
    }
    return map;
  }, [employees]);

  const groupMembers = useMemo<AutocompleteEmployee[]>(() => {
    if (!isGroupSession || !activeSession?.groupConfig) return [];
    const cfg = activeSession.groupConfig;
    const mutedSet = new Set(cfg.mutedIds ?? []);
    const leaderId = cfg.leaderId ?? cfg.memberIds[0];
    return cfg.memberIds.map((id) => {
      const emp = employeesBySlug.get(id);
      const displayName = emp?.displayName ?? id;
      return {
        id,
        name: emp?.name,
        displayName,
        role: emp?.role ?? "",
        description: emp?.description ?? "",
        avatarTone: emp?.avatarTone ?? defaultEmployeeAvatarTone(id),
        avatarGlyph: emp?.avatarGlyph ?? defaultEmployeeAvatarGlyph(displayName, id),
        avatarImage: emp?.avatarImage,
        isLeader: leaderId === id,
        muted: mutedSet.has(id),
      };
    });
  }, [isGroupSession, activeSession?.groupConfig, employeesBySlug]);

  const enrichedAgents = useMemo<AutocompleteAgent[] | null>(() => {
    if (!agents) return null;
    if (employeesBySlug.size === 0) return agents;
    return agents.map((agent) => {
      const emp = employeesBySlug.get(agent.name);
      if (!emp) return agent;
      return {
        ...agent,
        displayName: emp.displayName,
        role: emp.role,
        avatarTone: emp.avatarTone,
        avatarGlyph: emp.avatarGlyph,
        avatarImage: emp.avatarImage,
      };
    });
  }, [agents, employeesBySlug]);

  // A truncated index keeps only the shallowest entries, so a deep file of a
  // large tree matches nothing in it. Once typing pauses, the query also
  // searches the main process's full listing (D669); the answer belongs to
  // this `@` token and its rows merge with the index's.
  const fileQuery =
    hasWorkspace && trigger?.mode === "file" && !dismissed && files?.truncated ? trigger.query : "";
  const searchScope = `${sessionId ?? ""}\n${workspaceKey}\n${triggerKey ?? ""}`;
  useEffect(() => {
    if (!fileQuery) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void api
        .fsSearch(sessionId, fileQuery)
        .then((res) => {
          if (!cancelled) setFound({ scope: searchScope, ...res });
        })
        .catch(() => {
          // The index's rows still answer; the truncation note stays.
          if (!cancelled) setFound({ scope: searchScope, entries: [], truncated: true });
        });
    }, FILE_SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [fileQuery, searchScope, sessionId]);
  // A later `@` at the same offset is a new token and must not inherit rows.
  useEffect(() => {
    if (!triggerKey) setFound(null);
  }, [triggerKey]);
  // A bare `@` lists the index alone; searched rows belong to a typed query.
  const foundHere = fileQuery !== "" && found?.scope === searchScope ? found : null;
  const fileTruncated =
    (files?.truncated ?? false) && (!fileQuery || !foundHere || foundHere.truncated);

  // Warm the `/` source once bootstrap settles, so the first slash of a session
  // does not wait for a cold host round trip (#1543). Waiting for `ready` keeps
  // the pre-warm off the pre-hydration empty workspace key, which would spend a
  // full host assembly and then be discarded.
  useEffect(() => {
    if (!enabled || !ready || isGroupSession) return;
    return prewarmComposerCommands(workspaceKey, agentMode);
  }, [enabled, ready, workspaceKey, agentMode, isGroupSession]);

  const items = useMemo<AutocompleteItem[]>(() => {
    if (!trigger || dismissed) return [];
    if (trigger.mode === "slash") {
      return commands
        ? filterCommands(
            commandsForSession(commands, { remote: remoteSession }),
            trigger.query,
            trigger.tokenStart > 0,
          )
        : [];
    }
    if (isGroupSession && (!files || !hasWorkspace)) return filterGroupEmployees(groupMembers, trigger.query);
    if (!files) return [];
    const fileItems = filterFiles(
      foundHere ? [...foundHere.entries, ...files.entries] : files.entries,
      trigger.query,
    );
    if (isGroupSession) {
      return [...filterGroupEmployees(groupMembers, trigger.query), ...fileItems];
    }
    const agentItems =
      agentsEnabled && enrichedAgents
        ? filterAgents(enrichedAgents, trigger.query, files.entries)
        : [];
    return [...agentItems, ...fileItems];
  }, [
    trigger,
    dismissed,
    commands,
    remoteSession,
    files,
    foundHere,
    isGroupSession,
    hasWorkspace,
    groupMembers,
    agentsEnabled,
    enrichedAgents,
  ]);

  // New query or mode restarts keyboard navigation at the top hit.
  const itemsKey = trigger ? `${trigger.mode}:${trigger.query}` : "";
  useEffect(() => {
    setHighlight(0);
  }, [itemsKey]);

  const sourceReady =
    !!trigger &&
    (trigger.mode === "slash" ? commands !== null : isGroupSession || files !== null);
  const open = !!trigger && !dismissed && sourceReady;

  const close = useCallback(() => {
    if (triggerKey) setDismissedKey(triggerKey);
  }, [triggerKey]);

  const accept = useCallback(
    (
      index: number,
    ):
      | {
          value: string;
          cursor: number;
          fileReference?: { path: string; name: string };
          mention?: { kind: "agent" | "skill"; id: string; label: string };
        }
      | null => {
      if (!trigger) return null;
      const item = items[index];
      if (!item) return null;
      if (item.kind === "employee") {
        const handle = groupMentionHandle(item.employee, groupMembers);
        return applyCompletion(value, trigger, `@${handle} `);
      }
      if (item.kind === "agent") {
        return {
          ...applyCompletion(value, trigger, ""),
          mention: {
            kind: "agent",
            id: item.agent.name,
            label: item.agent.displayName || item.agent.name,
          },
        };
      }
      if (item.kind === "command" && item.command.kind === "skill" && item.command.skillId) {
        return {
          ...applyCompletion(value, trigger, ""),
          mention: { kind: "skill", id: item.command.skillId, label: item.command.title || item.command.skillId },
        };
      }
      if (item.kind === "path" && item.entry.kind === "file") {
        return {
          ...applyCompletion(value, trigger, ""),
          fileReference: {
            path: item.entry.path,
            name: fileReferenceLabel(item.entry.path),
          },
        };
      }
      const insert =
        item.kind === "command"
          ? formatCommandInsert(item.command.name)
          : formatFileInsert(item.entry.path, item.entry.kind);
      return applyCompletion(value, trigger, insert);
    },
    [trigger, items, value, groupMembers],
  );

  return {
    open,
    mode: open && trigger ? trigger.mode : null,
    query: open && trigger ? trigger.query : "",
    items: open ? items : [],
    hasItems: open && items.length > 0,
    highlight,
    setHighlight,
    truncated: open && trigger?.mode === "file" ? fileTruncated : false,
    noWorkspace: open && trigger?.mode === "file" && !hasWorkspace,
    close,
    accept,
  };
}
