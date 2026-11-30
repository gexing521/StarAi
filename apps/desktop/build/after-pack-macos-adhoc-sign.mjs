import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const REAL_SIGNING_IDENTITY_PATTERN =
  /"(Developer ID Application|Apple Distribution|Mac Developer|Apple Development):/;

/**
 * Decides whether a locally packaged macOS `.app` bundle needs an ad-hoc
 * bundle signature during `afterPack`.
 *
 * When `electron-builder` runs on a machine with no Developer ID certificate,
 * it skips signing completely and leaves the stock linker-signed Electron
 * executable (`Identifier=Electron`, `Info.plist=not bound`,
 * `Sealed Resources=none`). On macOS, `tccd` then attributes the main app to
 * `com.starailink.desktop` (bundle ID) while attributing child processes such
 * as `pi-desktop-host-core` to the raw executable path
 * `.../Contents/MacOS/StarAI` (path identity), so granting Accessibility to
 * StarAI in System Settings never authorizes `host-core`.
 *
 * Ad-hoc signing binds `Info.plist` and seals the bundle under
 * `com.starailink.desktop` so TCC attributes both processes to the same bundle
 * identity, while skipping entirely whenever real Developer ID signing is
 * configured or available.
 */
export function shouldAdhocSignMacApp({
  platform = process.platform,
  electronPlatformName,
  macIdentity,
  env = process.env,
  validIdentitiesOutput = "",
}) {
  if (platform !== "darwin" || electronPlatformName !== "darwin") {
    return false;
  }
  if (macIdentity === null) {
    return false;
  }
  if (typeof macIdentity === "string" && macIdentity.trim() !== "" && macIdentity.trim() !== "-") {
    return false;
  }
  if (env.CSC_LINK || env.CSC_NAME || env.APPLE_ID) {
    return false;
  }
  if (env.CSC_IDENTITY_AUTO_DISCOVERY !== "false" && REAL_SIGNING_IDENTITY_PATTERN.test(validIdentitiesOutput)) {
    return false;
  }
  return true;
}

function listCodeSigningIdentities() {
  try {
    return execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return "";
  }
}

export default async function afterPack(context) {
  const macOptions = context?.packager?.platformSpecificBuildOptions ?? {};
  const validIdentitiesOutput =
    process.platform === "darwin" && context?.electronPlatformName === "darwin"
      ? listCodeSigningIdentities()
      : "";

  if (
    !shouldAdhocSignMacApp({
      platform: process.platform,
      electronPlatformName: context?.electronPlatformName,
      macIdentity: macOptions.identity,
      env: process.env,
      validIdentitiesOutput,
    })
  ) {
    return;
  }

  const productFilename = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${productFilename}.app`);
  if (!existsSync(appPath)) {
    return;
  }

  const hostCorePath = path.join(appPath, "Contents", "Resources", "bin", "pi-desktop-host-core");
  if (existsSync(hostCorePath)) {
    execFileSync("codesign", ["--force", "--sign", "-", hostCorePath], {
      stdio: "inherit",
    });
  }

  const projectDir = context.packager.projectDir ?? process.cwd();
  const entitlementsRel = macOptions.entitlements;
  const entitlementsPath =
    typeof entitlementsRel === "string" ? path.resolve(projectDir, entitlementsRel) : null;

  const signArgs = ["--force", "--deep", "--sign", "-"];
  if (entitlementsPath && existsSync(entitlementsPath)) {
    signArgs.push("--entitlements", entitlementsPath);
  }
  signArgs.push(appPath);

  console.log(`  • ad-hoc signing macOS bundle for unified TCC identity  app=${appPath}`);
  execFileSync("codesign", signArgs, { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", appPath], { stdio: "inherit" });
}
