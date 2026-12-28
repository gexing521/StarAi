/**
 * App updates from the packaged electron-updater feed.
 *
 * The StarAI download CDN serves latest*.yml and versioned installers.
 * Discovery always tracks the latest stable
 * release (`allowPrerelease = false`) so RC installs still graduate to newer
 * stables. Delivery mode per install:
 *  - Windows NSIS / Linux AppImage / macOS installed `.app` (Developer ID
 *    Squirrel.Mac or ad-hoc quarantine-free ZIP replacement) → full in-app
 *    flow: silent background download, "restart to update" prompt,
 *    install-on-quit fallback.
 *  - macOS read-only disk image (`.dmg`) or App Translocation → notify + link.
 *  - Windows ZIP / legacy portable (`piDistribution = "zip"` or
 *    `PORTABLE_EXECUTABLE_FILE`) → notify + link. The
 *    NSIS installer must not replace a no-install run.
 *  - Linux deb (no $APPIMAGE in env) → notify + link.
 *  - Unpackaged dev runs → disabled (no app-update.yml in resources).
 *
 * The installer download cache lives in the user cache directory rather than
 * beside the installation; `PI_DESKTOP_UPDATE_CACHE_DIR` relocates it, and
 * `./update-cache` owns what may be reclaimed from it (#1098).
 */
import { homedir } from "node:os";
import { app, net, shell } from "electron";
import electronUpdaterPkg from "electron-updater";
import type { AppUpdater, UpdateInfo, ProgressInfo } from "electron-updater";
import {
  formatChangelogNotes,
  GITHUB_LATEST_RELEASE_API,
  IPC,
  type UpdatePreference,
  type UpdateState,
} from "@pi-desktop/shared";
import { parseAllowedExternalUrl } from "./safe-open-external";
import type { Logger } from "./logger";
import {
  defaultUpdateCacheBasePath,
  relocateUpdateCacheBasePath,
  resolveUpdateCacheOverride,
  UPDATE_CACHE_DIR_ENV,
} from "./update-cache";
import { UpdateCacheMaintenance } from "./update-cache-maintenance";
import {
  raceWithTimeout,
  UPDATE_CHECK_TIMEOUT_CODE,
} from "./update-timeout";
import { downloadRequired, meetsFloor, type RequiredResult } from "./windows-required-update.ts";
import { compareReleaseVersions } from "./release-version.ts";
import { packagedUpdateProvider, readPackagedMetadata } from "./update-metadata.ts";
import {
  AdhocMacUpdater,
  resolveMacSelfUpdateTarget,
  type MacSelfUpdateTarget,
} from "./mac-adhoc-updater.ts";
import {
  resolveDefaultUpdatePreference,
  resolveEffectiveUpdatePreference,
  resolveStoredUpdatePreference,
  resolveUpdateMode as resolveUpdateModePolicy,
  supportsAutomaticUpdates,
  type WindowsDistribution,
} from "./update-policy";
import { ManualUpdateReminderTracker } from "./manual-update-reminder";

export { compareReleaseVersions };
export { resolveUpdateMode } from "./update-policy";
export type { WindowsDistribution } from "./update-policy";

const { NsisUpdater } = electronUpdaterPkg;

/** Windows NSIS updater with a caller-selected cache base. */
class RelocatedNsisUpdater extends NsisUpdater {
  constructor(baseCachePath: string) {
    super();
    relocateUpdateCacheBasePath(this.app, baseCachePath);
  }
}

function createRelocatedUpdater(
  platform: NodeJS.Platform,
  baseCachePath: string,
  options: { isDeveloperId?: boolean; macTarget?: MacSelfUpdateTarget | null; logger?: Logger } = {},
): AppUpdater | null {
  if (platform === "win32") return new RelocatedNsisUpdater(baseCachePath);
  if (platform === "darwin" && !options.isDeveloperId) {
    return new AdhocMacUpdater({
      baseCachePath,
      target: options.macTarget,
      logger: options.logger,
    });
  }
  return null;
}

export const RELEASES_URL = "https://starlinkaisite.com/download";

function isRecoverableFeedMissingError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /404|no published versions|unable to find latest version|cannot find latest|app-update\.yml|enoent/i.test(
    message,
  );
}

const AUTO_CHECK_INITIAL_DELAY_MS = 15_000;
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Auto-check wait. Chromium's GitHub hang is ~60s; do not pin UI on that. */
export const AUTO_CHECK_TIMEOUT_MS = 8_000;
/** Manual check can wait a bit longer; still far below the socket timeout. */
export const MANUAL_CHECK_TIMEOUT_MS = 15_000;

export type UpdaterSettings = {
  updatePreference?: unknown;
  lastNotifiedUpdateVersion?: unknown;
  updateDismissedVersion?: unknown;
};

export type UpdaterOptions = {
  logger: Logger;
  send: (channel: string, payload: unknown) => void;
  currentVersion: string;
  readUpdateSettings?: () => Promise<UpdaterSettings>;
  persistLastNotifiedVersion?: (version: string) => Promise<void>;
  /** Persists the version whose update notice the user dismissed (#1317). */
  persistDismissedVersion?: (version: string | null) => Promise<void>;
  /** Overrides the Electron singleton in controller tests. */
  autoUpdater?: AppUpdater;
  /**
   * Active product UI locale for shipped-locale release notes.
   * Called when attaching notes to update state; defaults to English.
   */
  getLocale?: () => string | null | undefined;
  /**
   * `PI_DESKTOP_UPDATE_CACHE_DIR`; an absolute directory moves the updater's
   * download cache out of the user cache directory. Empty keeps the default.
   */
  updateCacheDirOverride?: string | null;
  /** Overrides for tests. */
  platform?: NodeJS.Platform;
  isPackaged?: boolean;
  distribution?: WindowsDistribution;
  resourcesPath?: string;
  appPath?: string;
  /** Overrides `.app` bundle target resolution for macOS tests. */
  macBundlePath?: string | null;
  fetchImpl?: typeof fetch;
};

export class AppUpdaterController {
  private readonly logger: Logger;
  private readonly send: (channel: string, payload: unknown) => void;
  private readonly getLocale: () => string | null | undefined;
  private readonly platform: NodeJS.Platform;
  private readonly isPackaged: boolean;
  private readonly env: NodeJS.ProcessEnv;
  private readonly distribution?: WindowsDistribution;
  private readonly legacyGitHubFeed: boolean;
  private readonly defaultPreference: UpdatePreference;
  private readonly automaticSupported: boolean;
  private readonly readUpdateSettings?: () => Promise<UpdaterSettings>;
  private readonly persistLastNotifiedVersion?: (version: string) => Promise<void>;
  private readonly persistDismissedVersion?: (
    version: string | null,
  ) => Promise<void>;
  private dismissedVersionPersistence: Promise<void> = Promise.resolve();
  private readonly manualReminderTracker = new ManualUpdateReminderTracker();
  private preference: UpdatePreference;
  private preferenceRevision = 0;
  private settingsReady: Promise<void> | null = null;
  private autoCheckStarted = false;
  private disposed = false;
  private state: UpdateState;
  /** Scheduled checks honor this until a new release or an explicit in-app retry. */
  private dismissedVersion?: string;
  private resumeDismissedVersion?: string;
  private cancelledDownload?: Promise<void>;
  private activeDownloadCancellation?: {
    version: string;
    cancel: () => void;
  };
  private manualRequested = false;
  private suppressRecoverableAutoError = false;
  private initialTimer: NodeJS.Timeout | null = null;
  private intervalTimer: NodeJS.Timeout | null = null;
  private listenersAttached = false;
  /**
   * Set before a downloaded update is handed to the platform installer.
   *
   * electron-updater spawns that installer synchronously and only asks the app
   * to quit afterwards, so the shutdown path must already know that the quit it
   * is about to see is the update restart.
   */
  private installRequested = false;
  private requiredFloor = "";
  private ignoreStaleDownload = false;
  private readonly autoUpdater: AppUpdater;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheMaintenance: UpdateCacheMaintenance;

  constructor(options: UpdaterOptions) {
    this.logger = options.logger;
    this.send = options.send;
    this.getLocale = options.getLocale ?? (() => "en");
    const platform = options.platform ?? process.platform;
    const isPackaged = options.isPackaged ?? app.isPackaged;
    const metadata = isPackaged && (platform === "win32" || platform === "darwin")
      ? readPackagedMetadata(options.appPath ?? app.getAppPath(), this.logger)
      : undefined;
    const distribution = options.distribution ?? metadata?.distribution;
    const resourcesPath = options.resourcesPath ?? process.resourcesPath;
    const provider = isPackaged ? packagedUpdateProvider(resourcesPath) : undefined;
    this.legacyGitHubFeed = provider === "github";
    this.platform = platform;
    this.isPackaged = isPackaged;
    this.env = process.env;
    this.distribution = distribution;
    const isDeveloperId = metadata?.developerId === true;
    const macTarget =
      platform === "darwin" && isPackaged && !isDeveloperId
        ? options.macBundlePath !== undefined
          ? resolveMacSelfUpdateTarget({ bundlePath: options.macBundlePath })
          : resolveMacSelfUpdateTarget() ??
            (options.autoUpdater
              ? {
                  bundlePath: "/Applications/StarAI.app",
                  parentDir: "/Applications",
                  bundleId: "com.starailink.desktop",
                  directlyWritable: true,
                }
              : null)
        : null;
    // Developer ID builds use Squirrel.Mac; ad-hoc macOS builds use our
    // quarantine-free ZIP bundle replacer whenever installed in a writable .app.
    this.automaticSupported =
      supportsAutomaticUpdates(platform, isPackaged, this.env) &&
      (platform !== "darwin" || isDeveloperId || macTarget !== null);
    this.defaultPreference = resolveEffectiveUpdatePreference(
      resolveDefaultUpdatePreference(platform, isPackaged, this.env, distribution),
      this.automaticSupported,
    );
    this.preference = this.defaultPreference;
    this.readUpdateSettings = options.readUpdateSettings;
    this.persistLastNotifiedVersion = options.persistLastNotifiedVersion;
    this.persistDismissedVersion = options.persistDismissedVersion;
    const mode = resolveUpdateModePolicy(
      platform,
      isPackaged,
      this.env,
      distribution,
      this.preference,
    );
    const defaultCacheBasePath = defaultUpdateCacheBasePath({
      platform,
      env: process.env,
      home: homedir(),
    });
    const requestedCacheBasePath =
      options.updateCacheDirOverride ??
      resolveUpdateCacheOverride(process.env[UPDATE_CACHE_DIR_ENV]);
    const relocated =
      mode !== "in-app" || !requestedCacheBasePath
        ? null
        : createRelocatedUpdater(platform, requestedCacheBasePath, {
            isDeveloperId,
            macTarget,
            logger: this.logger,
          });
    const activeBasePath =
      relocated && requestedCacheBasePath
        ? requestedCacheBasePath
        : defaultCacheBasePath;
    const legacyBasePath = relocated ? defaultCacheBasePath : null;
    if (requestedCacheBasePath && !relocated && mode !== "disabled") {
      this.logger.app(
        "updater",
        "warn",
        "update cache relocation is not supported on this target",
        { data: { platform } },
      );
    }
    this.autoUpdater =
      options.autoUpdater ??
      relocated ??
      (platform === "darwin" && !isDeveloperId
        ? new AdhocMacUpdater({ target: macTarget, logger: this.logger })
        : electronUpdaterPkg.autoUpdater);
    if (platform === "darwin" && provider === "generic" && !isDeveloperId) {
      // Non-Developer-ID releases publish their macOS ZIP + DMG feed to manual-mac.yml.
      this.autoUpdater.channel = "manual";
      this.autoUpdater.allowDowngrade = false;
    }
    this.fetchImpl =
      options.fetchImpl ??
      ((input, init) =>
        typeof net?.fetch === "function"
          ? net.fetch(String(input), init)
          : fetch(input, init));
    this.cacheMaintenance = new UpdateCacheMaintenance({
      resourcesPath,
      activeBasePath,
      legacyBasePath,
      logger: this.logger,
    });
    this.state = {
      mode,
      preference: this.preference,
      defaultPreference: this.defaultPreference,
      automaticSupported: this.automaticSupported,
      manualReminder: false,
      status: "idle",
      currentVersion: options.currentVersion,
      releasesUrl: RELEASES_URL,
    };
    if (mode !== "disabled") this.attachListeners();
  }

  /** Localized product notes for a discovered version, if catalogued. */
  private notesFor(version: string | undefined): string | undefined {
    if (!version) return undefined;
    return formatChangelogNotes(version, this.getLocale());
  }

  private ensureSettingsLoaded(): Promise<void> {
    if (this.settingsReady) return this.settingsReady;
    const preferenceRevision = this.preferenceRevision;
    this.settingsReady = (async () => {
      if (!this.readUpdateSettings) {
        this.applyPreference(this.preference, false);
        return;
      }
      try {
        const settings = await this.readUpdateSettings();
        if (this.disposed) return;
        const lastNotifiedVersion = settings.lastNotifiedUpdateVersion;
        if (
          typeof lastNotifiedVersion === "string" &&
          lastNotifiedVersion.length > 0 &&
          lastNotifiedVersion.length <= 128
        ) {
          this.manualReminderTracker.hydrate(lastNotifiedVersion);
        }
        const dismissedVersion = settings.updateDismissedVersion;
        if (
          typeof dismissedVersion === "string" &&
          dismissedVersion.length > 0 &&
          dismissedVersion.length <= 128
        ) {
          this.dismissedVersion = dismissedVersion;
          if (this.state.availableVersion === dismissedVersion) {
            this.setState({ dismissed: true });
          }
        }
        const preference = resolveStoredUpdatePreference(
          settings.updatePreference,
          this.defaultPreference,
        );
        if (preferenceRevision === this.preferenceRevision) {
          this.applyPreference(preference, false);
        }
      } catch (error) {
        this.logger.app("updater", "warn", "update preferences unavailable", {
          data: { detail: String(error) },
        });
        if (preferenceRevision === this.preferenceRevision) {
          this.applyPreference("manual", false);
        }
      }
    })();
    return this.settingsReady;
  }

  private manualReminderFor(version: string): boolean {
    const decision = this.manualReminderTracker.observe(version);
    if (decision.persist && this.persistLastNotifiedVersion) {
      void this.persistLastNotifiedVersion(version).catch((error) => {
        this.logger.app("updater", "warn", "manual update reminder persistence failed", {
          data: { detail: String(error), version },
        });
      });
    }
    return decision.show;
  }

  private applyPreference(
    preference: UpdatePreference,
    checkImmediately: boolean,
  ): void {
    const previousMode = this.state.mode;
    const effectivePreference = resolveEffectiveUpdatePreference(
      preference,
      this.automaticSupported,
    );
    const mode = resolveUpdateModePolicy(
      this.platform,
      this.isPackaged,
      this.env,
      this.distribution,
      effectivePreference,
    );
    const preferenceChanged =
      effectivePreference !== this.preference || mode !== previousMode;
    this.preference = effectivePreference;
    const dismissed =
      this.state.availableVersion !== undefined &&
      this.dismissedVersion === this.state.availableVersion;
    if (this.requiredFloor) return;
    this.autoUpdater.autoDownload = mode === "in-app" && !dismissed;
    this.autoUpdater.autoInstallOnAppQuit = mode === "in-app" && !dismissed && !this.ignoreStaleDownload;
    if (!preferenceChanged) return;

    const patch: Partial<UpdateState> = {
      mode,
      preference: effectivePreference,
      manualReminder: false,
    };
    if (mode === "manual") {
      if (
        this.state.status === "downloading" ||
        this.state.status === "downloaded"
      ) {
        patch.status = this.state.availableVersion ? "available" : "idle";
        patch.progressPercent = undefined;
      }
      if (this.state.availableVersion) {
        patch.manualReminder = this.manualReminderFor(
          this.state.availableVersion,
        );
      }
    }
    this.setState(patch);
    if (
      checkImmediately &&
      previousMode === "manual" &&
      mode === "in-app"
    ) {
      void this.check().catch(() => undefined);
    }
  }

  setPreference(preference: UpdatePreference): void {
    if (this.requiredFloor) return;
    if (preference !== "automatic" && preference !== "manual") return;
    this.preferenceRevision += 1;
    this.applyPreference(preference, true);
  }

  /** Cancel the transfer and suppress unattended delivery across restarts (#1317). */
  async dismiss(): Promise<void> {
    if (this.requiredFloor) return;
    const version = this.state.availableVersion;
    if (!version) return;
    this.resumeDismissedVersion = undefined;
    this.dismissedVersion = version;
    if (this.state.mode === "in-app") {
      this.autoUpdater.autoDownload = false;
      this.autoUpdater.autoInstallOnAppQuit = false;
    }
    this.setState({
      status:
        this.state.status === "downloading" || this.state.status === "downloaded"
          ? "available"
          : this.state.status,
      progressPercent: undefined,
      dismissed: true,
    });
    if (this.activeDownloadCancellation?.version === version) {
      this.activeDownloadCancellation.cancel();
      this.activeDownloadCancellation = undefined;
    }
    await this.persistDismissedVersionInOrder(version);
  }

  private persistDismissedVersionInOrder(version: string | null): Promise<void> {
    if (!this.persistDismissedVersion) return Promise.resolve();
    const write = this.dismissedVersionPersistence.then(() =>
      this.persistDismissedVersion?.(version),
    );
    this.dismissedVersionPersistence = write.catch((error: unknown) => {
      this.logger.app("updater", "warn", "update dismissal persistence failed", {
        data: { detail: String(error), version },
      });
    });
    return this.dismissedVersionPersistence;
  }

  private trackAutomaticDownload(
    result: Awaited<ReturnType<AppUpdater["checkForUpdates"]>>,
  ): void {
    const downloadPromise = result?.downloadPromise;
    const cancellationToken = result?.cancellationToken;
    if (!downloadPromise || !cancellationToken) return;
    // The engine reuses its download promise until cancellation finishes.
    // Its events own diagnostics; never start a retry on that dying transfer.
    const settled = downloadPromise.then(() => undefined, () => undefined);
    const cancel = () => {
      this.cancelledDownload = settled;
      cancellationToken.cancel();
    };
    const version = result.updateInfo.version;
    if (!this.requiredFloor && this.dismissedVersion === version) cancel();
    else this.activeDownloadCancellation = { version, cancel };
  }

  private attachListeners() {
    if (this.listenersAttached) return;
    this.listenersAttached = true;

    // Do not let cached updates download or install before Host preferences load.
    this.autoUpdater.autoDownload = false;
    this.autoUpdater.autoInstallOnAppQuit = false;
    // electron-updater defaults allowPrerelease=true when the installed
    // version has a prerelease component (e.g. 0.2.0-rc.6). That pins the
    // GitHub provider to the same custom channel ("rc") and never offers a
    // newer stable release such as 0.2.2. Always track GitHub's latest
    // stable release so RC installs can graduate to stable.
    this.autoUpdater.allowPrerelease = false;
    // Only automatic mode may install on quit; manual mode never hands an
    // installer a no-install/portable directory.
    this.autoUpdater.logger = {
      info: (m: unknown) =>
        this.logger.app("updater", "info", "updater diagnostic", {
          data: { detail: String(m) },
        }),
      warn: (m: unknown) =>
        this.logger.app("updater", "warn", "updater diagnostic", {
          data: { detail: String(m) },
        }),
      error: (m: unknown) =>
        this.logger.app("updater", "error", "updater diagnostic", {
          data: { detail: String(m) },
        }),
      debug: (m: unknown) =>
        this.logger.app("updater", "debug", "updater diagnostic", {
          data: { detail: String(m) },
        }),
    };

    this.autoUpdater.on("checking-for-update", () => {
      this.setState({ status: "checking", error: undefined });
    });
    this.autoUpdater.on("update-available", (info: UpdateInfo) => {
      if (this.ignoreStaleDownload) {
        this.autoUpdater.autoDownload = false;
        return;
      }
      if (this.requiredFloor) {
        this.autoUpdater.autoDownload = false;
        this.autoUpdater.autoInstallOnAppQuit = false;
        if (meetsFloor(info.version, this.requiredFloor)) {
          this.setState({ status: "downloading", availableVersion: info.version, progressPercent: 0,
            releaseNotes: this.notesFor(info.version), dismissed: false, manualReminder: false });
        }
        return;
      }
      // Only a fresh in-app offer may undo an explicit dismissal. The engine
      // reads autoDownload synchronously after this event, before check resolves.
      const resume = this.state.mode === "in-app" && this.resumeDismissedVersion === info.version;
      if (this.dismissedVersion && (this.dismissedVersion !== info.version || resume)) {
        this.dismissedVersion = undefined;
        void this.persistDismissedVersionInOrder(null);
      }
      const dismissed = this.dismissedVersion === info.version;
      const automatic = this.state.mode === "in-app" && !dismissed;
      this.autoUpdater.autoDownload = automatic;
      this.autoUpdater.autoInstallOnAppQuit = automatic;
      this.setState({
        status: automatic ? "downloading" : "available",
        availableVersion: info.version,
        releaseNotes: this.notesFor(info.version),
        progressPercent: automatic ? 0 : undefined,
        dismissed,
        manualReminder: automatic
          ? false
          : this.manualReminderFor(info.version),
      });
    });
    this.autoUpdater.on("update-not-available", () => {
      if (this.requiredFloor) return;
      this.reportUpToDate();
      // In-app installs have no newer staged installer after the feed reports
      // current. Keep the differential baselines for the next update. Manual
      // delivery modes may share a cache with an installed NSIS copy.
      if (this.state.mode === "in-app") {
        void this.cacheMaintenance.discardDownloadedInstaller();
      }
    });
    this.autoUpdater.on("download-progress", (progress: ProgressInfo) => {
      if (this.state.mode !== "in-app") return;
      if (this.ignoreStaleDownload || (!this.requiredFloor && this.dismissedVersion === this.state.availableVersion)) return;
      this.setState({
        status: "downloading",
        // Preserve notes already attached when discovery advanced to download.
        releaseNotes:
          this.state.releaseNotes ?? this.notesFor(this.state.availableVersion),
        progressPercent: Math.round(progress.percent),
      });
    });
    this.autoUpdater.on("update-downloaded", (info: UpdateInfo) => {
      if (this.ignoreStaleDownload || (this.requiredFloor && !meetsFloor(info.version, this.requiredFloor))) {
        this.autoUpdater.autoInstallOnAppQuit = false;
        return;
      }
      const dismissed = !this.requiredFloor && this.dismissedVersion === info.version;
      const automatic = Boolean(this.requiredFloor) || (this.state.mode === "in-app" && !dismissed);
      this.activeDownloadCancellation = undefined;
      this.autoUpdater.autoInstallOnAppQuit = automatic;
      this.setState({
        status: automatic ? "downloaded" : "available",
        availableVersion: info.version,
        releaseNotes: this.notesFor(info.version),
        progressPercent: automatic ? 100 : undefined,
        dismissed,
        manualReminder: automatic
          ? false
          : this.manualReminderFor(info.version),
      });
    });
    this.autoUpdater.on("update-cancelled", (info: UpdateInfo) => {
      if (this.activeDownloadCancellation?.version === info.version) {
        this.activeDownloadCancellation = undefined;
      }
    });
    this.autoUpdater.on("error", (error: Error) => {
      if (this.suppressRecoverableAutoError && isRecoverableFeedMissingError(error)) {
        this.logger.app("updater", "info", "updater feed missing; falling back to GitHub releases API", {
          data: { detail: error.message },
        });
        return;
      }
      // Auto checks fail quietly (offline, private repo, rate limits);
      // the renderer only surfaces errors when `manual` is set.
      this.logger.app("updater", "warn", "updater error", { data: String(error) });
      this.setState({ status: "error", error: error.message });
    });
  }

  private setState(patch: Partial<UpdateState>) {
    this.state = { ...this.state, ...patch, manual: this.manualRequested };
    this.send(IPC.event.updatesState, this.state);
  }

  getState(): UpdateState {
    return this.state;
  }

  /**
   * Re-resolve release notes after the product UI locale changes so the
   * banner and Settings → Info stay aligned without a new feed check.
   */
  refreshReleaseNotes(): UpdateState {
    if (!this.state.availableVersion) return this.state;
    const next = this.notesFor(this.state.availableVersion);
    if (next === this.state.releaseNotes) return this.state;
    this.setState({ releaseNotes: next });
    return this.state;
  }

  private reportUpToDate(): UpdateState {
    this.setState({
      status: "up-to-date",
      availableVersion: undefined,
      releaseNotes: undefined,
      progressPercent: undefined,
      manualReminder: false,
      error: undefined,
      releasesUrl: RELEASES_URL,
    });
    return this.state;
  }

  /**
   * Fallback check against our GitHub Releases API when electron-updater's
   * `latest*.yml` metadata is absent (e.g., before the first release or for a
   * release published without auto-update manifests).
   */
  private async checkGitHubReleaseFallback(timeoutMs: number): Promise<UpdateState> {
    const response = await this.fetchImpl(GITHUB_LATEST_RELEASE_API, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "StarAI",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 404) return this.reportUpToDate();
    if (!response.ok) {
      throw new Error(`GitHub releases check failed (HTTP ${response.status})`);
    }
    const payload = (await response.json()) as {
      tag_name?: unknown;
      body?: unknown;
      html_url?: unknown;
      draft?: unknown;
    };
    const tag = typeof payload.tag_name === "string" ? payload.tag_name.trim() : "";
    const latestVersion = tag.replace(/^v/i, "");
    if (!latestVersion || payload.draft === true) return this.reportUpToDate();
    if (compareReleaseVersions(latestVersion, this.state.currentVersion) > 0) {
      if (this.dismissedVersion && this.dismissedVersion !== latestVersion) {
        this.dismissedVersion = undefined;
        void this.persistDismissedVersionInOrder(null);
      }
      const dismissed = this.dismissedVersion === latestVersion;
      const bodyNotes = typeof payload.body === "string" && payload.body.trim() ? payload.body.trim() : undefined;
      this.setState({
        mode: "manual",
        status: "available",
        availableVersion: latestVersion,
        releaseNotes: this.notesFor(latestVersion) ?? bodyNotes,
        releasesUrl: RELEASES_URL,
        progressPercent: undefined,
        dismissed,
        manualReminder: dismissed ? false : this.manualReminderFor(latestVersion),
        error: undefined,
      });
      return this.state;
    }
    return this.reportUpToDate();
  }

  /** User- or schedule-triggered check. Resolves with the settled state. */
  async check(options: { manual?: boolean } = {}): Promise<UpdateState> {
    await this.ensureSettingsLoaded();
    if (this.requiredFloor) {
      if (options.manual && this.state.status === "error") await this.stageRequiredUpdate(this.requiredFloor);
      return this.state;
    }
    this.ignoreStaleDownload = false;
    if (this.state.mode === "disabled") {
      throw new Error("updates are disabled in development builds");
    }
    if (
      this.state.status === "checking" ||
      this.state.status === "downloading" ||
      this.state.status === "downloaded"
    ) {
      return this.state;
    }
    this.manualRequested = Boolean(options.manual);
    const timeoutMs = this.manualRequested
      ? MANUAL_CHECK_TIMEOUT_MS
      : AUTO_CHECK_TIMEOUT_MS;
    this.suppressRecoverableAutoError = this.legacyGitHubFeed;
    try {
      // Capture intent before waiting so a later dismiss() can revoke it.
      this.resumeDismissedVersion = options.manual && this.state.mode === "in-app"
        ? this.dismissedVersion : undefined;
      if (this.cancelledDownload) {
        this.setState({ status: "checking", error: undefined });
        await raceWithTimeout(this.cancelledDownload, timeoutMs, "update cancellation");
        this.cancelledDownload = undefined;
        if (this.disposed || this.requiredFloor || this.ignoreStaleDownload) return this.state;
      }
      // Fire-and-forget relative to boot: callers must not await this from the
      // first-window path. The race only bounds *our* wait; electron-updater
      // may still finish later and emit available/up-to-date.
      const checkPromise = this.autoUpdater.checkForUpdates();
      void checkPromise.then(
        (result) => this.trackAutomaticDownload(result),
        () => undefined,
      );
      await raceWithTimeout(checkPromise, timeoutMs, "update check");
    } catch (error) {
      this.suppressRecoverableAutoError = false;
      if (this.requiredFloor) return this.state;
      if (this.legacyGitHubFeed && isRecoverableFeedMissingError(error)) {
        try {
          return await this.checkGitHubReleaseFallback(timeoutMs);
        } catch (fallbackError) {
          const message =
            fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
          this.logger.app("updater", "warn", "GitHub releases fallback check failed", {
            data: { detail: message },
          });
          this.setState({ status: "error", error: message });
          if (options.manual) throw fallbackError;
          return this.state;
        }
      }
      const timedOut =
        (error as { code?: unknown } | null)?.code === UPDATE_CHECK_TIMEOUT_CODE;
      if (timedOut) {
        if (this.manualRequested) {
          this.setState({ status: "error", error: "update check timed out" });
          throw error;
        }
        // Auto checks fail quietly. Drop "checking" so a 60s GitHub hang
        // cannot skip the next interval or freeze Settings on a spinner.
        // Read through getState(): check() already narrowed this.state.status
        // away from "checking", but the checking-for-update listener can set
        // it during the awaited race.
        if (this.getState().status === "checking") {
          this.setState({ status: "idle", error: undefined });
        }
        return this.state;
      }
      // The 'error' listener already recorded state; rethrow for manual
      // callers so the invoke rejects and the UI can toast it.
      if (options.manual) throw error;
    } finally {
      this.resumeDismissedVersion = undefined;
      this.suppressRecoverableAutoError = false;
    }
    return this.state;
  }

  /** Revalidate the packaged feed and reuse automatic progress and cancellation. */
  async download(): Promise<UpdateState> {
    if (this.requiredFloor) return this.state;
    if (this.state.mode !== "in-app") {
      throw new Error("in-app download is not supported on this install");
    }
    if (this.state.status !== "available") return this.state;
    return this.check({ manual: true });
  }

  /**
   * True once a downloaded update was handed to the platform installer.
   *
   * The NSIS/AppImage installer is spawned before `app.quit()` and gives up
   * after a few seconds when the app is still running, so the quit that follows
   * must not be deferred — including by the explicit-quit confirmation.
   */
  isInstallingUpdate(): boolean {
    return this.installRequested;
  }

  async stageRequiredUpdate(floor: string): Promise<RequiredResult> {
    const canStageWin =
      this.platform === "win32" &&
      this.distribution === "installed" &&
      !this.env.PORTABLE_EXECUTABLE_FILE;
    const canStageMac = this.platform === "darwin" && this.automaticSupported;
    if (!this.isPackaged || (!canStageWin && !canStageMac)) return "unsupported";
    const ready = () => this.state.status === "downloaded" && meetsFloor(this.state.availableVersion, floor);
    this.requiredFloor = floor;
    this.resumeDismissedVersion = undefined;
    this.ignoreStaleDownload = false;
    this.autoUpdater.autoDownload = false;
    this.autoUpdater.autoInstallOnAppQuit = ready();
    const current = () => !this.disposed && this.requiredFloor === floor;
    await this.ensureSettingsLoaded();
    if (!current()) return "failed";
    if (ready()) return "staged";
    this.setState({ mode: "in-app", status: "checking", manualReminder: false, dismissed: false, error: undefined });
    try {
      if (await downloadRequired(this.autoUpdater, floor, current) && ready()) return "staged";
      return "failed";
    } finally {
      if (current() && !ready()) this.setState({ status: "error" });
    }
  }

  clearRequiredUpdate(): void {
    if (!this.requiredFloor) return;
    this.requiredFloor = "";
    this.ignoreStaleDownload = true;
    this.autoUpdater.autoInstallOnAppQuit = false;
    this.setState({ status: "idle", availableVersion: undefined, progressPercent: undefined, error: undefined });
    this.applyPreference(this.preference, false);
  }

  /** Quit and install a downloaded update (in-app mode). */
  install(): void {
    if ((this.state.mode !== "in-app" && !this.requiredFloor) || this.state.status !== "downloaded" ||
        (this.requiredFloor && !meetsFloor(this.state.availableVersion, this.requiredFloor))) {
      throw new Error("no downloaded update to install");
    }
    // Marked before the call: quitAndInstall spawns the installer itself, so
    // the shutdown handler must already know this quit is the update restart.
    this.installRequested = true;
    // Fires 'before-quit' first, so host/sidecar shutdown still runs.
    this.autoUpdater.quitAndInstall(Boolean(this.requiredFloor), true);
  }
  /** Adopt legacy NSIS cache files before the first update check. */
  reclaimRelocatedUpdateCache(): Promise<void> {
    if (this.state.mode === "disabled") return Promise.resolve();
    return this.cacheMaintenance.reclaimLegacyCache();
  }

  async openReleases(): Promise<void> {
    if (this.requiredFloor) return;
    const url = parseAllowedExternalUrl(RELEASES_URL);
    if (!url) throw new Error("DISALLOWED_EXTERNAL_URL");
    await shell.openExternal(url);
  }

  /**
   * Schedule background update feed checks. Never await this from boot: the
   * first check is delayed and time-bounded so a hung feed cannot block the
   * first window or pin the updater on `checking`.
   */
  startAutoCheck() {
    if (this.autoCheckStarted || this.state.mode === "disabled") return;
    this.autoCheckStarted = true;
    void this.ensureSettingsLoaded().then(() => {
      if (this.disposed || this.state.mode === "disabled") return;
      this.initialTimer = setTimeout(() => {
        void this.check().catch(() => undefined);
      }, AUTO_CHECK_INITIAL_DELAY_MS);
      this.intervalTimer = setInterval(() => {
        void this.check().catch(() => undefined);
      }, AUTO_CHECK_INTERVAL_MS);
    });
  }

  dispose() {
    this.disposed = true;
    this.resumeDismissedVersion = undefined;
    if (this.initialTimer) clearTimeout(this.initialTimer);
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    this.initialTimer = null;
    this.intervalTimer = null;
  }
}
