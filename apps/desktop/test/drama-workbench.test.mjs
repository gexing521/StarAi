import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listDir, readWorkspaceFile } from "@pi-desktop/host-runtime";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = "剧集/EP01";
const docs = {
  [`${dir}/剧本.md`]: "# EP01 · The last train\n## EP01-SC01 · Station\nRain",
  [`${dir}/分镜.md`]: "## SHOT-001 · Window\n- 来源：EP01-SC01\n- 时长：4秒\n- 关联资产：IMG-A\n### 首帧提示词\n> Rain\n## SHOT-002 · Train\n- 时长：3秒",
  [`${dir}/图片提示词.md`]: "## IMG-A · Mira\n- 核心提示词：A passenger",
  [`${dir}/视频提示词.md`]: "## MOTION-A · Arrival\n- 分镜：SHOT-001\n- 核心提示词：Push in",
};

test("Oh Story reads a real episode, binds media and diagnoses stale references", async t => {
  const vite = await createServer({ root, configFile: false, appType: "custom", server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => vite.close());
  const load = file => vite.ssrLoadModule(`/src/features/drama/${file}.ts`);
  const { parseEpisodeProduction } = await load("oh-story/drama-production");
  const { productionCanvasNodes, productionCanvasEdges } = await load("oh-story/production-canvas-model");
  const { buildSequenceTimeline } = await load("oh-story/timeline");
  const { reconcileProductionJobs, createPendingJob } = await load("oh-story/production-runtime");
  const { episodeDirectories, mediaVersions } = await load("workspace");
  const { generationRequest } = await load("requests");
  const production = parseEpisodeProduction(docs, dir);
  assert.equal(production.shots[0].motion.prompt, "Push in");
  assert.equal(production.shots[0].keyframePrompt, "Rain");
  const nodes = productionCanvasNodes(production, docs);
  assert.deepEqual(new Set(productionCanvasEdges(production, new Set(nodes.map(node => node.id))).map(edge => edge.kind)), new Set(["sequence", "story", "reference"]));
  assert.equal(buildSequenceTimeline(production, production.shots.map(s => ({ shotId: s.id })), docs).totalSeconds, 7);
  const invalid = parseEpisodeProduction({ ...docs, [`${dir}/视频提示词.md`]: "## MOTION-A\n- 分镜：SHOT-099" }, dir);
  assert.ok(invalid.diagnostics.some(d => d.code === "unknown_motion_shot"));
  const files = [...Object.keys(docs), "EP02/分镜.md", "../剧本.md", "/tmp/分镜.md", "D:/剧本.md", "剧集/../分镜.md", "injected\\x/剧本.md"];
  assert.deepEqual(new Set(episodeDirectories(files)), new Set([dir, "EP02"]));
  const media = mediaVersions(production, [`${dir}/制作成果/SHOT-001-job1.png`, `${dir}/制作成果/SHOT-001-job12.png`,
    "剧集/EP02/SHOT-001-job1.png", `${dir}/../SHOT-001-job1.png`, `${dir}/SHOT-001.html`]);
  assert.equal(media.length, 2);
  const job = createPendingJob({ id: "job1", kind: "image", targetId: "SHOT-001", prompt: "Rain" });
  assert.equal(reconcileProductionJobs([job], [], false, media)[0].completedOutputs, 1);
  assert.notEqual(reconcileProductionJobs([job], [], false, media.slice(1))[0].status, "succeeded");
  const request = generationRequest(production, job, [{ id: "SHOT-001", prompt: "Rain", references: [] }]);
  assert.match(request, /GenerateImages/);
  assert.match(request, /SHOT-001-job1/);
  assert.doesNotMatch(request, /DSH|oh_story_media_run|SHOT-002/);
  assert.match(await readFile(`${root}/src/features/drama/oh-story/LICENSE`, "utf8"), /2026 worldwonderer/);
});

test("the session reader projects real files, rejects escapes and refreshes only the selected episode", async t => {
  const vite = await createServer({ root, configFile: false, appType: "custom", server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => vite.close());
  const { episodeReader } = await vite.ssrLoadModule("/src/features/drama/workspace.ts");
  const temp = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "episode-reader-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const project = join(temp, "project");
  await mkdir(join(project, dir, "制作成果"), { recursive: true });
  for (const [path, text] of Object.entries(docs)) await writeFile(join(project, path), text);
  await mkdir(join(project, "EP02"));
  await writeFile(join(project, "EP02/分镜.md"), "## SHOT-001 · Other episode");
  await writeFile(join(temp, "outside"), "not in project");
  if (process.platform !== "win32") await symlink(join(temp, "outside"), join(project, dir, "视觉设定.md"));
  const signal = new AbortController();
  const files = {
    async fsList(path, session) { assert.equal(session, "a"); return { entries: await listDir(project, path) }; },
    async fsRead(path, mime, session) { assert.equal(session, "a"); assert.ok(path.startsWith(dir + "/")); return readWorkspaceFile(project, path); },
  };
  const reader = episodeReader(files, "a", signal.signal);
  assert.deepEqual(new Set((await reader.discover()).directories), new Set([dir, "EP02"]));
  assert.deepEqual((await reader.read(dir)).documents, docs);
  await assert.rejects(reader.read("../EP01"), /Invalid/);
  await writeFile(join(project, dir, "分镜.md"), docs[`${dir}/分镜.md`].replace("4秒", "6秒"));
  await writeFile(join(project, dir, "制作成果/SHOT-001-job2.png"), "rendered");
  const changed = await reader.read(dir);
  assert.deepEqual(changed.production.shots.map(item => item.durationSeconds), [6, 3]);
  assert.equal(changed.versions[0].targetId, "SHOT-001");
  await writeFile(join(project, dir, "剧本.md"), "z".repeat(512 * 1024 + 1));
  await assert.rejects(reader.read(dir), RangeError);
  signal.abort();
  await assert.rejects(reader.discover(), { name: "AbortError" });
});

test("paid requests preserve tool boundaries, local references and exact task identity", async t => {
  const vite = await createServer({ root, configFile: false, appType: "custom", server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => vite.close());
  const load = file => vite.ssrLoadModule(`/src/features/drama/${file}.ts`);
  const { parseEpisodeProduction } = await load("oh-story/drama-production");
  const { generationRequest, compositionRequest } = await load("requests");
  const { mediaVersions } = await load("workspace");
  const { createPendingJob, reconcileProductionJobs, reconcileSequence, reorderSequence, referencesForTarget } = await load("oh-story/production-runtime");
  const production = parseEpisodeProduction({ ...docs, [`${dir}/视频提示词.md`]: docs[`${dir}/视频提示词.md`] + "\n## MUSIC-1 · Dawn\n- 核心提示词：Warm" }, dir);
  const versions = mediaVersions(production, ["IMG-A-1.png", "SHOT-001-a.png", "SHOT-002-b.mp4"].map(name => `${dir}/制作成果/${name}`));
  const refs = referencesForTarget("MOTION-A", production, versions, {}).map(item => item.path);
  assert.deepEqual(refs, [`${dir}/制作成果/IMG-A-1.png`]);
  for (const [kind, id, tool] of [["audio", "MUSIC-1", "GenerateAudio"], ["video", "MOTION-A", "GenerateVideo"]]) {
    const job = createPendingJob({ id: "a1", kind, targetId: id, prompt: "test" });
    const request = generationRequest(production, job, [{ id, prompt: "test", references: refs }]);
    assert.ok(request.includes(tool) && request.includes("explicit price approval"));
    assert.equal(reconcileProductionJobs([job], [{ id: "q", preview: request }], true, [])[0].status, "pending");
    assert.equal(reconcileProductionJobs([job], [{ id: "q", preview: `Quoted: ${request}` }], true, [])[0].status, "running");
    assert.equal(reconcileProductionJobs([job], [], false, [])[0].status, "dispatched_unknown");
    assert.throws(() => generationRequest(production, job, [{ id, prompt: "test", references: ["EP02/other.png"] }]));
  }
  const sequence = reorderSequence(reconcileSequence(["SHOT-001", "SHOT-002"], [], versions, {}), 1, 0);
  const outputPath = `${dir}/制作成果/成片/成片-abc.mp4`;
  const cut = createPendingJob({ id: "abc", kind: "composition", targetId: dir, prompt: "", outputPath });
  const request = compositionRequest(production, cut, sequence, versions);
  assert.ok(request.indexOf("SHOT-002") < request.indexOf("SHOT-001"));
  assert.equal(reconcileProductionJobs([cut], [], false, mediaVersions(production, [outputPath]))[0].status, "succeeded");
  assert.notEqual(reconcileProductionJobs([cut], [], false, mediaVersions(production, [outputPath.replace("abc", "xyz")]))[0].status, "succeeded");
});

test("a shot remains readable instead of shrinking a whole cluster into a side panel", async t => {
  const vite = await createServer({ root, configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
  t.after(() => vite.close());
  const { initialReadableViewport, fitRects } = await vite.ssrLoadModule("/src/features/drama/oh-story/canvas-viewport.ts");
  const nodes = [0, 460, 910].map(x => ({ x, y: 60, width: 292, height: 384 }));
  for (const width of [360, 490, 830]) {
    const size = { width, height: 580 };
    const viewport = initialReadableViewport(nodes, size);
    assert.ok(viewport.zoom >= .9);
    assert.ok(viewport.x + nodes[0].x * viewport.zoom >= 0);
    assert.ok(viewport.zoom > fitRects(nodes, size).zoom);
  }
});

test("editorial choices survive reopen without sharing session state, prompts or stale files", async t => {
  const vite = await createServer({ root, configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
  t.after(() => vite.close());
  const load = file => vite.ssrLoadModule(`/src/features/drama/${file}.ts`);
  const { studioProfile } = await load("studio-profile");
  const { parseEpisodeProduction } = await load("oh-story/drama-production");
  const { reconcileProductionJobs, reconcileSequence, sequenceIssues } = await load("oh-story/production-runtime");
  const { mediaVersions } = await load("workspace");
  const production = parseEpisodeProduction(docs, dir);
  const frame = `${dir}/制作成果/SHOT-001-a1.png`;
  const reference = `${dir}/素材/IMG-A-b.png`;
  const versions = mediaVersions(production, [frame, reference]);
  const snapshot = { directory: dir, production, versions };
  const data = new Map();
  const db = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  const profile = (id, project = "/project", branch = null) => studioProfile(JSON.stringify([id, project, branch]), db);
  const a = profile("a"), b = profile("b");
  const view = { section: "sequence", selectedId: "SHOT-001", submitting: true,
    sequence: [{ shotId: "SHOT-002" }, { shotId: "SHOT-001", sourceVersionId: frame }, { shotId: "SHOT-002" }, { shotId: "SHOT-099" }],
    selections: { "SHOT-001": frame, "SHOT-002": frame, "IMG-A": "https://example.org/not-saved.png" },
    references: { "SHOT-001": [reference, "EP02/other.png", `${dir}/../outside.png`, "pi-media://preview/secret"] },
    canvas: { "SHOT-001": { x: 0, y: -2 }, "SHOT-002": { x: Infinity, y: 1 } }, viewport: { x: 12, y: -4, zoom: 1 },
    jobs: [{ kind: "image", id: "a1", status: "succeeded", targetId: "SHOT-001", prompt: "private prompt", error: "private error" },
      { kind: "composition", id: "cut", status: "succeeded", targetId: dir, outputPath: frame }, { id: "bad/job" }] };
  assert.ok(a.choose(dir) && a.save(dir, view, {}));
  assert.equal(profile("a").lastEpisode(), dir);
  assert.equal(b.lastEpisode(), "");
  const restored = profile("a").restore(snapshot);
  assert.deepEqual(restored.sequence, view.sequence.slice(0, 2));
  assert.deepEqual(restored.viewport, view.viewport);
  assert.deepEqual(restored.selections, { "SHOT-001": frame });
  assert.deepEqual(restored.references, { "SHOT-001": [reference] });
  assert.deepEqual(restored.canvas, { "SHOT-001": { x: 0, y: -2 } });
  assert.equal(restored.submitting, undefined);
  assert.equal(restored.jobs.length, 2);
  assert.deepEqual(reconcileProductionJobs(restored.jobs, [], false, versions).map(job => job.status), ["succeeded", "dispatched_unknown"]);
  const missing = a.restore({ ...snapshot, versions: [] });
  assert.deepEqual(missing.selections, {});
  assert.deepEqual(missing.references, {});
  assert.equal(reconcileProductionJobs(missing.jobs, [], false, [])[0].status, "dispatched_unknown");
  assert.equal(sequenceIssues(reconcileSequence(["SHOT-001", "SHOT-002"], missing.sequence, [], {}), [])[1].reason, "sourceGone");
  assert.doesNotMatch([...data.values()].join(""), /private|prompt|secret|https:|pi-media|outside|other\.png|bad\/job/);
  assert.deepEqual(b.restore(snapshot), { sequence: restored.sequence, selections: restored.selections, references: restored.references, canvas: restored.canvas });
  b.save(dir, { sequence: [{ shotId: "SHOT-001" }] }, {});
  a.save(dir, { ...view, section: "canvas" }, view);
  assert.deepEqual(a.restore(snapshot).sequence, [{ shotId: "SHOT-001" }]);
  assert.deepEqual(profile("a", "/other").restore(snapshot), {});
  assert.deepEqual(profile("a", "/project", "isolated").restore(snapshot), {});
  assert.deepEqual(a.restore({ ...snapshot, directory: "剧集/EP02" }), {});
  assert.equal(a.choose("../EP01"), false);
  for (const key of data.keys()) data.set(key, "{not json");
  assert.deepEqual(a.restore(snapshot), {});
  assert.equal(a.lastEpisode(), "");
  db.setItem = () => { throw Error("unavailable"); };
  assert.equal(a.save(dir, view, {}), false);
});

test("only accepted ordinary text consumes the current shot; failed sends restore the original draft", async t => {
  const { slotSsr } = await import("./helpers/slot-ssr.mjs");
  const ssr = await slotSsr(t);
  const { useComposerSubmit } = await ssr.load("/src/features/chat/composer/hooks/useComposerSubmit.ts");
  const events = [];
  const shot = { sessionId: "a", valid: () => true, request: text => `scoped:${text}`, dismiss: () => events.push("dismiss") };
  const send = (overrides = {}) => useComposerSubmit({
    shot, activeSessionId: "a", draftKey: "a", value: "trim", activeFileReferences: [], modelReady: true,
    localCommandsAllowed: false, invalidateComposerTransforms() {}, queuedPrompts: [],
    draft: { ref: { current: null }, draftRevision: () => 1, draftSnapshot: text => ({ text, fileReferences: [] }),
      clearDraftForKey: () => events.push("clear"), restoreDraftForKey: (_, draft) => events.push(`restore:${draft.text}`) },
    sendPrompt: async text => { events.push(text); return true; },
    steerPrompt: async text => { events.push(text); return true; },
    recordHistory: draft => events.push(`history:${draft.text}`), ...overrides,
  }).submit;
  await send({ activeSessionId: "b" })();
  await send({ shot: { ...shot, valid: () => false } })();
  assert.deepEqual(events, []);
  await send({ sendPrompt: async () => false })();
  assert.deepEqual(events.splice(0), ["clear", "restore:trim"]);
  await send({ value: "/alias" })();
  await send()(true);
  assert.deepEqual(events.splice(0), ["clear", "/alias", "history:/alias", "clear", "trim", "history:trim"]);
  await send()();
  assert.deepEqual(events, ["clear", "scoped:trim", "history:trim", "dismiss"]);
});

test("canvas choices are bounded per project and cannot inherit a different paid provider", async t => {
  const vite = await createServer({ root, configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
  t.after(() => vite.close());
  const { preferences, workspaces, resolveChat, chatRoutes } = await vite.ssrLoadModule("/src/features/drama/studio-models.ts");
  const defaults = preferences();
  assert.deepEqual(defaults, { modelId: "gpt-6.3-astra", video: "minimax-h3", image: "gpt-image-2.6-sunburst", voice: "starai-doubao-seed-audio-1-5-reference" });
  let raw = "invalid";
  const db = { getItem: () => raw, setItem: (_, data) => { raw = data; } };
  const store = workspaces(db);
  assert.equal(store.last(), undefined);
  store.remember("/a", { ...defaults, providerId: "missing", video: "current-video", secret: "not persisted" });
  store.remember("/b");
  assert.deepEqual(store.find("/b").models, defaults);
  assert.doesNotMatch(raw, /not persisted/);
  const restored = workspaces(db).find("/a/").models;
  assert.equal(restored.video, "current-video");
  const provider = { id: "starai-managed-group", name: "managed", enabled: true, authKind: "none",
    starAiGroup: { id: "group", chatModels: [defaults.modelId] }, models: [{ id: defaults.image }, { id: defaults.modelId }] };
  const routes = chatRoutes({ providers: [provider, { ...provider, id: "disabled", enabled: false }], providerModels: {} });
  assert.equal(routes.length, 1);
  assert.equal(resolveChat(defaults, routes).providerId, provider.id);
  assert.equal(resolveChat(restored, routes), undefined);
  for (let i = 0; i < 40; i++) store.remember(`/project-${i}`);
  assert.equal(store.find("/a"), undefined);
  assert.equal(store.last(), "/project-39");
  assert.equal(workspaces({ ...db, setItem() { throw Error("unavailable"); } }).remember("/a"), false);
});

test("batch and voice requests name each exact model and keep voice references apart from music", async t => {
  const vite = await createServer({ root, configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
  t.after(() => vite.close());
  const load = file => vite.ssrLoadModule(`/src/features/drama/${file}.ts`);
  const { parseEpisodeProduction } = await load("oh-story/drama-production");
  const { generationRequest } = await load("requests");
  const production = parseEpisodeProduction(docs, dir);
  const targets = ["SHOT-001", "SHOT-002"];
  const items = targets.map(id => ({ id, prompt: "hello", references: [] }));
  const job = { id: "job", kind: "image", expectedOutputs: 2, targetIds: targets };
  const batch = generationRequest(production, job, items, "gpt-image-2.6-flare");
  assert.equal(batch.match(/"model": "gpt-image-2.6-flare"/g).length, 2);
  const audio = { id: "job", kind: "audio", expectedOutputs: 1, targetId: targets[0] };
  const model = "starai-doubao-seed-audio-1-5-reference";
  const voice = references => generationRequest(production, audio, [{ ...items[0], references }], model);
  assert.throws(() => voice([]));
  assert.throws(() => voice(["EP02/source.wav"]));
  assert.match(voice([`${dir}/素材/source.wav`]), /"audio": \[/);
  assert.match(voice([`${dir}/素材/source.png`]), /"image": "/);
  assert.match(generationRequest(production, audio, [items[0]]), /"model": "starai-music"/);
});
