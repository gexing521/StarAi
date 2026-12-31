import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  isMachOBinary,
  resolveMacSelfSignCredentials,
  shouldAdhocSignMacApp,
  signMacAppWithSelfSignedCert,
} from "../build/after-pack-macos-adhoc-sign.mjs";

test("shouldAdhocSignMacApp signs local unsigned macOS builds and skips CI/real-cert/non-macOS builds", () => {
  assert.equal(
    shouldAdhocSignMacApp({
      platform: "darwin",
      electronPlatformName: "darwin",
      macIdentity: undefined,
      env: {},
      validIdentitiesOutput: "     0 valid identities found\n",
    }),
    true,
    "unsigned local macOS build with no signing identities should be ad-hoc signed",
  );

  assert.equal(
    shouldAdhocSignMacApp({
      platform: "linux",
      electronPlatformName: "linux",
      macIdentity: undefined,
      env: {},
      validIdentitiesOutput: "",
    }),
    false,
    "non-macOS platforms must be skipped",
  );

  assert.equal(
    shouldAdhocSignMacApp({
      platform: "darwin",
      electronPlatformName: "mas",
      macIdentity: undefined,
      env: {},
      validIdentitiesOutput: "",
    }),
    false,
    "MAS packaging must not be ad-hoc signed",
  );

  assert.equal(
    shouldAdhocSignMacApp({
      platform: "darwin",
      electronPlatformName: "darwin",
      macIdentity: null,
      env: {},
      validIdentitiesOutput: "",
    }),
    false,
    "explicit identity=null must remain unsigned",
  );

  assert.equal(
    shouldAdhocSignMacApp({
      platform: "darwin",
      electronPlatformName: "darwin",
      macIdentity: "XingYu Liu (DUV63RKYTW)",
      env: {},
      validIdentitiesOutput: "",
    }),
    false,
    "explicit Developer ID identity must be left to electron-builder signing",
  );

  assert.equal(
    shouldAdhocSignMacApp({
      platform: "darwin",
      electronPlatformName: "darwin",
      macIdentity: undefined,
      env: { APPLE_ID: "dev@example.com" },
      validIdentitiesOutput: "",
    }),
    false,
    "notarized CI builds must skip ad-hoc signing",
  );

  assert.equal(
    shouldAdhocSignMacApp({
      platform: "darwin",
      electronPlatformName: "darwin",
      macIdentity: undefined,
      env: {},
      validIdentitiesOutput:
        '  1) ABCDEF123456 "Developer ID Application: Example Corp (TEAMID1234)"\n     1 valid identities found\n',
    }),
    false,
    "machines with a valid Developer ID certificate must use electron-builder signing",
  );

  assert.equal(
    shouldAdhocSignMacApp({
      platform: "darwin",
      electronPlatformName: "darwin",
      env: { CSC_IDENTITY_AUTO_DISCOVERY: "false" },
      validIdentitiesOutput: '"Developer ID Application: Example Corp (TEAMID1234)"',
    }),
    true,
    "manual releases must be sealed when certificate discovery is disabled",
  );
});

test("resolveMacSelfSignCredentials resolves env base64, local .starai-signing directory, and rejects missing password", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "starai-selfsign-creds-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  assert.equal(
    resolveMacSelfSignCredentials({ env: {}, projectDir: root, allowLocalLookup: true }),
    null,
  );

  assert.throws(
    () =>
      resolveMacSelfSignCredentials({
        env: { STARAI_MAC_SELF_SIGN_P12_BASE64: Buffer.from("p12-bytes").toString("base64") },
        projectDir: root,
        allowLocalLookup: false,
      }),
    /STARAI_MAC_SELF_SIGN_P12_PASSWORD is required/,
  );

  const fromEnv = resolveMacSelfSignCredentials({
    env: {
      STARAI_MAC_SELF_SIGN_P12_BASE64: Buffer.from("p12-bytes").toString("base64"),
      STARAI_MAC_SELF_SIGN_P12_PASSWORD: "secret",
    },
    projectDir: root,
    allowLocalLookup: false,
  });
  assert.equal(fromEnv?.source, "env-base64");
  assert.equal(fromEnv?.password, "secret");
  assert.deepEqual(fromEnv?.p12Bytes, Buffer.from("p12-bytes"));

  const signingDir = join(root, ".starai-signing");
  const nestedDesktopDir = join(root, "repo", "apps", "desktop");
  await mkdir(signingDir, { recursive: true });
  await mkdir(nestedDesktopDir, { recursive: true });
  await writeFile(join(signingDir, "starai-macos-selfsign.p12"), "local-p12");
  await writeFile(join(signingDir, "starai-macos-selfsign.pass"), "local-pass\n");

  const fromLocal = resolveMacSelfSignCredentials({
    env: {},
    projectDir: nestedDesktopDir,
    allowLocalLookup: true,
  });
  assert.equal(fromLocal?.password, "local-pass");
  assert.deepEqual(fromLocal?.p12Bytes, Buffer.from("local-p12"));

  assert.equal(
    resolveMacSelfSignCredentials({
      env: { STARAI_MAC_SELF_SIGN_DISABLED: "1" },
      projectDir: nestedDesktopDir,
      allowLocalLookup: true,
    }),
    null,
  );
});

test("isMachOBinary distinguishes Mach-O and Fat binaries from Java .class files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "starai-macho-check-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const macho64 = join(root, "thin64");
  const fatMachO = join(root, "universal");
  const javaClass = join(root, "Demo.class");
  const textFile = join(root, "readme.txt");

  const b64 = Buffer.alloc(16);
  b64.writeUInt32BE(0xcffaedfe, 0);
  await writeFile(macho64, b64);

  const bFat = Buffer.alloc(16);
  bFat.writeUInt32BE(0xcafebabe, 0);
  bFat.writeUInt32BE(2, 4); // 2 architectures (arm64 + x86_64)
  await writeFile(fatMachO, bFat);

  const bJava = Buffer.alloc(16);
  bJava.writeUInt32BE(0xcafebabe, 0);
  bJava.writeUInt32BE(55, 4); // Java 11 class file major version > 16
  await writeFile(javaClass, bJava);

  await writeFile(textFile, "not a binary");

  assert.equal(isMachOBinary(macho64), true);
  assert.equal(isMachOBinary(fatMachO), true);
  assert.equal(isMachOBinary(javaClass), false);
  assert.equal(isMachOBinary(textFile), false);
});

test(
  "signMacAppWithSelfSignedCert produces a stable certificate-leaf TCC identity across versions without polluting user keychains",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "starai-selfsign-e2e-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    const certDir = join(root, "cert");
    const genScript = fileURLToPath(
      new URL("../../../scripts/generate-macos-selfsign-cert.sh", import.meta.url),
    );
    execFileSync(genScript, [certDir], { stdio: "pipe" });

    const p12Base64 = (await readFile(join(certDir, "starai-macos-selfsign.p12.base64"), "utf8")).trim();
    const password = (await readFile(join(certDir, "starai-macos-selfsign.pass"), "utf8")).trim();
    const expectedSha1 = (await readFile(join(certDir, "starai-macos-selfsign.sha1"), "utf8")).trim();

    const credentials = resolveMacSelfSignCredentials({
      env: {
        STARAI_MAC_SELF_SIGN_P12_BASE64: p12Base64,
        STARAI_MAC_SELF_SIGN_P12_PASSWORD: password,
      },
      projectDir: root,
      allowLocalLookup: false,
    });
    assert.ok(credentials);

    const beforeKeychains = execFileSync("security", ["list-keychains", "-d", "user"], {
      encoding: "utf8",
    });

    const entitlementsPath = fileURLToPath(
      new URL("../build/entitlements.mac.plist", import.meta.url),
    );

    for (const ver of ["0.0.30", "0.0.31"]) {
      const appDir = join(root, ver, "StarAI.app");
      await mkdir(join(appDir, "Contents", "MacOS"), { recursive: true });
      await mkdir(join(appDir, "Contents", "Resources", "bin"), { recursive: true });
      await writeFile(
        join(appDir, "Contents", "Info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>StarAI</string>
  <key>CFBundleIdentifier</key><string>com.starailink.desktop</string>
  <key>CFBundleName</key><string>StarAI</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${ver}</string>
  <key>CFBundleVersion</key><string>${ver}</string>
</dict></plist>`,
      );
      const src = join(root, `main-${ver}.c`);
      await writeFile(src, `#include <stdio.h>\nint main(void){puts("${ver}");return 0;}\n`);
      execFileSync("clang", [src, "-o", join(appDir, "Contents", "MacOS", "StarAI")]);
      execFileSync("clang", [src, "-o", join(appDir, "Contents", "Resources", "bin", "pi-desktop-host-core")]);

      const result = signMacAppWithSelfSignedCert({
        appPath: appDir,
        bundleId: "com.starailink.desktop",
        entitlementsPath,
        entitlementsInheritPath: entitlementsPath,
        credentials,
      });
      assert.equal(result.identitySha1, expectedSha1);
    }

    const afterKeychains = execFileSync("security", ["list-keychains", "-d", "user"], {
      encoding: "utf8",
    });
    assert.equal(afterKeychains, beforeKeychains, "ephemeral signing keychain must not remain registered");

    const v30App = join(root, "0.0.30", "StarAI.app");
    const v31App = join(root, "0.0.31", "StarAI.app");
    const drOutput = execFileSync("codesign", ["-dr", "-", v30App], { encoding: "utf8" });
    const expectedReq = `identifier "com.starailink.desktop" and certificate leaf = H"${expectedSha1}"`;
    assert.ok(drOutput.includes(expectedReq), drOutput);

    // Confirm v0.0.31 (with a different binary CDHash) satisfies v0.0.30's TCC Designated Requirement!
    execFileSync("codesign", ["--verify", "--deep", "--strict", `-R=${expectedReq}`, v31App]);
  },
);

test(
  "a killed signing process leaves no temporary files or user search-list entry",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "starai-interrupted-sign-"));
    const list = () => execFileSync("/usr/bin/security", ["list-keychains", "-d", "user"], { encoding: "utf8" });
    const before = list();
    t.after(async () => {
      for (const name of await readdir(root)) {
        if (name.startsWith("starai-selfsign-")) {
          spawnSync("/usr/bin/security", ["delete-keychain", join(root, name, "signing.keychain-db")]);
        }
      }
      await rm(root, { recursive: true, force: true });
    });

    // Interrupt at the PKCS#12 import boundary, after registration but before
    // any signing material is needed. SIGKILL cannot run the signer's finally.
    const signing = new URL("../build/after-pack-macos-adhoc-sign.mjs", import.meta.url);
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { execFileSync } from "node:child_process";
      import { signMacAppWithSelfSignedCert } from ${JSON.stringify(signing.href)};
      signMacAppWithSelfSignedCert({
        credentials: {
          p12Bytes: Buffer.from("test fixture"),
          get password() {
            const list = execFileSync("/usr/bin/security", ["list-keychains", "-d", "user"], { encoding: "utf8" });
            if (!list.includes(process.env.TMPDIR)) throw new Error("Test keychain not registered");
            process.kill(process.pid, "SIGKILL");
          },
        },
      });
    `], { env: { ...process.env, TMPDIR: root }, encoding: "utf8", timeout: 15_000 });
    assert.equal(child.signal, "SIGKILL", child.stderr);
    const deadline = Date.now() + 10_000;
    while ((await readdir(root)).length && Date.now() < deadline) await delay(50);
    assert.deepEqual(await readdir(root), []);
    assert.equal(list(), before);
  },
);
