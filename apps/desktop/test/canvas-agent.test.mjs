import assert from "node:assert/strict";
import { register } from "node:module";
import { mkdtemp, readFile, rm, symlink, writeFile, mkdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CANVAS_DEFAULT_MODELS, canvasFileKind, validCanvasDocument } from "@pi-desktop/shared";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { canvasDocumentHandler } = await import("../electron/main/services/canvas-project.ts");
const { canvasMediaHandlers } = await import("../electron/main/services/canvas-media.ts");
const { planCanvas, savedCanvas, restoreCanvas, tidyCanvasLayout } = await import("../src/features/drama/canvas-graph.ts");
const models = { ...CANVAS_DEFAULT_MODELS, providerId: "fixture" };
const frame = "Canvas/image-1798534118363-0b1fe9e7-8e91-4daa-9acd-383166b45919.png";
const secondFrame = frame.replace("8363-", "8364-");
const shots = ["a", "b", "c"].map(id => ({ op: "create", kind: "shot", id, title: id, text: "Shot " + id }));
const start = () => restoreCanvas(undefined, []);
const plan = (state, actions) => planCanvas(state, actions, models, "16:9");

test("storyboard, layout, batch frames and a dependent clip use stable links without mutating the input", () => {
  const base = plan(start(), [...shots, { op: "layout", ids: ["a", "c", "b"], direction: "row" }]);
  assert.deepEqual(base.nodes.map(n => n.x), [0, 960, 480]);
  const result = plan(base, [...shots.map(shot => ({ op: "generate", id: "art" + shot.id, kind: "image", source: shot.id, title: "Art", prompt: shot.text })),
    { op: "generate", id: "clip", kind: "video", source: "artb", prompt: "Rain", title: "clip", seconds: 5 }]);
  assert.equal(base.edges.length, 0);
  assert.equal(result.edges.length, 4);
  assert.deepEqual(result.edges.at(-1), { from: "artb", to: "clip" });
  assert.equal(result.nodes.at(-1).job.model, models.video);
  assert.equal(savedCanvas(result).nodes.length, 3);
  assert.ok(validCanvasDocument(savedCanvas(result)));
  assert.throws(() => plan(base, [{ op: "move", id: "a", x: 10, y: 0 }, { op: "remove", ids: ["missing"] }]));
  assert.equal(base.nodes[0].x, 0);
  assert.throws(() => plan(base, [{ ...shots[0], id: "new", path: "../secret" }]));
  assert.throws(() => plan(base, [{ op: "generate", kind: "image", id: "new", source: "missing", title: "Rain", prompt: "Rain" }]));
  assert.throws(() => plan(base, [{ op: "connect", from: "a", to: "a" }]));
});

test("a paired clip links both frames in input order, centers below horizontal parents, and cannot lose either dependency", () => {
  const base = restoreCanvas(undefined, [frame, secondFrame]);
  const [a, b] = base.nodes.map(n => n.id);
  const clip = { op: "generate", id: "duel", kind: "video", title: "Duel", prompt: "Sparring", sources: [b, a] };
  const result = plan(base, [clip]);
  assert.deepEqual(result.edges, [{ from: b, to: "duel" }, { from: a, to: "duel" }]);
  assert.deepEqual(result.nodes.at(-1).job.sources, [b, a]);
  assert.equal(result.nodes.at(-1).x, 240);
  assert.equal(result.nodes.at(-1).y, 384);
  const scrambled = {
    ...result,
    nodes: result.nodes.map((n, idx) => (idx === 2 ? { ...n, x: 0, y: 330 } : n)),
  };
  const tidied = tidyCanvasLayout(scrambled);
  assert.equal(tidied.nodes[2].x, 240);
  assert.equal(tidied.nodes[2].y, 384);
  assert.deepEqual(savedCanvas(result).edges, []);
  assert.throws(() => plan(base, [clip, { op: "remove", ids: [a] }]));
  assert.throws(() => plan(base, [shots[0], { ...clip, sources: [b, "a"] }]));
  assert.throws(() => plan(base, [{ ...clip, sources: [a, "unknown"] }]));
  assert.throws(() => plan(restoreCanvas(savedCanvas(base), [secondFrame]), [clip]));
});

test("drag, text updates and connections survive reopening; removing a card never reimports its file", () => {
  const imported = restoreCanvas(undefined, [frame, "Canvas/unrelated.png"]);
  const image = imported.nodes[0].id;
  const edited = plan(imported, [...shots, { op: "update", id: "a", text: "Revised" }, { op: "move", id: "a", x: -247, y: 51 },
    { op: "connect", from: "a", to: image }, { op: "select", ids: ["a", image] }]);
  const restored = restoreCanvas(savedCanvas(edited), [frame]);
  assert.equal(restored.nodes[1].text, "Revised");
  assert.equal(restored.nodes[1].x, -247);
  assert.equal(restored.edges.length, 1);
  const removed = plan(restored, [{ op: "remove", ids: [image] }]);
  assert.equal(removed.edges.length, 0);
  assert.ok(!restoreCanvas(savedCanvas(removed), [frame]).nodes.some(n => n.path === frame));
});

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "board-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const owner = { sessionId: "canvas", projectPath: root };
  const gates = [];
  const session = { id: owner.sessionId, projectPath: root, mode: "agent", permissionMode: "auto" };
  const host = { async call(method, params) {
    if (method === "session.get") return { session };
    if (method === "session.getScratchPath") return { path: join(root, "scratch", params.sessionId) };
    assert.equal(method, "tools.execute");
    gates.push(params);
    return { ok: true };
  } };
  return { root, owner, session, gates, getHost: () => host };
}

test("project document is revision checked, local only, and never overwrites a foreign document", async t => {
  const { root, owner, session, getHost } = await fixture(t);
  const io = canvasDocumentHandler(getHost);
  const document = savedCanvas(plan(start(), shots));
  const initial = await io(owner);
  assert.equal(initial.revision, null);
  const saved = await io({ ...owner, revision: null, document });
  assert.deepEqual((await io(owner)).document, document);
  await assert.rejects(io({ ...owner, revision: null, document }));
  await assert.rejects(io({ ...owner, ...saved, document: { ...document, hidden: ["../private"] } }));
  await assert.rejects(io({ ...owner, projectPath: "/other" }));
  session.mode = "plan";
  await assert.rejects(io(owner));
  session.mode = "agent";
  const path = join(root, "Canvas", ".starai-board.json");
  await writeFile(path, "foreign");
  await assert.rejects(io({ ...owner, ...saved, document }));
  assert.equal(await readFile(path, "utf8"), "foreign");
  await rm(path);
  await symlink(root, path, "junction");
  await assert.rejects(io(owner));
});

async function videoFixture(t) {
  const { root, owner, gates, getHost } = await fixture(t);
  await mkdir(join(root, "Canvas"));
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  await writeFile(join(root, frame), png);
  await writeFile(join(root, secondFrame), Buffer.concat([png, Buffer.of(1)]));
  const prices = { "720p": 0.11 };
  const submissions = [];
  const profile = { model: models.video, ratios: ["16:9"], resolutions: ["720p"], min_seconds: 3, max_seconds: 10,
    default_seconds: 5, min_images: 1, max_images: 2, prices, billing_mode: "per-second" };
  const account = { isSignedIn: async () => true, studioAudio: async () => ({ check() {} }), videoModels: () => [profile],
    studioMedia: { async submit(form) { submissions.push(form); return Response.json({ success: true, data: { status: "completed", id: "1", result_urls: ["local"] } }); },
      download: async () => new Response(Buffer.from("0000ftypisom00000000000000"), { headers: { "content-type": "video/mp4" } }) } };
  const media = canvasMediaHandlers(getHost, account, root, new Set());
  const video = { ...owner, kind: "video", model: models.video, ratio: "16:9", prompt: "Sparring" };
  return { root, owner, gates, media, video, profile, prices, submissions };
}

test("a quoted five-second video is authorized once against the selected frame; price changes invalidate approval", async t => {
  const { owner, gates, media, video, prices, submissions } = await videoFixture(t);
  const args = { ...video, seconds: 5, reference: frame };
  await assert.rejects(media.quote({ ...args, reference: "../private.png" }));
  const first = await media.quote(args);
  assert.equal(first.price, 0.11);
  assert.equal(first.seconds, 5);
  prices["720p"] = 0.15;
  await assert.rejects(media.render({ ...owner, token: first.token }));
  assert.equal(submissions.length, 0);
  const { token } = await media.quote(args);
  await assert.rejects(media.render({ ...owner, sessionId: "other", token }));
  const { path, cost } = await media.render({ ...owner, token });
  assert.equal(canvasFileKind(path), "video");
  assert.equal(cost, 0.75);
  assert.equal(gates[0].toolName, "GenerateVideo");
  assert.deepEqual(gates[0].args.images, [frame]);
  assert.equal(submissions[0].get("seconds"), "5");
  await assert.rejects(media.render({ ...owner, token }));
  assert.equal(submissions.length, 1);
});

test("one approval binds both reviewed images in order through the Host and multipart submission", async t => {
  const { root, owner, gates, media, video, profile, submissions } = await videoFixture(t);
  const references = [secondFrame, frame];
  const args = { ...video, references };
  for (const invalid of [{ reference: frame }, { references: [frame, frame] }, { references: [] }, { references: frame },
    { references: [frame, "../private.png"] }, { references: [frame, frame.replace("8363-", "8372-")] },
    { references: [frame, frame.replace("image-", "voice-").replace(".png", ".wav")] }]) {
    await assert.rejects(media.quote({ ...args, ...invalid }));
  }
  const quote = await media.quote(args);
  assert.equal(quote.seconds, 5);
  profile.max_images = 1;
  await assert.rejects(media.render({ ...owner, token: quote.token }));
  await assert.rejects(media.quote(args), { errorCode: "CANVAS_VIDEO_IMAGE_COUNT" });
  profile.max_images = 2;
  const { token } = await media.quote(args);
  assert.equal(gates.length, 0);
  references.reverse();
  const { path } = await media.render({ ...owner, token });
  assert.equal(canvasFileKind(path), "video");
  assert.deepEqual(gates[0].args.images, [secondFrame, frame]);
  const images = submissions[0].getAll("image[]");
  assert.equal(images.length, 2);
  for (const [index, file] of [secondFrame, frame].entries()) {
    assert.deepEqual(Buffer.from(await images[index].arrayBuffer()), await readFile(join(root, file)));
  }
  await assert.rejects(media.render({ ...owner, token }));
  const stale = await media.quote(args);
  await rm(join(root, secondFrame));
  await symlink(join(root, frame), join(root, secondFrame));
  await assert.rejects(media.render({ ...owner, token: stale.token }));
  assert.equal(submissions.length, 1);
});

test("video profile controls mixed inputs, ratios and duration before the first paid call", async t => {
  const { root, owner, gates, media, video, profile, submissions } = await videoFixture(t);
  const audio = frame.replace("image-", "voice-").replace(".png", ".mp3");
  const clip = frame.replace("image-", "video-").replace(".png", ".mp4");
  await writeFile(join(root, audio), Buffer.from("ID3\u0004\0\0\0\0\0\0sample"));
  await writeFile(join(root, clip), Buffer.from("0000ftypisom00000000000000"));
  const args = { ...video, references: [secondFrame, audio, clip, frame] };
  await assert.rejects(media.quote(args), { errorCode: "CANVAS_VIDEO_MEDIA_COUNT" });
  Object.assign(profile, { max_audio: 1, max_videos: 1 });
  await assert.rejects(media.quote({ ...args, seconds: 12 }), { errorCode: "CANVAS_VIDEO_DURATION" });
  await assert.rejects(media.quote({ ...args, ratio: "4:3" }), { errorCode: "CANVAS_VIDEO_RATIO" });
  const { token } = await media.quote(args);
  assert.equal(gates.length, 0);
  await media.render({ ...owner, token });
  assert.deepEqual(gates[0].args.images, [secondFrame, frame]);
  assert.deepEqual(gates[0].args.audio, [audio]);
  assert.deepEqual(gates[0].args.videos, [clip]);
  assert.deepEqual(["image[]", "video[]", "audio[]"].map(key => submissions[0].getAll(key).length), [2, 1, 1]);
});

test("voice references and original music require separate live quotes and yield project files", async t => {
  const { root, owner, gates, getHost } = await fixture(t);
  const bytes = Buffer.from("ID3\u0004\0\0\0\0\0\0sample");
  const reference = frame.replace("image-", "voice-").replace(".png", ".mp3");
  await mkdir(join(root, "Canvas"));
  await writeFile(join(root, reference), bytes);
  const forms = [];
  const ok = data => Response.json({ success: true, data });
  let signedIn = true;
  const account = { studioAudio: async () => ({
    check() { if (!signedIn) throw Error("Account changed"); },
    models: async () => ok({ models: [{ model: models.voice, price: 0.046, unit: "second" }, { model: "starai-music", price: 0.2, unit: "request" }] }),
    submit: async form => {
      forms.push(form);
      return ok({ kind: "audio", id: "a".repeat(40), client_request_id: form.get("client_request_id"), model: form.get("model"), status: "completed", result_urls: ["local"] });
    },
    download: async () => new Response(bytes, { headers: { "content-type": "audio/mpeg" } }),
  }) };
  const media = canvasMediaHandlers(getHost, account, root, new Set());
  const args = { ...owner, kind: "voice", model: models.voice, prompt: "At the station" };
  await assert.rejects(media.quote(args));
  const old = await media.quote({ ...args, reference });
  signedIn = false;
  await assert.rejects(media.render({ ...owner, token: old.token }));
  signedIn = true;
  await assert.rejects(media.quote({ ...args, reference, references: [frame, secondFrame] }), { errorCode: "CANVAS_MEDIA_INVALID" });
  const quote = await media.quote({ ...args, reference });
  assert.equal(quote.unit, "second");
  assert.equal(forms.length, 0);
  const { path: voice } = await media.render({ ...owner, token: quote.token });
  assert.equal(canvasFileKind(voice), "voice");
  assert.equal(forms[0].get("audio[]").size, bytes.length);
  assert.deepEqual(gates[0].args.audio, [reference]);
  const music = await media.quote({ ...owner, kind: "music", prompt: "Original ambient score", model: "starai-music" });
  assert.equal(music.unit, "request");
  const { path: track, cost: musicCost } = await media.render({ ...owner, token: music.token });
  assert.equal(musicCost, 0.2);
  assert.equal(canvasFileKind(track), "music");
  assert.deepEqual(await readFile(join(root, track)), bytes);
  assert.equal(JSON.parse(forms[1].get("params")).make_instrumental, "instrumental");
  const voices = [reference, voice];
  const combined = await media.quote({ ...args, references: voices });
  await media.render({ ...owner, token: combined.token });
  assert.deepEqual(gates.at(-1).args.audio, voices);
  assert.equal(forms.at(-1).getAll("audio[]").length, 2);
  await assert.rejects(media.quote({ ...args, references: [voice, frame] }), { errorCode: "VOICE_REFERENCE" });
});

test("the board never submits a dependent movie after a failed frame, stale project or conflicting save", async t => {
  const { imageBoard } = await import("../src/features/drama/image-board.ts");
  const { api } = await import("../src/lib/api.ts");
  const { useAppStore } = await import("../src/stores/app-store.ts");
  const initial = useAppStore.getState();
  t.after(() => useAppStore.setState(initial, true));
  const tab = { id: "drama", kind: "drama" };
  const board = imageBoard(tab, "s", "/studio");
  useAppStore.setState({ page: "chat", activeSessionId: "s", sessions: [{ id: "s", projectPath: "/studio" }],
    workPanelOpen: true, activeWorkPanelTabId: "drama", workPanelTabs: [tab] });
  board.update({ loading: false, draft: "frames" });
  const plan = { reply: "", actions: [shots[0], { op: "generate", kind: "image", title: "Frame", prompt: "Rain", source: "a", id: "frame" },
    { op: "generate", kind: "video", title: "Pan", prompt: "Slow", source: "frame", id: "clip" }] };
  const model = t.mock.method(api, "canvasAgent", async () => plan);
  const images = t.mock.method(api, "canvasImage", async () => { throw Error("offline"); });
  const quotes = t.mock.method(api, "canvasQuote", async () => { throw Error("unexpected quote"); });
  const saves = t.mock.method(api, "canvasDocument", async () => ({ revision: "first" }));
  await board.send(models);
  assert.equal(board.store.getState().nodes[2].problem, "reference");
  assert.equal(quotes.mock.callCount(), 0);
  assert.equal(images.mock.callCount(), 1);
  const pair = [{ ...plan.actions[1], source: undefined, id: "first" }, { ...plan.actions[1], source: undefined, id: "second" },
    { ...plan.actions[2], source: undefined, sources: ["first", "second"] }];
  model.mock.mockImplementationOnce(async () => ({ reply: "", actions: pair }));
  images.mock.mockImplementationOnce(async () => frame);
  board.update({ draft: "two characters", ...start() });
  await board.send(models);
  assert.equal(board.store.getState().nodes[0].path, frame);
  assert.equal(board.store.getState().nodes[2].problem, "reference");
  assert.equal(quotes.mock.callCount(), 0);
  board.update({ draft: "more", ...start() });
  model.mock.mockImplementationOnce(async () => { useAppStore.setState({ selectingSessionId: "other" }); return plan; });
  await board.send(models);
  assert.equal(board.store.getState().nodes.length, 0);
  useAppStore.setState({ selectingSessionId: undefined });
  board.update({ draft: "switch" });
  model.mock.mockImplementationOnce(async () => { useAppStore.setState({ activeSessionId: "other" }); return plan; });
  await board.send(models);
  assert.equal(board.store.getState().nodes.length, 0);
  useAppStore.setState({ activeSessionId: "s" });
  saves.mock.mockImplementationOnce(async () => { throw Error("conflict"); });
  board.update({ draft: "again" });
  await board.send(models);
  assert.equal(board.store.getState().error, "save");
  assert.equal(images.mock.callCount(), 3);
  assert.equal(quotes.mock.callCount(), 0);
});

test("canvasImport validates media and text files, blocks path escapes, and supports model-switch retry and undo", async t => {
  const { canvasImportHandler } = await import("../electron/main/services/canvas-import.ts");
  const { rememberComposerPickerSelection } = await import("../electron/main/composer-picker.ts");
  const { disposeImageBoard, imageBoard } = await import("../src/features/drama/image-board.ts");
  const { api } = await import("../src/lib/api.ts");
  const { useAppStore } = await import("../src/stores/app-store.ts");
  const initial = useAppStore.getState();
  t.after(() => {
    disposeImageBoard("import-s");
    useAppStore.setState(initial, true);
  });

  const { root, getHost } = await fixture(t);
  const importer = canvasImportHandler(getHost);
  const extDir = await realpath(await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "drop-src-")));
  t.after(() => rm(extDir, { recursive: true, force: true }));

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const droppedImg = join(extDir, "角色设定.png");
  const droppedScript = join(extDir, "EP01剧本.md");
  const binaryBad = join(extDir, "bad.txt");
  await writeFile(droppedImg, png);
  await writeFile(droppedScript, "# 第一场\n雨夜月台");
  await writeFile(binaryBad, Buffer.from([0x68, 0x00, 0x69]));
  await mkdir(join(root, "docs"));
  await writeFile(join(root, "docs/outline.md"), "分集大纲内容");
  await symlink(droppedScript, join(root, "docs/escape.md"));

  const owner = { sessionId: "canvas", projectPath: root };
  const token = rememberComposerPickerSelection([droppedImg, droppedScript], 42);
  await assert.rejects(importer({ ...owner, token }, 99));
  const validToken = rememberComposerPickerSelection([droppedImg, droppedScript], 42);
  const imported = await importer({ ...owner, token: validToken }, 42);
  assert.equal(imported.length, 2);
  assert.equal(imported[0].kind, "image");
  assert.equal(imported[0].title, "角色设定.png");
  assert.equal(canvasFileKind(imported[0].path), "image");
  assert.deepEqual(await readFile(join(root, imported[0].path)), png);
  assert.deepEqual(imported[1], { kind: "text", title: "EP01剧本.md", text: "# 第一场\n雨夜月台" });

  const fromProject = await importer({ ...owner, projectFiles: ["docs/outline.md"] }, 42);
  assert.deepEqual(fromProject, [{ kind: "text", title: "outline.md", text: "分集大纲内容" }]);
  await assert.rejects(importer({ ...owner, projectFiles: ["../outside.md"] }, 42));
  await assert.rejects(importer({ ...owner, projectFiles: ["docs/escape.md"] }, 42));
  const badToken = rememberComposerPickerSelection([binaryBad], 42);
  await assert.rejects(importer({ ...owner, token: badToken }, 42), { errorCode: "MEDIA_INPUT_INVALID" });

  const pasted = await importer({
    ...owner,
    files: [{ name: "screenshot.png", mimeType: "image/png", data: png }],
  }, 42);
  assert.equal(pasted[0].kind, "image");

  // Verify board resilience across cloned tab objects, local undo, and model-switch retry
  const tabA = { id: "drama", kind: "drama" };
  const board = imageBoard(tabA, "import-s", root);
  assert.equal(imageBoard({ ...tabA }, "import-s", root), board);

  useAppStore.setState({
    page: "chat",
    activeSessionId: "import-s",
    sessions: [{ id: "import-s", projectPath: root }],
    workPanelOpen: true,
    activeWorkPanelTabId: "drama",
    workPanelTabs: [tabA],
  });
  t.mock.method(api, "canvasDocument", async () => ({ revision: "r1" }));
  t.mock.method(api, "canvasImport", async () => imported);
  board.update({ loading: false });

  await board.importFiles({ token: "mock" }, { target: "chat" });
  assert.equal(board.store.getState().nodes.length, 1);
  assert.equal(board.store.getState().nodes[0].title, "角色设定.png");
  assert.equal(board.store.getState().attachments.length, 1);
  const pinnedId = board.pinAttachmentToCanvas(board.store.getState().attachments[0].id);
  assert.ok(pinnedId);
  assert.equal(board.store.getState().nodes.length, 2);
  assert.equal(board.store.getState().attachments.length, 0);
  assert.ok(board.undo());
  assert.equal(board.store.getState().nodes.length, 1);

  // Failed video card under model A can be retried after switching to model B
  const imgId = board.store.getState().nodes[0].id;
  board.update(s => ({
    nodes: [
      ...s.nodes,
      {
        id: "vid1",
        kind: "video",
        title: "Clip",
        x: 0,
        y: 330,
        status: "failed",
        problem: "imageCount",
        job: { op: "generate", id: "vid1", kind: "video", title: "Clip", prompt: "Action", source: imgId, model: "old-video", ratio: "16:9" },
      },
    ],
  }));
  const quotedModels = [];
  t.mock.method(api, "canvasQuote", async req => {
    quotedModels.push(req.model);
    return { token: "q1", price: 0.2, unit: "request" };
  });
  t.mock.method(api, "canvasRender", async () => ({
    path: frame.replace("image-", "video-").replace(".png", ".mp4"),
    cost: 0.2,
  }));
  await board.send({ ...models, video: "new-video-h3" }, board.store.getState().nodes[1]);
  assert.deepEqual(quotedModels, ["new-video-h3"]);
  assert.equal(board.store.getState().nodes[1].status, "ready");
  assert.equal(board.store.getState().nodes[1].cost, 0.2);
  assert.match(board.store.getState().history.at(-1).reply, /¥0\.20/);
  assert.equal(board.store.getState().nodes[1].job.model, "new-video-h3");
});
