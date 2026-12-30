import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import test from "node:test";
import { IPC, SIDEBAR_MODULE_IDS } from "@pi-desktop/shared";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { sessionAllows } = await import("../src/lib/remote-session-safety.ts");

test("retired conversations allow refresh only, even with stale write permissions", () => {
  for (const sessionKind of ["employee", "group"]) {
    const archived = { id: "history", sessionKind, capabilities: { canPrompt: true } };
    for (const key of ["canPrompt", "canEditMessages", "canAttach", "canUseLocalTools", "canSteer", "canStop", "canConfigureModel"]) {
      assert.equal(sessionAllows(archived, key), false);
    }
    assert.ok(sessionAllows(archived, "canRefresh"));
  }
  assert.ok(sessionAllows({ id: "ordinary" }, "canPrompt"));
});

test("desktop has no employee installation, entry point or invocation channels", () => {
  assert.ok(!SIDEBAR_MODULE_IDS.includes("employees"));
  for (const channel of [...Object.values(IPC.invoke), ...Object.values(IPC.event)]) {
    assert.doesNotMatch(channel, /pi-desktop\/(?:employees|group)\//);
  }
  for (const file of ["electron/main/runtime/lifecycle.ts", "electron/main/ipc/register.ts",
    "src/hooks/use-composer-autocomplete.ts", "src/stores/slices/queue-slice.ts", "src/components/ChatSurface.tsx"]) {
    const code = readFileSync(new URL("../" + file, import.meta.url), "utf8");
    assert.doesNotMatch(code, /seedStarterEmployees|employeesApi|useEmployeesStore|registerEmployeesIpc|GroupOrchestrator|GroupChatHeader/);
  }
});
