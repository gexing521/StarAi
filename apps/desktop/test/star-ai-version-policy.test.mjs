import assert from "node:assert/strict";
import test from "node:test";
import { isStableStarAiVersion, requiresStarAiUpdate, runStarAiUpgradeGate, STARAI_VERSION_CHECK_URL } from "../electron/main/star-ai-version-policy.ts";

const policy = (minimum_version, update_required) => Response.json({ success: true, data: { minimum_version, update_required } });
const offline = async () => { throw Error("offline"); };
function client(overrides = {}) {
  return {
    platform: "darwin", version: "0.0.9", fetch: offline, readMinimumVersion: () => "",
    writeMinimumVersion: () => {}, showRequiredDialog: async () => { throw Error("unexpected dialog"); },
    openDownloadPage: async () => { throw Error("unexpected download"); }, reportError: () => {}, ...overrides,
  };
}

test("accept only bounded canonical stable versions, compare numerically", () => {
  for (const bad of [null, "", "1.0", "v1.0.0", "1.0.0-beta", "1.01.0", "0.0.1\n", "9007199254740992.0.0"]) assert.equal(isStableStarAiVersion(bad), false);
  assert.equal(isStableStarAiVersion("9007199254740991.0.0"), true);
  for (const [a, b, expected] of [["0.9.9", "0.10.0", true], ["1.0.0", "0.10.0", false], ["1.0.0", "1.0.0", false], ["0.0.0", "", false]]) assert.equal(requiresStarAiUpdate(a, b), expected);
});

test("startup sends only the installed version and platform as JSON, not in headers", async () => {
  const requests = [], saved = [];
  const ok = await runStarAiUpgradeGate(client({ fetch: async (...args) => { requests.push(args); return policy("0.0.9", false); }, writeMinimumVersion: (x) => saved.push(x) }));
  assert.equal(ok, true);
  assert.equal(requests.length, 1);
  const [url, init] = requests[0];
  assert.equal(url, STARAI_VERSION_CHECK_URL);
  assert.equal(init.method, "POST");
  assert.deepEqual([...new Headers(init.headers)], [["content-type", "application/json"]]);
  assert.deepEqual(JSON.parse(init.body), { platform: "darwin", version: "0.0.9" });
  assert.equal(init.credentials, "omit");
  assert.equal(init.redirect, "error");
  assert.deepEqual(saved, ["0.0.9"]);
});

test("download never unlocks the old binary; quit closes it; upgraded install passes even offline", async () => {
  let cache = "", downloads = 0;
  const seen = [];
  const options = client({ fetch: async () => policy("0.0.10", true), readMinimumVersion: () => cache,
    writeMinimumVersion: (x) => { cache = x; }, openDownloadPage: async () => { downloads++; },
    showRequiredDialog: async (minimum) => { seen.push(minimum); return seen.length === 1 ? "download" : "quit"; } });
  assert.equal(await runStarAiUpgradeGate(options), false);
  assert.deepEqual(seen, ["0.0.10", "0.0.10"]);
  assert.equal(downloads, 1);
  assert.equal(await runStarAiUpgradeGate({ ...options, version: "0.0.10", fetch: offline }), true);
});

test("outage or inconsistent response preserves known policy; retry after rollback releases gate and clears cache", async () => {
  for (const failure of [offline, async () => new Response(null, { status: 429 }), async () => policy("0.0.10", false), async () => policy("bad", true)]) {
    let cache = "0.0.10", tries = 0, dialogs = 0;
    assert.equal(await runStarAiUpgradeGate(client({ fetch: async () => (++tries === 1 ? failure() : policy("", false)),
      readMinimumVersion: () => cache, writeMinimumVersion: (x) => { cache = x; },
      showRequiredDialog: async (minimum) => { dialogs++; assert.equal(minimum, cache); return "retry"; } })), true);
    assert.equal(cache, "");
    assert.equal(dialogs, 1);
  }
  assert.equal(await runStarAiUpgradeGate(client()), true);
});
