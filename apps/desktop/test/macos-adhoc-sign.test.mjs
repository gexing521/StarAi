import assert from "node:assert/strict";
import test from "node:test";
import { shouldAdhocSignMacApp } from "../../../scripts/after-pack-macos-adhoc-sign.mjs";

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
