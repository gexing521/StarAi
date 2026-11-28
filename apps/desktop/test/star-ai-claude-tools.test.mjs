import assert from "node:assert/strict";
import test from "node:test";
import { prepareStarAiClaudeTools, restoreStarAiClaudeTools } from "../electron/main/star-ai-claude-tools.ts";

const tool = name => ({ type: "function", function: {
  name, description: "Preserve the real capability.", parameters: {
    type: "object", properties: { value: { type: "string" } }, required: ["value"],
  },
} });

test("Claude tool aliases retain capabilities and map choices, history and tool results together", () => {
  const body = {
    tools: [tool("Read"), tool("GenerateImages"), tool("asktool"), tool("mcp__plugin__search")],
    tool_choice: { type: "function", function: { name: "GenerateImages" } },
    messages: [
      { role: "user", name: "GenerateImages", content: "Keep the author name." },
      { role: "assistant", content: null, tool_calls: [{ id: "call_1", ...tool("GenerateImages"), function: { name: "GenerateImages", arguments: '{"value":"43"}' } }] },
      { role: "tool", tool_call_id: "call_1", name: "GenerateImages", content: "43" },
    ],
    max_completion_tokens: 128000, stream: true,
  };
  const original = structuredClone(body);
  const { body: prepared, inbound } = prepareStarAiClaudeTools(body);
  assert.equal(prepared.tools.length, body.tools.length);
  assert.deepEqual(prepared.tools.map(t => t.function.name), ["Read", "mcp__starai__GenerateImages", "mcp__starai__asktool", "mcp__plugin__search"]);
  for (let i = 0; i < body.tools.length; i++) {
    assert.deepEqual({ ...prepared.tools[i].function, name: body.tools[i].function.name }, body.tools[i].function);
  }
  assert.equal(prepared.tool_choice.function.name, "mcp__starai__GenerateImages");
  assert.deepEqual(prepared.messages[0], body.messages[0]);
  assert.deepEqual(prepared.messages[1].tool_calls[0].function, { name: "mcp__starai__GenerateImages", arguments: '{"value":"43"}' });
  assert.deepEqual(prepared.messages[2], { ...body.messages[2], name: "mcp__starai__GenerateImages" });
  assert.equal(prepared.max_completion_tokens, 128000);
  assert.equal(inbound.get(prepared.tools[1].function.name), "GenerateImages");
  assert.deepEqual(prepareStarAiClaudeTools(prepared).body, prepared);
  assert.deepEqual(body, original);
});

test("long and colliding names have stable unique aliases within the 64-character limit", () => {
  const long = "custom_".repeat(12);
  const body = { tools: [tool("foo"), tool("mcp__starai__foo"), tool(long)] };
  const first = prepareStarAiClaudeTools(body);
  const reversed = prepareStarAiClaudeTools({ tools: body.tools.toReversed() });
  assert.equal(new Set(first.body.tools.map(t => t.function.name)).size, 3);
  for (const [alias, local] of first.inbound) {
    assert.ok(alias.length <= 64);
    assert.match(alias, /^mcp__starai__[a-zA-Z0-9_-]+$/);
    assert.equal(reversed.inbound.get(alias), local);
  }
  assert.equal(first.body.tools[1].function.name, "mcp__starai__foo");
  assert.notEqual(first.body.tools[0].function.name, "mcp__starai__foo");
});

test("JSON replies restore only known tool names and preserve response metadata", async () => {
  const input = { choices: [{ index: 0, message: { role: "assistant", tool_calls: [
    { id: "call_1", type: "function", function: { name: "mcp__starai__asktool", arguments: '{"value":"mcp__starai__asktool"}' } },
    { id: "call_2", type: "function", function: { name: "mcp__external__search", arguments: "{}" } },
  ] }, finish_reason: "tool_calls" }], usage: { completion_tokens: 12 } };
  const response = await restoreStarAiClaudeTools(Response.json(input, { headers: {
    "X-Oneapi-Request-Id": "test-request", "Content-Length": "999", "Content-Encoding": "gzip",
  } }), new Map([["mcp__starai__asktool", "asktool"]]));
  const expected = structuredClone(input);
  expected.choices[0].message.tool_calls[0].function.name = "asktool";
  assert.deepEqual(await response.json(), expected);
  assert.equal(response.headers.get("X-Oneapi-Request-Id"), "test-request");
  assert.equal(response.headers.get("Content-Length"), null);
  assert.equal(response.headers.get("Content-Encoding"), null);
});

test("SSE name fragments restore parallel calls across byte chunks without changing arguments, text or usage", async () => {
  const alias = "mcp__starai__asktool";
  const chunks = [
    { choices: [{ index: 0, delta: { role: "assistant", content: "你好" } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "mcp__starai__", arguments: '{"value":' } }] } }] },
    { choices: [{ index: 1, delta: { tool_calls: [{ index: 0, id: "call_2", type: "function", function: { name: alias, arguments: '"two"' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: "ask", arguments: `"${alias}"` } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: "tool", arguments: "}" } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    { choices: [], usage: { prompt_tokens: 43, completion_tokens: 7 } },
  ];
  const source = ": heartbeat\r\n\r\n" + chunks.map(chunk => `data: ${JSON.stringify(chunk)}\r\n\r\n`).join("") + "data: [DONE]\r\n\r\n";
  const bytes = new TextEncoder().encode(source);
  let offset = 0;
  const stream = new ReadableStream({ pull(controller) {
    if (offset === bytes.length) controller.close();
    else controller.enqueue(bytes.slice(offset, ++offset));
  } });
  const response = await restoreStarAiClaudeTools(new Response(stream, { headers: { "Content-Type": "text/event-stream" } }), new Map([[alias, "asktool"]]));
  const text = await response.text();
  assert.ok(text.startsWith(": heartbeat\r\n\r\n"));
  assert.ok(text.endsWith("data: [DONE]\r\n\r\n"));
  const parsed = text.split(/\r?\n/).filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
  const expected = structuredClone(chunks);
  delete expected[1].choices[0].delta.tool_calls[0].function.name;
  expected[2].choices[0].delta.tool_calls[0].function.name = "asktool";
  delete expected[3].choices[0].delta.tool_calls[0].function.name;
  expected[4].choices[0].delta.tool_calls[0].function.name = "asktool";
  assert.deepEqual(parsed, expected);
});

test("non-Claude/no-alias and error responses keep their original body and cancellation reaches the source", async () => {
  for (const [status, names] of [[403, new Map([["mcp__starai__asktool", "asktool"]])], [200, new Map()]]) {
    const response = new Response("untouched", { status });
    assert.equal(await restoreStarAiClaudeTools(response, names), response);
  }
  const cancelled = Promise.withResolvers();
  const stream = new ReadableStream({ cancel(reason) { cancelled.resolve(reason); } });
  const response = await restoreStarAiClaudeTools(new Response(stream, { headers: { "Content-Type": "text/event-stream" } }), new Map([["mcp__starai__asktool", "asktool"]]));
  await response.body.cancel("user stopped");
  assert.equal(await cancelled.promise, "user stopped");
});
