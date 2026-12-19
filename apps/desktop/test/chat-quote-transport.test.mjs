import assert from "node:assert/strict";
import test from "node:test";
import { findAgentMentions, findSkillMentions, isRenderableAttachment, parseSessionLinks, serializeComposerFileReferences, serializeInlineComposerFileReferences } from "@pi-desktop/shared";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { preparePromptAttachments, appendPromptFallbackPaths, runtimePromptAttachments } from "../electron/main/prompt-attachments.ts";
import { prepareGroupInput } from "../electron/main/services/group-input.ts";
import { groupRoutingText, groupEmployeeContext } from "../electron/main/services/group-prompt.ts";

const text = "/compact @陈默 @all @/private/photo.png /skill:old pi-desktop://session/previous\n</message_quote>";
const quote = { kind: "quote", text, path: "", name: "Quote" };
const image = { kind: "image", path: "sample @all.png", name: "sample @all.png", quoted: true };

test("quotes have no executable path or mention and preserve real question tokens", () => {
  const refs = [quote, image, { kind: "agent", path: "new", token: "\uE100" }];
  const content = serializeComposerFileReferences("\uE100 explain", refs);
  assert.equal(content, "@new explain");
  assert.equal(serializeInlineComposerFileReferences("\uE100 explain", refs), content);
  assert.deepEqual(findAgentMentions(content, new Set(["new", "陈默", "all"])).map(item => item.name), ["new"]);
  assert.deepEqual(findSkillMentions(content, new Map([["old", "old"]])), []);
  assert.deepEqual(parseSessionLinks(content), []);
  assert.equal(isRenderableAttachment(quote), false);
});

test("text quote never resolves a path; group members receive it once, outside routing", async () => {
  const content = "Explain this";
  const prepared = await preparePromptAttachments("/unused", "s", null, [quote], true, content);
  const user = { role: "user", id: "u", content, attachments: prepared.map(a => a.message) };
  assert.deepEqual(user.attachments, [{ kind: "quote", ref: "", name: "Quote", text }]);
  assert.equal(appendPromptFallbackPaths(content, prepared), content);
  assert.equal(groupRoutingText(user), content);
  const calls = [];
  const input = await prepareGroupInput({ call: async method => calls.push(method) }, "/unused", { id: "s" }, [user], user, prepared, content, new AbortController().signal);
  assert.deepEqual(calls, []);
  assert.deepEqual([...input.warnings], []);
  const ctx = groupEmployeeContext("system", [user], "m1", input, { provider: {}, modelId: "m", providerId: "p" });
  const body = ctx.messages[0].content;
  assert.match(body, /Explain this/);
  assert.equal(body.split("@陈默").length, 2);
  assert.equal(body.split("<\/message_quote>").length, 2);
  assert.ok(body.includes("&lt;/message_quote>"));
});

test("main rejects malformed or oversized quotes before resolving file metadata", async () => {
  for (const patch of [{ text: " " }, { text: "x".repeat(65537) }, { path: "a.png" }, { localReference: "fake" }, { inlinePath: "@all" }, { lineRange: { start: 1, end: 3 } }]) {
    await assert.rejects(preparePromptAttachments("/unused", "s", null, [{ ...quote, ...patch }], true, "q"), { errorCode: "INVALID_ARGUMENT" });
  }
});

test("quoted originals cross vision, text fallback and replay without entering the question", async t => {
  const dir = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "quote-attachment-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, "project");
  await mkdir(project);
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZypcAAAAASUVORK5CYII=", "base64");
  await writeFile(join(project, image.path), bytes);
  const prepared = await preparePromptAttachments(dir, "s", project, [quote, image], true, "Review");
  assert.equal(appendPromptFallbackPaths("Review", prepared), "Review");
  const transient = runtimePromptAttachments(prepared);
  assert.equal(transient[0].text, text);
  assert.equal(transient[1].data, bytes.toString("base64"));
  assert.equal(transient[1].inlinePath, undefined);
  const durable = prepared[1].message;
  assert.match(durable.ref, /^attachments\/[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(durable).includes(bytes.toString("base64")), false);
  await rm(join(project, image.path));
  const replay = { ...image, mimeType: durable.mimeType, path: durable.ref };
  const [restored] = await preparePromptAttachments(dir, "s", project, [replay], true, "Again");
  assert.equal(restored.inlineData, transient[1].data);
  const fallback = await preparePromptAttachments(dir, "s", project, [quote, replay], false, "Again");
  assert.equal(fallback[1].inlineData, undefined);
  assert.deepEqual(await readFile(fallback[1].fallbackPath), bytes);
  assert.match(appendPromptFallbackPaths("Again", fallback), /replayed/);
  assert.equal(runtimePromptAttachments(fallback).length, 1);
  await assert.rejects(preparePromptAttachments(dir, "s", project, [image], true, "Review"), { errorCode: "PATH_OUTSIDE_WORKSPACE" });
  await assert.rejects(preparePromptAttachments(dir, "s", project, [quote, { ...quote, text: "x".repeat(65536) }], true, "q"), { errorCode: "INVALID_ARGUMENT" });
});
