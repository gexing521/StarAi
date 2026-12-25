import { useChatSessionCapability } from "./use-chat-session-capability";
import { sessionAllows } from "../lib/remote-session-safety";
import { useSlotSessionId } from "../plugins/renderer-slots/use-slots";
import { createContext, useCallback, useContext } from "react";
import type { ChatRefLookup, FsChatRefResolveResult, ReviewChange } from "@pi-desktop/shared";
import { useTranslation } from "react-i18next";
import { documentFormat, isActiveInProject, safeOutputPath } from "@pi-desktop/shared";
import { useAppStore } from "../stores/app-store";
import { api } from "../lib/api";
import { isHtmlFilePath, toWorkspaceRel, type ChatPreviewTarget } from "../lib/chat-links";
import type { TurnFiles } from "../lib/turn-files";
import { openHttpUrl } from "../lib/open-http-url";
import { requestChatQuote } from "../lib/chat-quote";
import {
  BROWSER_PLUGIN_TAB,
  FILE_MANAGER_PLUGIN_TAB,
  fileManagerPluginTab,
  hasPluginView,
} from "../lib/work-panel-tabs";

export const TurnWrittenFiles = createContext<TurnFiles>({ changes: [], outputs: [] });

// Repair only a stale scratch session component, never a basename or a different directory.
function recordedScratchFile(ref: string, owner: string | undefined, changes: readonly ReviewChange[]) {
  const parts = /^(.*\/scratch\/)\b([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\/(.+)$/i.exec(ref.replaceAll("\\", "/"));
  if (!parts || !owner || parts[2] === owner || parts[3].split("/").some(p => !p || p === "." || p === "..")) return null;
  const root = parts[1] + owner;
  const path = `${root}/${parts[3]}`;
  for (let i = changes.length - 1; i >= 0; i--) {
    const change = changes[i];
    if (change.state !== "active" || change.root?.replaceAll("\\", "/") !== root) continue;
    const written = change.path.replaceAll("\\", "/");
    if (written === parts[3] || written === path) return change.status === "deleted" ? null : path;
  }
  return null;
}

/**
 * Open one target the transcript named.
 *
 * A file never opens its own path directly. It goes through the same
 * completion the message body uses (`useOpenChatFileRef`, ADR 0262), so the
 * surface that named the file stops deciding where it shows: a tool row's
 * summary and a tool result's file/match list land in the bundled file view on
 * a project file exactly like a chat chip, and fall back the same way when the
 * view, the file, or the reference is not there. One opener for the whole
 * transcript is also what keeps a shorthand honest — a click opens the file
 * that matched, or reports that nothing did. HTTP(S) URLs follow the Link
 * open destination setting.
 */
export function useOpenPreviewTarget() {
  const localToolsAllowed = useChatSessionCapability("canUseLocalTools");
  const openFileRef = useOpenChatFileRef();
  return useCallback(
    (target: ChatPreviewTarget) => {
      if (!localToolsAllowed) return;
      if (target.kind === "file") {
        return openFileRef(target.path, undefined, undefined, {
          line: target.line,
          column: target.column,
          // A tool names its paths deliberately, the way a Markdown link does,
          // so a directory argument opens in the file manager instead of
          // reporting a missing file (issue #2113).
          allowDirectory: true,
        });
      }
      if (target.kind === "session") {
        void useAppStore.getState().selectSession(target.sessionId).catch(() => undefined);
        return;
      }
      openHttpUrl(target.url);
    },
    [localToolsAllowed, openFileRef],
  );
}

/** Dot-relative references resolve against the markdown file being viewed. */
function isDotRelative(path: string): boolean {
  return /^\.{1,2}[\\/]/.test(path);
}

const FILE_MANAGER_DENY_SEGMENTS = new Set([
  ".git",
  ".ssh",
  ".aws",
  ".gnupg",
  ".gpg",
  ".npmrc",
  ".git-credentials",
  ".netrc",
  "_netrc",
]);
const FILE_MANAGER_DENY_PREFIXES = [
  ".env.",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
];
const FILE_MANAGER_DENY_EXTENSIONS = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".keystore",
  ".jks",
]);

/**
 * Mirror the bundled file manager's credential denylist so external dotfiles
 * and keys (ADR 0339) continue opening directly in the host file tab.
 */
function isFileManagerDeniedPath(absPath: string): boolean {
  for (const segment of absPath.replaceAll("\\", "/").split("/")) {
    if (!segment || segment === ".") continue;
    const lower = segment.toLowerCase();
    if (FILE_MANAGER_DENY_SEGMENTS.has(lower) || lower === ".env") return true;
    if (FILE_MANAGER_DENY_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
      return true;
    }
    const dot = lower.lastIndexOf(".");
    if (dot > 0 && FILE_MANAGER_DENY_EXTENSIONS.has(lower.slice(dot))) {
      return true;
    }
  }
  return false;
}

/**
 * Where a chat file reference actually landed.
 *
 * The reference is completed in the main process first, because the token is
 * routinely a shorthand: an agent that works on `/root/dir/openimage.js` names
 * only `openimage.js` in its reply, and the open project answers before the
 * session's own scratch store does.
 *
 * Completion also picks how the file is addressed. A file in the project's
 * **primary** folder travels as a project-relative path, exactly as before; a
 * file in any other folder of the same project group (ADR 0249) can only be
 * named by its absolute path, and the file view switches its own folder to the
 * one that contains it. Scratch and attachment files are absolute too.
 *
 * A reference that matches nothing is reported here, once, so every action
 * built on a reference stays honest about a shorthand that resolved to
 * nothing instead of acting on a differently named file.
 */
export type ResolvedChatFileRef = {
  /** The address the host accepts for this reference. */
  path: string;
  /** The absolute path; the one spelling that resolves from anywhere. */
  absolutePath: string;
  /** Project-relative spelling; null when the file sits outside the project. */
  relativePath: string | null;
  /** True for a match inside a folder the open project registers (ADR 0249). */
  inProject: boolean;
  /** True when that folder is the project's primary one. */
  primary: boolean;
  /** Session-owned generated artifacts, rather than imported attachments. */
  scratch: boolean;
  /** Exact absolute file outside managed project/scratch/attachment roots (ADR 0339). */
  external: boolean;
  /** Present when the reference names a directory, not a regular file. */
  target?: "file" | "directory";
};

export type ChatFileOpenDestination =
  | "preview-panel"
  | "file-manager"
  | "built-in-browser"
  | "default-application"
  | "default-browser";

export type ChatFileOpenOptions = {
  line?: number;
  column?: number;
  destination?: ChatFileOpenDestination;
  /** Let an exact path resolve to a directory; the open flow browses it. */
  allowDirectory?: boolean;
};

/**
 * Load the bundled file view on demand when a user explicitly opens a project
 * file. Its enabled state can be off or its runtime can have failed even though
 * the app still ships the plugin; project scope and the recorded ui.view grant
 * remain authoritative.
 */
const fileManagerViewLoads = new Map<string, Promise<boolean>>();

async function ensureFileManagerView(workspacePath: string | null): Promise<boolean> {
  const key = workspacePath ?? "";
  const pending = fileManagerViewLoads.get(key);
  if (pending) return pending;

  const load = (async () => {
    try {
      const views = await api.listPluginViews();
      useAppStore.setState({ pluginViews: views });
      if (hasPluginView(views, FILE_MANAGER_PLUGIN_TAB)) return true;

      const { plugins } = await api.listPlugins();
      const fileManager = plugins.find(
        (plugin) => plugin.id === FILE_MANAGER_PLUGIN_TAB.pluginId,
      );
      if (
        !fileManager?.bundled ||
        !fileManager.permissions.includes("ui.view") ||
        useAppStore.getState().workspace?.path !== workspacePath ||
        !isActiveInProject(
          { ...fileManager, enabled: true },
          workspacePath,
        )
      ) {
        return false;
      }

      if (!fileManager.enabled) {
        await api.enablePlugin(fileManager.id);
      } else {
        // The host can finish booting before the bundled plugin runtime has
        // restored its view. Reloading here joins that gap and retries a failed
        // startup without changing the user's scope or permission grants.
        const result = await api.reloadPlugin(fileManager.id);
        if (result.review) return false;
      }

      const refreshedViews = await api.listPluginViews();
      useAppStore.setState({ pluginViews: refreshedViews });
      return hasPluginView(refreshedViews, FILE_MANAGER_PLUGIN_TAB);
    } catch {
      return false;
    }
  })();
  fileManagerViewLoads.set(key, load);
  try {
    return await load;
  } finally {
    if (fileManagerViewLoads.get(key) === load) fileManagerViewLoads.delete(key);
  }
}

/** A chooser is tied to one user action, never used by speculative verification. */
function chooseChatFile(result: FsChatRefResolveResult, ref: string, sessionId: string | undefined,
  workspace: string | null, extended: boolean) {
  type Choice = number | "extend" | "draft" | null;
  return new Promise<Choice>(resolve => {
    useAppStore.getState().chatFileChoice?.respond(null);
    const respond = (choice: Choice) => {
      if (useAppStore.getState().chatFileChoice?.respond !== respond) return;
      useAppStore.setState({ chatFileChoice: undefined });
      resolve(choice);
    };
    const incomplete = result.reason === "incomplete";
    const missing = result.alternatives !== undefined;
    useAppStore.setState({ chatFileChoice: {
      sessionId, workspace, ref, respond, incomplete, missing, canExtend: (incomplete || missing) && !extended,
      paths: (result.alternatives ?? result.candidates)?.map(file => file.absolutePath) ?? [],
    } });
  });
}

function useResolveChatFileRef() {
  const writtenFiles = useContext(TurnWrittenFiles);
  const paneSessionId = useSlotSessionId();
  const { t } = useTranslation();
  const workspacePath = useAppStore((s) => s.workspace?.path ?? null);
  const sessionId = useAppStore((s) => s.activeSessionId);
  const showToast = useAppStore((s) => s.showToast);

  return useCallback(
    async (
      path: string,
      baseDir?: string,
      options?: { allowDirectory?: boolean },
      offerDraft = false,
    ): Promise<ResolvedChatFileRef | null> => {
      const state = useAppStore.getState();
      const ownerId = paneSessionId || state.activeSessionId;
      const session = state.sessions.find((item) => item.id === ownerId);
      if (!sessionAllows(session ?? (ownerId?.startsWith("remote:") ? { id: ownerId } : undefined), "canUseLocalTools")) return null;
      const raw = String(path ?? "").trim();
      if (!raw) return null;
      // `./x` and `../x` are the one shape the caller resolves better than the
      // main process can: the base is the markdown file on screen, which only
      // the caller knows. Everything else is completed against the roots.
      const anchored = isDotRelative(raw)
        ? toWorkspaceRel(raw, workspacePath, baseDir)
        : null;
      const output = writtenFiles.outputs.find(item => item.ref === raw);
      const stillCurrent = () => {
        const current = useAppStore.getState();
        const active = current.sessions.find(item => item.id === ownerId);
        return current.activeSessionId === ownerId && (current.workspace?.path ?? null) === workspacePath &&
          current.workspace?.remote === state.workspace?.remote && active?.worktree?.branch === session?.worktree?.branch &&
          active?.worktree?.status === session?.worktree?.status && active?.projectPath === session?.projectPath &&
          sessionAllows(active ?? (ownerId?.startsWith("remote:") ? { id: ownerId } : undefined), "canUseLocalTools");
      };
      const ref = anchored ?? raw;
      const hints = !state.workspace?.remote && ownerId && !baseDir ? writtenFiles.evidenceFor?.(ref) : undefined;
      const suggestMoved = offerDraft && !!ownerId && !baseDir && !state.workspace?.remote && !session?.remoteWorkspace;
      const lookup: ChatRefLookup | undefined = suggestMoved || hints?.length
        ? { ...options, ...(suggestMoved ? { suggestMoved } : {}), ...(hints?.length ? { evidence: hints } : {}) } : options;
      let result: FsChatRefResolveResult;
      try {
        result = await api.fsResolveRef(ref, ownerId, lookup);
        if (!stillCurrent()) return null;
        let extended = false;
        while (!result.match) {
          if (!result.reason && writtenFiles.changes.length) {
            const file = output?.candidate;
            const scratch = file && ownerId && file.root.endsWith(`/scratch/${ownerId}`);
            const project = file && workspacePath && file.root === workspacePath.replaceAll("\\", "/").replace(/\/+$/, "");
            const recorded = file && (scratch || project) && !state.workspace?.remote && (offerDraft || output?.previewed)
              ? `${file.root}/${file.path}` : null;
            const candidate = recorded ?? recordedScratchFile(raw, ownerId, writtenFiles.changes);
            if (candidate && stillCurrent()) {
              const retry = await api.fsResolveRef(candidate, ownerId);
              if (!stillCurrent()) return null;
              const match = retry.match;
              const verified = recorded && project ? match?.root === "workspace" : match?.sessionScratch;
              if (match && verified && match.target !== "directory") {
                if (recorded && !output?.previewed && !window.confirm(t("chat.outputAlternative", { name: file?.path }))) return null;
                result = retry;
                break;
              }
            }
          }
          const missing = suggestMoved && !result.reason && result.alternatives !== undefined;
          if (!missing && result.reason !== "ambiguous" && result.reason !== "incomplete") break;
          if (state.workspace?.remote) {
            showToast(t("chat.fileRefLookupFailed"), { variant: "error" });
            return null;
          }
          const choice = await chooseChatFile(result, ref, ownerId, workspacePath, extended);
          if (choice === null || !stillCurrent()) return null;
          if (choice === "draft") {
            if (!missing || !ownerId || useAppStore.getState().composerPrefill) return null;
            // Include only the leaf as quoted data, never a private directory or an active mention.
            const name = (ref.split(/[\\/]/).at(-1) ?? "").replace(/[@`\p{Cc}\p{Cf}]/gu, "_");
            useAppStore.setState({ composerPrefill: {
              sessionId: ownerId, text: t("chat.fileSearchDraft", { name }), fileReferences: [], appendMention: true,
            } });
            return null;
          }
          if (choice === "extend") {
            if (extended) return null;
            extended = true;
            showToast(t("chat.fileSearchRunning"), { sound: false });
            result = await api.fsResolveRef(ref, ownerId, { ...lookup, search: "extended" });
            if (!stillCurrent()) return null;
            continue;
          }
          const picked = (missing ? result.alternatives : result.candidates)?.[choice];
          if (!picked || (missing && picked.root !== "workspace")) return null;
          const checked = await api.fsResolveRef(picked.absolutePath, ownerId);
          if (!stillCurrent()) return null;
          const file = checked.match;
          if (!file || file.target === "directory" || file.matchedBy !== "exact-absolute" || file.root !== picked.root ||
              file.absolutePath !== picked.absolutePath || file.projectRoot?.path !== picked.projectRoot?.path ||
              file.relativePath !== picked.relativePath ||
              (file.root === "scratch" && !file.sessionScratch)) {
            showToast(t("chat.fileRefLookupFailed"), { variant: "error" });
            return null;
          }
          result = checked;
        }
      } catch {
        if (stillCurrent()) showToast(t("chat.fileRefLookupFailed"), { variant: "error" });
        return null;
      }
      if (!stillCurrent()) return null;
      // An isolated session's files live in its worktree, which is outside the
      // plugin's project roots. A relative path would be resolved by the file
      // view against the parent checkout, so the branch copy stays absolute.
      const isolated = Boolean(session?.worktree);
      const match = result.match;
      if (!match) {
        if (offerDraft && output && !result.reason && !writtenFiles.changes.length && !writtenFiles.hasDeliveries && ownerId) {
          if (!stillCurrent()) return null;
          const current = useAppStore.getState();
          if (!current.workspace?.remote && !current.composerPrefill) {
            if (window.confirm(t("chat.outputDraftOffer"))) {
              useAppStore.setState({ composerPrefill: {
                sessionId: ownerId, text: t("chat.outputDraft"), fileReferences: [], appendMention: true,
              } });
            }
            return null;
          }
        }
        const key = result.reason === "outside-allowed-roots"
          ? "chat.fileRefRestricted"
          : "chat.fileRefMissing";
        showToast(t(key, { name: raw }), { variant: "error" });
        return null;
      }
      if (match.root !== "workspace") {
        return {
          path: match.absolutePath,
          absolutePath: match.absolutePath,
          relativePath: null,
          inProject: false,
          primary: false,
          scratch: match.sessionScratch === true,
          external: match.root === "external",
          ...(match.target ? { target: match.target } : {}),
        };
      }
      // A project group can hold several folders, and a relative path always
      // means the primary one, so a file from a sibling folder travels by its
      // absolute path and the file view switches to that folder (ADR 0263).
      const primary = match.projectRoot ? match.projectRoot.primary : true;
      return {
        path: primary && !isolated ? match.relativePath : match.absolutePath,
        absolutePath: match.absolutePath,
        relativePath: match.relativePath,
        inProject: true,
        primary,
        scratch: false,
        external: false,
        ...(match.target ? { target: match.target } : {}),
      };
    },
    [paneSessionId, sessionId, showToast, t, workspacePath, writtenFiles],
  );
}

/**
 * Open a file reference the conversation mentioned.
 *
 * A project or session-scratch `.html` page stays with the side browser
 * (ADR 0163): it is a page to run, not a file to read. A direct click on a
 * plain project file starts or retries the bundled file view; a positioned
 * `path:line` reference uses the host file tab, which can scroll to the line.
 * The plugin view accepts opaque path locations and has no line-navigation
 * contract, so positioned references keep their path unchanged and use the
 * host viewer's existing scroll support. Other scratch and attachment files
 * also use the host file tab.
 */
export function useOpenChatFileRef() {
  const { t } = useTranslation();
  const paneSessionId = useSlotSessionId();
  const resolveRef = useResolveChatFileRef();
  const workspacePath = useAppStore((s) => s.workspace?.path ?? null);
  const sessionId = useAppStore((s) => paneSessionId || s.activeSessionId);
  const openFile = useAppStore((s) => s.openFileInWorkPanel);
  const openUrl = useAppStore((s) => s.openUrlInWorkPanel);
  const openTab = useAppStore((s) => s.openWorkPanelTab);
  const showToast = useAppStore((s) => s.showToast);

  return useCallback(
    (
      path: string,
      baseDir?: string,
      mimeType?: string,
      options?: ChatFileOpenOptions,
    ) => {
      const line = options?.line;
      const column = options?.column;
      const destination = options?.destination;
      void (async () => {
        const resolved = await resolveRef(path, baseDir, options, !destination && line === undefined);
        if (!resolved) return;
        const current = useAppStore.getState();
        if (
          (current.workspace?.path ?? null) !== workspacePath ||
          current.activeSessionId !== sessionId
        ) {
          return;
        }
        if (resolved.target === "directory" && !destination) {
          // A directory cannot open in the file view: in-project subdirectories
          // browse in the bundled file manager (issue #2113), while the project
          // root itself (`relativePath === ""`) and non-project folders (scratch,
          // external Desktop folders) open directly in the OS file manager so a
          // click on `[Open folder](/path/to/dir)` always opens cleanly.
          if (current.workspace?.remote) {
            showToast(t("chat.fileManagerOpenFailed"), { variant: "error" });
            return;
          }
          if (!resolved.inProject || !resolved.relativePath) {
            if (!sessionId) {
              showToast(t("chat.fileRevealFailed"), { variant: "error" });
              return;
            }
            try {
              await api.fsOpenDirectory(resolved.absolutePath, sessionId);
            } catch {
              showToast(t("chat.fileRevealFailed"), { variant: "error" });
            }
            return;
          }
          if (await ensureFileManagerView(workspacePath)) {
            const latest = useAppStore.getState();
            if (
              (latest.workspace?.path ?? null) !== workspacePath ||
              latest.activeSessionId !== sessionId
            ) {
              return;
            }
            openTab(fileManagerPluginTab(resolved.path));
            return;
          }
          showToast(t("chat.fileManagerUnavailable"), { variant: "error" });
          return;
        }
        if (destination === "preview-panel") {
          if (resolved.target === "directory") {
            if (current.workspace?.remote || !sessionId) {
              showToast(t("chat.fileRevealFailed"), { variant: "error" });
              return;
            }
            try {
              await api.fsOpenDirectory(resolved.absolutePath, sessionId);
            } catch {
              showToast(t("chat.fileRevealFailed"), { variant: "error" });
            }
            return;
          }
          openFile(resolved.path, mimeType, { line, column });
          return;
        }
        if (destination === "file-manager") {
          if (current.workspace?.remote) {
            showToast(t("chat.fileManagerOpenFailed"), { variant: "error" });
            return;
          }
          const ready = await ensureFileManagerView(workspacePath);
          const latest = useAppStore.getState();
          if (
            (latest.workspace?.path ?? null) !== workspacePath ||
            latest.activeSessionId !== sessionId
          ) {
            return;
          }
          if (!ready) {
            showToast(t("chat.fileManagerOpenFailed"), { variant: "error" });
            return;
          }
          openTab(
            fileManagerPluginTab(
              resolved.inProject && resolved.path ? resolved.path : resolved.absolutePath,
            ),
          );
          return;
        }
        if (destination === "built-in-browser") {
          if (
            current.workspace?.remote ||
            !hasPluginView(current.pluginViews, BROWSER_PLUGIN_TAB)
          ) {
            showToast(t("chat.builtInBrowserUnavailable"), {
              variant: "error",
            });
            return;
          }
          openUrl(resolved.absolutePath);
          return;
        }
        if (destination === "default-browser" || destination === "default-application") {
          const errorKey = destination === "default-browser" ? "chat.defaultBrowserOpenFailed" : "panel.files.openFailed";
          if (resolved.target === "directory" && destination === "default-application") {
            if (current.workspace?.remote || !sessionId) {
              showToast(t("chat.fileRevealFailed"), { variant: "error" });
              return;
            }
            try {
              await api.fsOpenDirectory(resolved.absolutePath, sessionId);
            } catch {
              showToast(t("chat.fileRevealFailed"), { variant: "error" });
            }
            return;
          }
          const leaf = resolved.absolutePath.split(/[\\/]/).at(-1) ?? "";
          if (current.workspace?.remote || (destination === "default-application" && !safeOutputPath(leaf))) {
            showToast(t(errorKey), { variant: "error" });
            return;
          }
          try {
            await api.fsOpen(resolved.absolutePath, mimeType, sessionId);
          } catch {
            showToast(t(errorKey), { variant: "error" });
          }
          return;
        }
        const hasPosition = line !== undefined || column !== undefined;
        if (
          !current.workspace?.remote &&
          !hasPosition &&
          (resolved.inProject || resolved.scratch) &&
          isHtmlFilePath(resolved.absolutePath)
        ) {
          if (!hasPluginView(current.pluginViews, BROWSER_PLUGIN_TAB)) {
            showToast(t("panel.pluginView.failed"), { variant: "error" });
            return;
          }
          openUrl(resolved.absolutePath);
          return;
        }
        // External files (e.g. ~/Downloads/report.csv), scratch/attachment
        // outputs, Office/PDF documents, and positioned path:line refs open
        // directly in dedicated multi-tab host preview tabs with breadcrumb
        // navigation, Table/Preview/Tree/Source view switchers, search, and
        // download actions. In-project editable files keep the bundled File
        // Manager unless the user chooses "Open in preview tab".
        const format = documentFormat(resolved.path, mimeType);
        if (!current.workspace?.remote && (
          resolved.external ||
          (format && (!workspacePath || (format !== "md" && format !== "csv" && format !== "tsv")))
        )) {
          openFile(resolved.path, mimeType, { line, column });
          return;
        }
        const canOpenInFileManager =
          Boolean(workspacePath) && resolved.inProject && !isFileManagerDeniedPath(resolved.absolutePath);
        if (!current.workspace?.remote && canOpenInFileManager && !hasPosition) {
          if (await ensureFileManagerView(workspacePath)) {
            const latest = useAppStore.getState();
            if (
              (latest.workspace?.path ?? null) !== workspacePath ||
              latest.activeSessionId !== sessionId
            ) {
              return;
            }
            openTab(fileManagerPluginTab(resolved.path));
            return;
          }
          const latest = useAppStore.getState();
          if (
            (latest.workspace?.path ?? null) !== workspacePath ||
            latest.activeSessionId !== sessionId
          ) {
            return;
          }
          showToast(t("chat.fileManagerUnavailable"), { variant: "error" });
        }
        openFile(resolved.path, mimeType, { line, column });
      })();
    },
    [
      openFile,
      openTab,
      openUrl,
      resolveRef,
      sessionId,
      showToast,
      t,
      workspacePath,
    ],
  );
}

/**
 * Show a file reference in the system file manager.
 *
 * It travels through the same completion a click uses (`useOpenChatFileRef`),
 * so a right-click never reveals a differently named file that happens to sit
 * in the same folder: a reference that matched nothing says so instead.
 */
export function useRevealChatFileRef() {
  const { t } = useTranslation();
  const resolveRef = useResolveChatFileRef();
  const paneSessionId = useSlotSessionId();
  const sessionId = useAppStore((s) => paneSessionId || s.activeSessionId);
  const showToast = useAppStore((s) => s.showToast);

  return useCallback(
    (path: string, baseDir?: string) => {
      void (async () => {
        const resolved = await resolveRef(path, baseDir, { allowDirectory: true });
        if (!resolved) return;
        try {
          if (resolved.target === "directory") {
            if (!sessionId) {
              showToast(t("chat.fileRevealFailed"), { variant: "error" });
              return;
            }
            await api.fsRevealDirectory(resolved.absolutePath, sessionId);
            return;
          }
          await api.fsReveal(resolved.absolutePath, sessionId ?? undefined);
        } catch {
          showToast(t("chat.fileRevealFailed"), { variant: "error" });
        }
      })();
    },
    [resolveRef, sessionId, showToast, t],
  );
}

/**
 * Copy a reference as an address a user can paste somewhere else.
 *
 * "Full" is the absolute path, the one spelling that resolves from any working
 * directory. "Relative" is the project-relative spelling, and only a file
 * inside the open project has one: a scratch or attachment file says so
 * instead of handing back an absolute path under a name that promises
 * something else.
 */
export function useCopyChatFileRef() {
  const { t } = useTranslation();
  const resolveRef = useResolveChatFileRef();
  const showToast = useAppStore((s) => s.showToast);

  return useCallback(
    (
      path: string,
      baseDir: string | undefined,
      kind: "absolute" | "relative",
    ) => {
      void (async () => {
        const resolved = await resolveRef(path, baseDir, { allowDirectory: true });
        if (!resolved) return;
        const value =
          kind === "absolute"
            ? resolved.absolutePath
            : resolved.inProject && resolved.relativePath === ""
              ? "."
              : resolved.relativePath;
        if (!value) {
          showToast(t("chat.relativePathUnavailable"), { variant: "error" });
          return;
        }
        try {
          await navigator.clipboard.writeText(value);
          showToast(t("chat.copied"), { variant: "success" });
        } catch {
          showToast(t("chat.copyFailed"), { variant: "error" });
        }
      })();
    },
    [resolveRef, showToast, t],
  );
}

/**
 * Add any resolved local file or directory to the active chat composer as an
 * inline reference chip (or `@dir/` token), granting scoped local access when
 * the file lives outside the primary project root.
 */
export function useAddChatFileRef() {
  const { t } = useTranslation();
  const resolveRef = useResolveChatFileRef();
  const paneSessionId = useSlotSessionId();
  const sessionId = useAppStore((s) => paneSessionId || s.activeSessionId);
  const showToast = useAppStore((s) => s.showToast);

  return useCallback(
    (path: string, baseDir?: string) => {
      void (async () => {
        if (!sessionId || sessionId.startsWith("remote:") || sessionId.startsWith("native-pi:")) {
          showToast(t("chat.addToChatFailed"), { variant: "error" });
          return;
        }
        const resolved = await resolveRef(path, baseDir, { allowDirectory: true });
        if (!resolved) return;
        const current = useAppStore.getState();
        if (current.workspace?.remote || current.activeSessionId !== sessionId) return;
        if (resolved.target === "directory") {
          const dirPath =
            resolved.inProject && resolved.primary && resolved.relativePath
              ? resolved.relativePath
              : resolved.absolutePath;
          requestChatQuote(sessionId, { kind: "directory", path: dirPath });
          return;
        }
        if (resolved.inProject && resolved.primary && resolved.relativePath) {
          const name = resolved.relativePath.split(/[\\/]/).at(-1) || resolved.relativePath;
          requestChatQuote(sessionId, {
            kind: "file",
            path: resolved.relativePath,
            name,
          });
          return;
        }
        try {
          const attached = await api.fsAddToChat(resolved.absolutePath, sessionId, true);
          if (attached.kind === "directory") {
            requestChatQuote(sessionId, { kind: "directory", path: attached.path });
          } else {
            requestChatQuote(sessionId, {
              kind: "file",
              path: attached.file.path,
              name: attached.file.name,
              mimeType: attached.file.mimeType,
              size: attached.file.size,
              localReference: attached.file.localReference,
              isImage: attached.file.kind === "image",
            });
          }
        } catch {
          showToast(t("chat.addToChatFailed"), { variant: "error" });
        }
      })();
    },
    [resolveRef, sessionId, showToast, t],
  );
}

/**
 * Save a copy of any resolved local file to a user-selected location via the
 * native OS Save dialog.
 */
export function useDownloadChatFileRef() {
  const { t } = useTranslation();
  const resolveRef = useResolveChatFileRef();
  const paneSessionId = useSlotSessionId();
  const sessionId = useAppStore((s) => paneSessionId || s.activeSessionId);
  const showToast = useAppStore((s) => s.showToast);

  return useCallback(
    (path: string, baseDir?: string, mimeType?: string) => {
      void (async () => {
        const resolved = await resolveRef(path, baseDir);
        if (!resolved || resolved.target === "directory") return;
        const current = useAppStore.getState();
        if (current.workspace?.remote && !resolved.scratch) {
          showToast(t("chat.fileDownloadFailed"), { variant: "error" });
          return;
        }
        try {
          const result = await api.fsSaveAs(resolved.absolutePath, mimeType, sessionId ?? undefined);
          if (!result.canceled) {
            showToast(t("chat.fileDownloaded", { name: result.fileName }), { variant: "success" });
          }
        } catch {
          showToast(t("chat.fileDownloadFailed"), { variant: "error" });
        }
      })();
    },
    [resolveRef, sessionId, showToast, t],
  );
}
