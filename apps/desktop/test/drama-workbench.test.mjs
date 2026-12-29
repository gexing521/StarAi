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
