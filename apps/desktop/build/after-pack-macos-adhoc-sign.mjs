import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

const REAL_SIGNING_IDENTITY_PATTERN =
  /"(Developer ID Application|Apple Distribution|Mac Developer|Apple Development):/;

const DEFAULT_BUNDLE_ID = "com.starailink.desktop";

/**
 * Decides whether a packaged macOS `.app` bundle needs post-pack sealing
 * (persistent self-signed TCC identity when configured, or ad-hoc fallback)
 * during `afterPack`.
 *
 * When `electron-builder` runs without an Apple Developer ID certificate, it
 * skips signing completely and leaves the stock linker-signed Electron
 * executable (`Identifier=Electron`, `Info.plist=not bound`,
 * `Sealed Resources=none`).
 *
 *  - When a persistent StarAI self-signed `.p12` certificate is available
 *    (`STARAI_MAC_SELF_SIGN_P12_BASE64`, `STARAI_MAC_SELF_SIGN_P12_FILE`, or
 *    local `.starai-signing/`), we sign every Mach-O and bundle inside-out
 *    under Hardened Runtime with a fixed Designated Requirement
 *    (`identifier "com.starailink.desktop" and certificate leaf = H"<sha1>"`).
 *    That keeps `tccd` permissions (Accessibility / Computer Use, Screen
 *    Recording / Screenshots, Microphone) valid across in-app updates without
 *    requiring an Apple Developer ID or installing any cert in user Keychains.
 *  - Otherwise, we fall back to ad-hoc bundle signing (`codesign --sign -`) so
 *    local contributor builds still unify TCC bundle attribution for that version.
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

/**
 * Resolve optional persistent self-signed PKCS#12 credentials for stable TCC
 * identity across updates.
 */
export function resolveMacSelfSignCredentials({
  env = process.env,
  projectDir = process.cwd(),
  allowLocalLookup = true,
} = {}) {
  if (env.STARAI_MAC_SELF_SIGN_DISABLED === "1") {
    return null;
  }

  const p12Base64 = env.STARAI_MAC_SELF_SIGN_P12_BASE64?.trim() ?? "";
  const envPassword = env.STARAI_MAC_SELF_SIGN_P12_PASSWORD?.trim() ?? "";
  if (p12Base64) {
    if (!envPassword) {
      throw new Error(
        "STARAI_MAC_SELF_SIGN_P12_PASSWORD is required when STARAI_MAC_SELF_SIGN_P12_BASE64 is set",
      );
    }
    return {
      source: "env-base64",
      p12Bytes: Buffer.from(p12Base64, "base64"),
      password: envPassword,
    };
  }

  const explicitFile = env.STARAI_MAC_SELF_SIGN_P12_FILE?.trim() ?? "";
  if (explicitFile) {
    const resolvedFile = path.resolve(projectDir, explicitFile);
    if (!existsSync(resolvedFile)) {
      throw new Error(`STARAI_MAC_SELF_SIGN_P12_FILE does not exist: ${resolvedFile}`);
    }
    const siblingPassFile = resolvedFile.replace(/\.p12$/i, ".pass");
    const password =
      envPassword ||
      (existsSync(siblingPassFile) ? readFileSync(siblingPassFile, "utf8").trim() : "");
    if (!password) {
      throw new Error(
        `Missing password for ${resolvedFile} (set STARAI_MAC_SELF_SIGN_P12_PASSWORD or provide ${siblingPassFile})`,
      );
    }
    return {
      source: "env-file",
      p12Bytes: readFileSync(resolvedFile),
      password,
    };
  }

  if (!allowLocalLookup) {
    return null;
  }

  // Automatic local lookup in `<dir>/.starai-signing/starai-macos-selfsign.p12`
  // walking up from `apps/desktop` to the parent workspace folder.
  let cursor = path.resolve(projectDir);
  for (let depth = 0; depth < 4; depth += 1) {
    const candidateDir = path.join(cursor, ".starai-signing");
    const candidateP12 = path.join(candidateDir, "starai-macos-selfsign.p12");
    const candidatePass = path.join(candidateDir, "starai-macos-selfsign.pass");
    if (existsSync(candidateP12) && existsSync(candidatePass)) {
      const password = readFileSync(candidatePass, "utf8").trim();
      if (password) {
        return {
          source: candidateP12,
          p12Bytes: readFileSync(candidateP12),
          password,
        };
      }
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  return null;
}

/** Detect standalone Mach-O binaries (thin 32/64-bit or Universal Fat Mach-O). */
export function isMachOBinary(filePath) {
  let fd;
  try {
    const stat = lstatSync(filePath);
    if (!stat.isFile() || stat.size < 8) return false;
    fd = openSync(filePath, "r");
    const header = Buffer.alloc(8);
    const bytesRead = readSync(fd, header, 0, 8, 0);
    if (bytesRead < 8) return false;
    const magic = header.readUInt32BE(0);
    if (
      magic === 0xfeedface ||
      magic === 0xcefaedfe ||
      magic === 0xfeedfacf ||
      magic === 0xcffaedfe ||
      magic === 0xcafebabf ||
      magic === 0xbfbafeca
    ) {
      return true;
    }
    // 0xcafebabe is shared by Universal Mach-O and Java bytecode (.class);
    // Universal Mach-O stores architecture count (1..16) in the next uint32.
    if (magic === 0xcafebabe) {
      const nfat = header.readUInt32BE(4);
      return nfat >= 1 && nfat <= 16;
    }
    if (magic === 0xbebafeca) {
      const nfat = header.readUInt32LE(4);
      return nfat >= 1 && nfat <= 16;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function collectMachOFiles(rootDir, { skipBundleDirs = false } = {}) {
  const results = [];
  if (!existsSync(rootDir)) return results;

  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (
          skipBundleDirs &&
          (entry.name.endsWith(".app") || entry.name.endsWith(".framework"))
        ) {
          continue;
        }
        walk(fullPath);
      } else if (entry.isFile() && isMachOBinary(fullPath)) {
        results.push(fullPath);
      }
    }
  }

  walk(rootDir);
  return results;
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

/**
 * Sign a macOS `.app` bundle inside-out using a PKCS#12 self-signed certificate
 * imported into an ephemeral throwaway keychain, pinning the Designated
 * Requirement to `identifier "<bundleId>" and certificate leaf = H"<sha1>"`.
 */
export function signMacAppWithSelfSignedCert({
  appPath,
  bundleId = DEFAULT_BUNDLE_ID,
  entitlementsPath = null,
  entitlementsInheritPath = null,
  credentials,
}) {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "starai-selfsign-"));
  const p12Path = path.join(tempDir, "cert.p12");
  const keychainPath = path.join(tempDir, "signing.keychain-db");
  const keychainPassword = randomBytes(24).toString("hex");

  // codesign still needs this keychain in the search list on some macOS
  // versions. A separate process observes EOF even on SIGKILL of the build.
  const cleanup = watchSigningDirectory(tempDir);
  try {
    writeFileSync(p12Path, credentials.p12Bytes, { mode: 0o600 });
    execFileSync("security", ["create-keychain", "-p", keychainPassword, keychainPath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    execFileSync("security", ["set-keychain-settings", "-lut", "1800", keychainPath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    execFileSync("security", ["unlock-keychain", "-p", keychainPassword, keychainPath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const current = execFileSync("/usr/bin/security", ["list-keychains", "-d", "user"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    }).split(/\r?\n/).map(line => line.trim().replace(/^"|"$/g, "")).filter(Boolean);
    if (!current.includes(keychainPath)) {
      execFileSync("/usr/bin/security", ["list-keychains", "-d", "user", "-s", keychainPath, ...current], {
        stdio: ["ignore", "pipe", "pipe"],
      });
    }
    execFileSync(
      "security",
      [
        "import",
        p12Path,
        "-k",
        keychainPath,
        "-P",
        credentials.password,
        "-T",
        "/usr/bin/codesign",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    execFileSync(
      "security",
      [
        "set-key-partition-list",
        "-S",
        "apple-tool:,apple:,codesign:",
        "-s",
        "-k",
        keychainPassword,
        keychainPath,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    // Omit `-v`: a self-signed certificate is not anchored to Apple's CA, so it
    // appears under "Matching identities" rather than "Valid identities only".
    const identities = execFileSync(
      "security",
      ["find-identity", "-p", "codesigning", keychainPath],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const match = /\b([0-9A-Fa-f]{40})\s+"([^"]+)"/.exec(identities);
    if (!match) {
      throw new Error(`No valid code-signing identity found in imported PKCS#12 (${identities.trim()})`);
    }
    const identitySha1 = match[1].toLowerCase();
    const identityName = match[2];

    const childEntitlements =
      (entitlementsInheritPath && existsSync(entitlementsInheritPath)
        ? entitlementsInheritPath
        : null) ??
      (entitlementsPath && existsSync(entitlementsPath) ? entitlementsPath : null);
    const mainEntitlements =
      entitlementsPath && existsSync(entitlementsPath) ? entitlementsPath : childEntitlements;

    const signTarget = (targetPath, { entitlements = null, designatedRequirement = null } = {}) => {
      const args = ["--force", "--options", "runtime", "--keychain", keychainPath];
      if (entitlements) {
        args.push("--entitlements", entitlements);
      }
      if (designatedRequirement) {
        args.push(`-r=${designatedRequirement}`);
      }
      args.push("--sign", identitySha1, targetPath);
      execFileSync("codesign", args, { stdio: "inherit" });
    };

    // 1. Standalone Mach-O binaries & native Node addons in Contents/Resources
    const resourcesDir = path.join(appPath, "Contents", "Resources");
    for (const file of collectMachOFiles(resourcesDir)) {
      signTarget(file, { entitlements: childEntitlements });
    }

    // 2. Frameworks (nested dylibs/helpers inside each framework first, then the framework)
    const frameworksDir = path.join(appPath, "Contents", "Frameworks");
    if (existsSync(frameworksDir)) {
      const entries = readdirSync(frameworksDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.endsWith(".framework")) continue;
        const fwPath = path.join(frameworksDir, entry.name);
        // Sign nested libraries / helper binaries inside Versions/A/{Libraries,Helpers,Resources}
        for (const subDirName of ["Libraries", "Helpers", "Resources"]) {
          const subDir = path.join(fwPath, "Versions", "A", subDirName);
          for (const nestedMachO of collectMachOFiles(subDir)) {
            signTarget(nestedMachO, { entitlements: childEntitlements });
          }
        }
        signTarget(fwPath);
      }

      // 3. Helper .app bundles in Contents/Frameworks
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.endsWith(".app")) continue;
        const helperPath = path.join(frameworksDir, entry.name);
        const helperResources = path.join(helperPath, "Contents", "Resources");
        for (const nestedMachO of collectMachOFiles(helperResources)) {
          signTarget(nestedMachO, { entitlements: childEntitlements });
        }
        signTarget(helperPath, { entitlements: childEntitlements });
      }

      // Any loose Mach-O binaries directly under Contents/Frameworks
      for (const looseMachO of collectMachOFiles(frameworksDir, { skipBundleDirs: true })) {
        signTarget(looseMachO, { entitlements: childEntitlements });
      }
    }

    // 4. Main application bundle with stable certificate-leaf Designated Requirement
    const designatedRequirement = `designated => identifier "${bundleId}" and certificate leaf = H"${identitySha1}"`;
    console.log(
      `  • signing macOS bundle with persistent self-signed TCC identity  app=${appPath} identity="${identityName}" sha1=${identitySha1}`,
    );
    signTarget(appPath, {
      entitlements: mainEntitlements,
      designatedRequirement,
    });
    execFileSync("codesign", ["--verify", "--deep", "--strict", appPath], {
      stdio: "inherit",
    });
    return { identitySha1, identityName };
  } finally {
    // delete-keychain removes only this entry, preserving concurrent changes.
    try {
      execFileSync("/usr/bin/security", ["delete-keychain", keychainPath], { stdio: "ignore" });
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      console.warn("Retrying temporary signing keychain cleanup in the build guard");
    } finally {
      cleanup.end();
    }
  }
}

function watchSigningDirectory(tempDir) {
  const guard = spawn("/bin/sh", ["-c", `
    /bin/cat >/dev/null
    [ -d "$1" ] || exit 0
    /usr/bin/security delete-keychain "$1/signing.keychain-db" >/dev/null 2>&1 || true
    /bin/rm -f "$1/cert.p12" "$1/signing.keychain-db"
    /bin/rmdir "$1" 2>/dev/null || true
  `, "signing-cleanup", tempDir], {
    detached: true, stdio: ["pipe", "ignore", "ignore"],
    env: { HOME: os.homedir(), PATH: "/usr/bin:/bin" },
  });
  guard.on("error", error => console.warn("Signing cleanup guard failed:", error.code));
  if (!guard.pid) throw new Error("Unable to start signing cleanup guard");
  guard.unref();
  return guard.stdin;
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

  const projectDir = context.packager.projectDir ?? process.cwd();
  const entitlementsRel = macOptions.entitlements;
  const entitlementsInheritRel = macOptions.entitlementsInherit;
  const entitlementsPath =
    typeof entitlementsRel === "string" ? path.resolve(projectDir, entitlementsRel) : null;
  const entitlementsInheritPath =
    typeof entitlementsInheritRel === "string"
      ? path.resolve(projectDir, entitlementsInheritRel)
      : entitlementsPath;

  const selfSignCredentials = resolveMacSelfSignCredentials({
    env: process.env,
    projectDir,
  });
  if (selfSignCredentials) {
    const bundleId = context.packager?.appInfo?.id || DEFAULT_BUNDLE_ID;
    signMacAppWithSelfSignedCert({
      appPath,
      bundleId,
      entitlementsPath,
      entitlementsInheritPath,
      credentials: selfSignCredentials,
    });
    return;
  }

  const hostCorePath = path.join(appPath, "Contents", "Resources", "bin", "pi-desktop-host-core");
  if (existsSync(hostCorePath)) {
    execFileSync("codesign", ["--force", "--sign", "-", hostCorePath], {
      stdio: "inherit",
    });
  }

  const signArgs = ["--force", "--deep", "--sign", "-"];
  if (entitlementsPath && existsSync(entitlementsPath)) {
    signArgs.push("--entitlements", entitlementsPath);
  }
  signArgs.push(appPath);

  console.log(`  • ad-hoc signing macOS bundle for unified TCC identity  app=${appPath}`);
  execFileSync("codesign", signArgs, { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", appPath], { stdio: "inherit" });
}
