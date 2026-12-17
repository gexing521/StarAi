import assert from "node:assert/strict";
import test from "node:test";
import { StarAiSession } from "../electron/main/star-ai-session.ts";

const session = { account: { id: 42, name: "Example" }, token: "fixture", sid: "fixture" };
const groups = Array.from({ length: 12 }, (_, i) => `group ${i}`);
const snapshot = { success: true, version: 1, account_id: 42,
  data: Object.fromEntries(groups.map(id => [id, { ratio: 0.25 }])),
  pricing: [{ model_name: "gpt-5", enable_groups: groups, vendor_id: 1 },
    { model_name: "movie", enable_groups: groups, tags: "video" }],
  vendors: [{ id: 1, name: "OpenAI" }], studio_video_models: [],
};

test("twelve groups use one account-scoped snapshot with no extra model calls", async () => {
  const paths = [];
  const client = new StarAiSession(async url => {
    paths.push(new URL(url).pathname);
    return Response.json(snapshot);
  }, async () => true);
  const result = await client.directory(session);
  assert.deepEqual(paths, ["/api/user/desktop/bootstrap"]);
  assert.equal(result.groups.length, 12);
  assert.deepEqual(result.videoModels, []);
  for (const g of result.groups) {
    assert.deepEqual(g.chatModels, ["gpt-5"]);
    assert.equal(g.modelVendors["gpt-5"], "OpenAI");
    assert.equal(g.ratio, 0.25);
  }
});

test("empty published catalog is authoritative; auth, outage and malformed snapshots never downgrade", async () => {
  const empty = new StarAiSession(async () => Response.json({ ...snapshot, pricing: [] }), async () => true);
  assert.deepEqual((await empty.directory(session)).groups, []);
  for (const result of [401, 403, 404, 500, 503, { account_id: 43 }, { version: 2 }, { pricing: null },
    { vendors: null }, { data: [] }, { success: false }, { studio_video_models: null }, { studio_video_models: [{}] },
    { vendors: [null] }, { pricing: [{}] }, { pricing: [{ model_name: "gpt-5", enable_groups: ["hidden"] }] }]) {
    let calls = 0;
    const client = new StarAiSession(async () => {
      calls++;
      return typeof result === "number" ? new Response(null, { status: result }) : Response.json({ ...snapshot, ...result });
    }, async () => true);
    await assert.rejects(client.directory(session));
    assert.equal(calls, 1);
  }
});

test("only a real unknown-route envelope enables legacy discovery", async () => {
  for (const response of [new Response("<html>Missing</html>", { status: 404 }),
    Response.json({ error: { type: "invalid_request_error", message: "Not found" } }, { status: 404 })]) {
    let calls = 0;
    const client = new StarAiSession(async () => { calls++; return response; }, async () => true);
    await assert.rejects(client.directory(session));
    assert.equal(calls, 1);
  }
});
