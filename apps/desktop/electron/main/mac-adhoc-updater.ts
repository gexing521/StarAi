/**
 * Quarantine-free in-app macOS `.app` bundle updater for ad-hoc signed builds.
 *
 * Why this exists:
 *  1. `electron-updater`'s stock `MacUpdater` delegates installation to
 *     `Squirrel.Mac` (`electron.autoUpdater`), which validates updates against
 *     the running bundle's designated `SecRequirement`. Without an Apple
 *     Developer ID certificate, ad-hoc signing (`codesign --sign -`) pins that
 *     designated requirement to the exact `cdhash` of the current binary, so
 *     every newer build is rejected by `Squirrel.Mac`.
 *  2. Falling back to browser downloads (`https://starlinkaisite.com/download`)
 *     causes browsers (`LSFileQuarantineEnabled`) to attach
 *     `com.apple.quarantine` to the `.dmg`/`.app`, which triggers macOS
 *     Gatekeeper on every update and forces users into System Settings →
 *     Privacy & Security → "Open Anyway".
 *
 * By downloading the SHA-512-verified `-mac.zip` directly inside `StarAI`
 * (using `electron-updater`'s `BaseUpdater` + differential `.blockmap`
 * transport), extracting via `/usr/bin/ditto -x -k --noqtn`, stripping any
 * residual `com.apple.quarantine` extended attribute, verifying `CFBundleIdentifier`
 * and `codesign --verify --deep --strict`, and atomically swapping the `.app`
 * bundle after graceful shutdown, macOS launches the updated app via
 * LaunchServices without Gatekeeper prompts.
 */
import { execFileSync, spawn } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, statfsSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import electronUpdaterPkg from "electron-updater";
import type { Logger } from "./logger";
import { relocateUpdateCacheBasePath, UPDATE_BLOCKMAP_BASELINE_NAME, UPDATE_MAC_ZIP_BASELINE_NAME } from "./update-cache";
import { consumeMacUpdateAttempt, recordMacUpdateAttempt } from "./mac-update-recovery.ts";

const { BaseUpdater } = electronUpdaterPkg;

const DEFAULT_BUNDLE_ID = "com.starailink.desktop";

export type MacSelfUpdateTarget = {
  bundlePath: string;
  parentDir: string;
  bundleId: string;
  directlyWritable: boolean;
};

export type ResolveMacSelfUpdateOptions = {
  execPath?: string;
  bundlePath?: string | null;
  checkFilesystem?: boolean;
};

/** Extract `<Bundle>.app` from `<Bundle>.app/Contents/MacOS/<Executable>`. */
export function deriveMacBundlePathFromExecPath(execPath: string): string | null {
  if (!execPath) return null;
  const normalized = resolve(execPath);
  const macosDir = dirname(normalized);
  const contentsDir = dirname(macosDir);
  const bundleDir = dirname(contentsDir);
  if (
    basename(macosDir) !== "MacOS" ||
    basename(contentsDir) !== "Contents" ||
    !bundleDir.toLowerCase().endsWith(".app")
  ) {
    return null;
  }
  return bundleDir;
}

function readBundleIdentifier(bundlePath: string): string {
  try {
    const plist = readFileSync(join(bundlePath, "Contents", "Info.plist"), "utf8");
    const match = /<key>\s*CFBundleIdentifier\s*<\/key>\s*<string>\s*([^<\s]+)\s*<\/string>/.exec(
      plist,
    );
    if (match?.[1]) return match[1].trim();
  } catch {
    // Fall back to StarAI's canonical bundle identifier when running against
    // a synthetic bundle fixture without an XML Info.plist.
  }
  return DEFAULT_BUNDLE_ID;
}

/**
 * Resolve the installed `.app` bundle eligible for in-place macOS self-update.
 *
 * Rejects:
 *  - Unwrapped binaries (e.g. `electron` dev binary or `node` test runner)
 *  - App Translocation mounts (`/AppTranslocation/`), which are random
 *    read-only mounts of quarantined apps run directly from Downloads
 *  - SIP-protected `/System` locations
 *  - Mounted read-only disk images (`.dmg` under `/Volumes/...` or `EROFS`)
 */
export function resolveMacSelfUpdateTarget(
  options: ResolveMacSelfUpdateOptions = {},
): MacSelfUpdateTarget | null {
  if (options.bundlePath === null) return null;
  const rawBundlePath =
    typeof options.bundlePath === "string" && options.bundlePath.trim()
      ? resolve(options.bundlePath)
      : deriveMacBundlePathFromExecPath(options.execPath ?? process.execPath);
  if (!rawBundlePath || !rawBundlePath.toLowerCase().endsWith(".app")) {
    return null;
  }
  if (
    rawBundlePath.includes("/AppTranslocation/") ||
    rawBundlePath === "/System" ||
    rawBundlePath.startsWith("/System/")
  ) {
    return null;
  }

  const parentDir = dirname(rawBundlePath);
  let directlyWritable = true;

  if (options.checkFilesystem !== false) {
    if (!existsSync(rawBundlePath)) return null;
    try {
      accessSync(parentDir, constants.W_OK);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EROFS" || rawBundlePath.startsWith("/Volumes/")) {
        return null;
      }
      try {
        const stats = statfsSync(parentDir);
        if (Number(stats.bavail) <= 0) return null;
      } catch {
        return null;
      }
      if (code !== "EACCES" && code !== "EPERM") {
        return null;
      }
      // Standard non-admin macOS account with StarAI installed in `/Applications`:
      // interactive restarts can still complete via macOS administrator elevation.
      directlyWritable = false;
    }
  }

  return {
    bundlePath: rawBundlePath,
    parentDir,
    bundleId: readBundleIdentifier(rawBundlePath),
    directlyWritable,
  };
}

export type ResolvedMacFeedFile = {
  url: URL;
  info: {
    url: string;
    size?: number;
    sha2?: string;
    sha512: string;
    blockMapSize?: number;
    isAdminRightsRequired?: boolean;
  };
};

/**
 * Filter macOS feed assets for the host CPU architecture.
 * Prefers `arm64` on Apple Silicon (including Rosetta-translated processes)
 * and excludes `arm64` assets on Intel Macs.
 */
export function filterMacUpdateFilesForArch<T extends ResolvedMacFeedFile>(
  files: readonly T[],
  isArm64Mac: boolean,
): T[] {
  const isArm64File = (file: T) =>
    file.url.pathname.includes("arm64") || Boolean(file.info.url?.includes("arm64"));
  if (isArm64Mac && files.some(isArm64File)) {
    return files.filter((file) => isArm64File(file));
  }
  return files.filter((file) => !isArm64File(file));
}

export function selectMacZipUpdateFile<T extends ResolvedMacFeedFile>(
  files: readonly T[],
  isArm64Mac: boolean,
): T | null {
  const archFiles = filterMacUpdateFilesForArch(files, isArm64Mac);
  const zipFiles = archFiles.filter((file) =>
    file.url.pathname.toLowerCase().endsWith(".zip") ||
    file.info.url.toLowerCase().endsWith(".zip"),
  );
  return zipFiles[0] ?? null;
}

export function detectArm64Mac(): boolean {
  if (process.arch === "arm64") return true;
  if (process.platform !== "darwin") return false;
  try {
    const translated = execFileSync("sysctl", ["-n", "sysctl.proc_translated"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (translated === "1") return true;
  } catch {
    // Not running under Rosetta or sysctl key absent on Intel hardware.
  }
  return false;
}

/**
 * Self-contained POSIX shell script executed in a detached process after
 * `quitAndInstall` or `autoInstallOnAppQuit`.
 *
 * All paths and flags arrive via environment variables so special characters,
 * spaces, or CJK directory names are never interpolated into shell syntax.
 */
export const MAC_BUNDLE_UPDATE_SCRIPT = `
set -eu
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"

if [ -n "\${STARAI_UPDATE_LOG:-}" ]; then
  mkdir -p "$(dirname "$STARAI_UPDATE_LOG")" 2>/dev/null || true
  if ( : >>"$STARAI_UPDATE_LOG" ) 2>/dev/null; then
    exec >>"$STARAI_UPDATE_LOG" 2>&1
  fi
fi

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] starting macOS update target=$STARAI_UPDATE_TARGET zip=$STARAI_UPDATE_ZIP"

if [ -n "\${STARAI_UPDATE_PID:-}" ]; then
  attempts=0
  while kill -0 "$STARAI_UPDATE_PID" 2>/dev/null; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 300 ]; then
      echo "timed out waiting for pid $STARAI_UPDATE_PID to exit; aborting update"
      exit 1
    fi
    sleep 0.2
  done
fi

WORK_DIR=""
ELEVATED_HELPER=""
BACKUP_APP=""
cleanup() {
  status=$?
  trap - EXIT INT TERM
  if [ -n "$WORK_DIR" ]; then rm -rf "$WORK_DIR" 2>/dev/null || true; fi
  if [ -n "$ELEVATED_HELPER" ]; then rm -f "$ELEVATED_HELPER" 2>/dev/null || true; fi
  if [ "$status" -ne 0 ]; then
    # Never discard the only remaining copy of the installed application.
    if [ -d "$BACKUP_APP" ] && [ ! -e "$STARAI_UPDATE_TARGET" ]; then
      mv "$BACKUP_APP" "$STARAI_UPDATE_TARGET" || true
    fi
    if [ "$STARAI_UPDATE_RELAUNCH" = "1" ] && [ -d "$STARAI_UPDATE_TARGET" ]; then
      echo "update failed; reopening the installed application for recovery"
      /usr/bin/open -n "$STARAI_UPDATE_TARGET" || true
    fi
  fi
  exit "$status"
}
# Only reopen after the old process has exited, never on a passive quit.
trap cleanup EXIT
trap 'exit 1' INT TERM
mkdir -p "$STARAI_UPDATE_STAGE_ROOT"
WORK_DIR="$(mktemp -d "$STARAI_UPDATE_STAGE_ROOT/mac-stage.XXXXXX")"

/usr/bin/ditto -x -k --noqtn "$STARAI_UPDATE_ZIP" "$WORK_DIR"

TARGET_BASENAME="$(basename "$STARAI_UPDATE_TARGET")"
EXTRACTED_APP=""
if [ -d "$WORK_DIR/$TARGET_BASENAME" ]; then
  EXTRACTED_APP="$WORK_DIR/$TARGET_BASENAME"
else
  for candidate in "$WORK_DIR"/*.app; do
    if [ -d "$candidate" ]; then
      EXTRACTED_APP="$candidate"
      break
    fi
  done
fi

if [ -z "$EXTRACTED_APP" ] || [ ! -d "$EXTRACTED_APP" ]; then
  echo "no .app bundle found in $STARAI_UPDATE_ZIP"
  exit 1
fi

/usr/bin/xattr -dr com.apple.quarantine "$EXTRACTED_APP" 2>/dev/null || true

if [ -n "\${STARAI_UPDATE_BUNDLE_ID:-}" ]; then
  ACTUAL_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$EXTRACTED_APP/Contents/Info.plist" 2>/dev/null || true)"
  if [ "$ACTUAL_ID" != "$STARAI_UPDATE_BUNDLE_ID" ]; then
    echo "bundle identifier mismatch: expected $STARAI_UPDATE_BUNDLE_ID, got $ACTUAL_ID"
    exit 1
  fi
fi

/usr/bin/codesign --verify --deep --strict "$EXTRACTED_APP"

PARENT_DIR="$(dirname "$STARAI_UPDATE_TARGET")"
STAGE_APP="$PARENT_DIR/.\${TARGET_BASENAME}.new.$$"
BACKUP_APP="$PARENT_DIR/.\${TARGET_BASENAME}.bak.$$"
ORIG_OWNER="$(stat -f '%u:%g' "$STARAI_UPDATE_TARGET" 2>/dev/null || echo "$(id -u):$(id -g)")"

swap_direct() {
  rm -rf "$STAGE_APP" "$BACKUP_APP" 2>/dev/null || true
  if ! mv "$EXTRACTED_APP" "$STAGE_APP" 2>/dev/null; then
    /usr/bin/ditto --noqtn "$EXTRACTED_APP" "$STAGE_APP" || {
      rm -rf "$STAGE_APP" 2>/dev/null || true
      return 1
    }
  fi
  /usr/bin/xattr -dr com.apple.quarantine "$STAGE_APP" 2>/dev/null || true
  if [ -e "$STARAI_UPDATE_TARGET" ]; then
    if ! mv "$STARAI_UPDATE_TARGET" "$BACKUP_APP"; then
      # Preserve the extracted copy for an interactive retry with approval.
      if [ ! -e "$EXTRACTED_APP" ]; then mv "$STAGE_APP" "$EXTRACTED_APP" || exit 1; fi
      rm -rf "$STAGE_APP" 2>/dev/null || true
      return 1
    fi
  fi
  if ! mv "$STAGE_APP" "$STARAI_UPDATE_TARGET"; then
    if [ -e "$BACKUP_APP" ] && [ ! -e "$STARAI_UPDATE_TARGET" ]; then
      mv "$BACKUP_APP" "$STARAI_UPDATE_TARGET" 2>/dev/null || true
    fi
    rm -rf "$STAGE_APP" 2>/dev/null || true
    exit 1
  fi
  /usr/bin/xattr -dr com.apple.quarantine "$STARAI_UPDATE_TARGET" 2>/dev/null || true
  return 0
}

swap_elevated() {
  ELEVATED_HELPER="$(mktemp "/tmp/starai-mac-update.XXXXXX")"
  cat >"$ELEVATED_HELPER" <<'EOS'
set -eu
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"
EXTRACTED_APP="$1"
TARGET_APP="$2"
STAGE_APP="$3"
BACKUP_APP="$4"
ORIG_OWNER="$5"
GUI_UID="$6"
RELAUNCH="$7"

rm -rf "$STAGE_APP" "$BACKUP_APP" 2>/dev/null || true
/usr/bin/ditto --noqtn "$EXTRACTED_APP" "$STAGE_APP"
/usr/sbin/chown -R "$ORIG_OWNER" "$STAGE_APP" 2>/dev/null || true
/usr/bin/xattr -dr com.apple.quarantine "$STAGE_APP" 2>/dev/null || true
if [ -e "$TARGET_APP" ]; then
  mv "$TARGET_APP" "$BACKUP_APP"
fi
if ! mv "$STAGE_APP" "$TARGET_APP"; then
  if [ -e "$BACKUP_APP" ] && [ ! -e "$TARGET_APP" ]; then
    mv "$BACKUP_APP" "$TARGET_APP" 2>/dev/null || true
  fi
  rm -rf "$STAGE_APP" 2>/dev/null || true
  exit 1
fi
/usr/bin/xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true
# Launch in the requesting user's GUI session, never as the administrator.
# Keep the same authorization to undo the swap if LaunchServices refuses it.
if [ "$RELAUNCH" = "1" ] && ! /bin/launchctl asuser "$GUI_UID" /usr/bin/sudo -u "#$GUI_UID" /usr/bin/open -n "$TARGET_APP"; then
  if [ -d "$BACKUP_APP" ] && mv "$TARGET_APP" "$STAGE_APP"; then
    if mv "$BACKUP_APP" "$TARGET_APP"; then
      rm -rf "$STAGE_APP" 2>/dev/null || true
    else
      mv "$STAGE_APP" "$TARGET_APP" || true
    fi
  fi
  exit 1
fi
rm -rf "$BACKUP_APP" 2>/dev/null || true
EOS
  chmod 700 "$ELEVATED_HELPER"
  /usr/bin/osascript - "$ELEVATED_HELPER" "$EXTRACTED_APP" "$STARAI_UPDATE_TARGET" "$STAGE_APP" "$BACKUP_APP" "$ORIG_OWNER" "$(id -u)" "$STARAI_UPDATE_RELAUNCH" <<'APPLESCRIPT'
on run argv
  set cmd to "/bin/sh"
  repeat with arg in argv
    set cmd to cmd & " " & quoted form of arg
  end repeat
  do shell script cmd with administrator privileges
end run
APPLESCRIPT
}

if ! swap_direct; then
  if [ "\${STARAI_UPDATE_ALLOW_ELEVATION:-0}" = "1" ]; then
    echo "direct bundle swap lacked permission; requesting macOS administrator elevation"
    swap_elevated
    STARAI_UPDATE_RELAUNCH=0
  else
    echo "direct bundle swap failed during silent quit; keeping existing app and staged archive"
    exit 1
  fi
fi

if [ "$STARAI_UPDATE_RELAUNCH" = "1" ] && ! /usr/bin/open -n "$STARAI_UPDATE_TARGET"; then
  # A failed LaunchServices handoff must not consume the previous writable bundle.
  if [ -d "$BACKUP_APP" ] && mv "$STARAI_UPDATE_TARGET" "$STAGE_APP"; then
    if mv "$BACKUP_APP" "$STARAI_UPDATE_TARGET"; then
      rm -rf "$STAGE_APP" 2>/dev/null || true
    else
      mv "$STAGE_APP" "$STARAI_UPDATE_TARGET" || true
    fi
  fi
  exit 1
fi
rm -rf "$BACKUP_APP" 2>/dev/null || true
# Only a successful swap can replace the installed differential baseline.
# A hard link avoids duplicating the archive and survives pending cleanup.
if [ "\${STARAI_UPDATE_CACHE_BASELINE:-0}" = "1" ]; then
  if ! (ln "$STARAI_UPDATE_ZIP" "$WORK_DIR/installed.zip" &&
        rm -f "$STARAI_UPDATE_STAGE_ROOT/${UPDATE_BLOCKMAP_BASELINE_NAME}" &&
        mv -f "$WORK_DIR/installed.zip" "$STARAI_UPDATE_STAGE_ROOT/${UPDATE_MAC_ZIP_BASELINE_NAME}"); then
    echo "could not promote macOS differential baseline; full downloads remain available"
  fi
fi
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] update installed to $STARAI_UPDATE_TARGET"
`;

export type MacBundleUpdateEnvInput = {
  pid: number;
  zipPath: string;
  targetBundlePath: string;
  bundleId: string;
  stageRoot: string;
  relaunch: boolean;
  allowElevation: boolean;
  cacheBaseline?: boolean;
  logPath?: string;
  baseEnv?: NodeJS.ProcessEnv;
};

export function buildMacBundleUpdateEnv(input: MacBundleUpdateEnvInput): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(input.baseEnv ?? process.env) };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  env.STARAI_UPDATE_PID = input.pid > 0 ? String(input.pid) : "";
  env.STARAI_UPDATE_ZIP = input.zipPath;
  env.STARAI_UPDATE_TARGET = input.targetBundlePath;
  env.STARAI_UPDATE_BUNDLE_ID = input.bundleId;
  env.STARAI_UPDATE_STAGE_ROOT = input.stageRoot;
  env.STARAI_UPDATE_RELAUNCH = input.relaunch ? "1" : "0";
  env.STARAI_UPDATE_ALLOW_ELEVATION = input.allowElevation ? "1" : "0";
  env.STARAI_UPDATE_CACHE_BASELINE = input.cacheBaseline === false ? "0" : "1";
  if (input.logPath) {
    env.STARAI_UPDATE_LOG = input.logPath;
  } else {
    delete env.STARAI_UPDATE_LOG;
  }
  return env;
}

export type AdhocMacUpdaterOptions = {
  baseCachePath?: string | null;
  target?: MacSelfUpdateTarget | null;
  isArm64Mac?: () => boolean;
  logger?: Logger;
  spawnInstaller?: (env: NodeJS.ProcessEnv) => void;
};

/**
 * In-app macOS updater backed by `electron-updater`'s `BaseUpdater` transport,
 * checksum verification, and `.blockmap` differential downloader, without
 * `Squirrel.Mac`'s Developer ID signature requirement.
 */
export class AdhocMacUpdater extends BaseUpdater {
  private readonly explicitTarget?: MacSelfUpdateTarget | null;
  private readonly isArm64MacFn: () => boolean;
  private readonly appLogger?: Logger;
  private readonly spawnInstallerFn?: (env: NodeJS.ProcessEnv) => void;

  constructor(options: AdhocMacUpdaterOptions = {}, appAdapter?: unknown) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    super(null, appAdapter as any);
    if (options.baseCachePath) {
      relocateUpdateCacheBasePath(this.app, options.baseCachePath);
    }
    this.explicitTarget = options.target;
    this.isArm64MacFn = options.isArm64Mac ?? detectArm64Mac;
    this.appLogger = options.logger;
    this.spawnInstallerFn = options.spawnInstaller;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected async doDownloadUpdate(downloadUpdateOptions: any): Promise<string[]> {
    const provider = downloadUpdateOptions.updateInfoAndProvider.provider;
    const resolvedFiles: ResolvedMacFeedFile[] = provider.resolveFiles(
      downloadUpdateOptions.updateInfoAndProvider.info,
    );
    const isArm64 = this.isArm64MacFn();
    const zipFileInfo = selectMacZipUpdateFile(resolvedFiles, isArm64);
    if (!zipFileInfo) {
      const err = new Error(
        `macOS ZIP update archive not found in feed for arch=${isArm64 ? "arm64" : "x64"}`,
      ) as Error & { code?: string };
      err.code = "ERR_UPDATER_ZIP_FILE_NOT_FOUND";
      throw err;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this as any).executeDownload({
      fileExtension: "zip",
      fileInfo: zipFileInfo,
      downloadUpdateOptions,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      task: async (destinationFile: string, downloadOptions: any) => {
        const cacheDir = this.downloadedUpdateHelper?.cacheDir;
        const baselineZipPath = cacheDir
          ? join(cacheDir, UPDATE_MAC_ZIP_BASELINE_NAME)
          : null;
        const canDifferential =
          Boolean(baselineZipPath && existsSync(baselineZipPath)) &&
          !downloadUpdateOptions.disableDifferentialDownload;

        let needFullDownload = true;
        if (canDifferential) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          needFullDownload = await (this as any).differentialDownloadInstaller(
            zipFileInfo,
            downloadUpdateOptions,
            destinationFile,
            provider,
            UPDATE_MAC_ZIP_BASELINE_NAME,
          );
        }
        if (needFullDownload) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await (this as any).httpExecutor.download(
            zipFileInfo.url,
            destinationFile,
            downloadOptions,
          );
        }
        // AppUpdater otherwise promotes the pending map on download, before
        // the ZIP is installed. The next delta can fetch the installed map.
        await rm(join(dirname(destinationFile), UPDATE_BLOCKMAP_BASELINE_NAME), { force: true });
      },
    });
  }

  override quitAndInstall(isSilent = false, isForceRunAfter = false): void {
    if (this.quitAndInstallCalled) return;
    const shouldForceRun = isSilent ? isForceRunAfter : this.autoRunAppAfterInstall;
    const isInstalled = this.install(isSilent, shouldForceRun);
    if (isInstalled) {
      setImmediate(() => {
        this.app.quit();
      });
    } else {
      this.quitAndInstallCalled = false;
    }
  }

  protected doInstall(options: { isSilent: boolean; isForceRunAfter: boolean }): boolean {
    const installerPath = this.installerPath;
    try {
      if (!installerPath || !statSync(installerPath, { throwIfNoEntry: false })?.isFile()) {
        throw new Error("No downloaded macOS update archive available to install");
      }
      accessSync(installerPath, constants.R_OK);
    } catch (error) {
      this.dispatchError(error instanceof Error ? error : new Error(String(error)));
      return false;
    }
    const target =
      this.explicitTarget !== undefined
        ? this.explicitTarget
        : resolveMacSelfUpdateTarget();
    if (!target) {
      this.dispatchError(
        new Error("Current macOS app location does not support in-place bundle replacement"),
      );
      return false;
    }

    if (!target.directlyWritable && options.isSilent && !options.isForceRunAfter) return false;
    const cacheDir = this.downloadedUpdateHelper?.cacheDir ?? dirname(dirname(installerPath));
    const env = buildMacBundleUpdateEnv({
      pid: process.pid,
      zipPath: installerPath,
      targetBundlePath: target.bundlePath,
      bundleId: target.bundleId,
      stageRoot: cacheDir,
      cacheBaseline: !this.disableDifferentialDownload,
      relaunch: Boolean(options.isForceRunAfter),
      // Allow interactive macOS administrator prompt when the user explicitly
      // chose "Restart to update" (or during a mandatory boot upgrade), never
      // on a passive Cmd+Q quit.
      allowElevation: Boolean(options.isForceRunAfter) || !options.isSilent,
      logPath: join(cacheDir, "mac-updater.log"),
    });

    // A subsequent launch of this same version needs recovery, not another
    // automatic mandatory handoff. A successful upgrade has a different version.
    recordMacUpdateAttempt(this.app.userDataPath, this.app.version);
    try {
      if (this.spawnInstallerFn) {
        this.spawnInstallerFn(env);
      } else {
        const child = spawn("/bin/sh", ["-c", MAC_BUNDLE_UPDATE_SCRIPT], {
          detached: true,
          stdio: "ignore",
          env,
        });
        child.once("error", (err) => this.appLogger?.app("updater", "warn", "macOS installer failed to start", {
          data: { detail: err.message },
        }));
        if (!child.pid) throw new Error("Unable to start macOS update helper");
        child.unref();
      }
      return true;
    } catch (error) {
      consumeMacUpdateAttempt(this.app.userDataPath, this.app.version);
      this.dispatchError(error instanceof Error ? error : new Error(String(error)));
      return false;
    }
  }
}
