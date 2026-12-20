/**
 * Unit and user-path tests for computer-use vision helpers:
 * - Pre-annotation frame signatures and pixel diffing
 * - High-resolution zoomed crop and coordinate grid drawing
 * - Sparse accessibility OCR fallback heuristic and SoM node merging
 * - End-to-end service path: sparse window -> computer.ocr -> clickable OCR mark
 */
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const { build } = createRequire(new URL("../../../packages/agent-runtime/package.json", import.meta.url))(
  "esbuild",
);

async function loadModules(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pi-computer-vision-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stub = join(root, "electron-stub.mjs");
  await writeFile(
    stub,
    "export const desktopCapturer = { getSources: async () => [] };\n"
      + "export const systemPreferences = { getMediaAccessStatus: () => \"granted\" };\n"
      + "export const nativeImage = { createFromBitmap: () => ({ toPNG: () => Buffer.alloc(0) }) };\n",
  );
  const runtimeStub = join(root, "runtime-stub.mjs");
  await writeFile(runtimeStub, "export async function completeOneShot() { throw new Error('not injected'); }\n");

  const entry = join(root, "entry.ts");
  await writeFile(
    entry,
    `export * from ${JSON.stringify(fileURLToPath(new URL("../electron/main/computer-use/vision.ts", import.meta.url)))};\n`
      + `export * from ${JSON.stringify(fileURLToPath(new URL("../electron/main/computer-use/capture.ts", import.meta.url)))};\n`
      + `export * from ${JSON.stringify(fileURLToPath(new URL("../electron/main/computer-use/service.ts", import.meta.url)))};\n`
      + `export { computeFrameDiff } from ${JSON.stringify(fileURLToPath(new URL("../../../packages/computer-use/src/diff.ts", import.meta.url)))};\n`,
  );

  const outfile = join(root, "bundle.mjs");
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    alias: { electron: stub, "@pi-desktop/agent-runtime": runtimeStub },
  });
  return import(pathToFileURL(outfile).href);
}

function solidBgra(width, height, b, g, r) {
  const buf = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    buf[i * 4] = b;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = r;
    buf[i * 4 + 3] = 255;
  }
  return buf;
}

test("sampleFrameSignature and computeFrameDiff detect real UI changes and ignore identical frames", async (t) => {
  const { sampleFrameSignature, computeFrameDiff } = await loadModules(t);
  const a = solidBgra(128, 128, 240, 240, 240);
  const b = solidBgra(128, 128, 240, 240, 240);
  const sigA = sampleFrameSignature(a, 128, 128);
  const sigB = sampleFrameSignature(b, 128, 128);
  assert.ok(sigA && sigB);
  assert.equal(computeFrameDiff(sigA, sigB), 0);

  // Paint a dark 64x64 quadrant (~25% of the window).
  for (let y = 0; y < 64; y += 1) {
    for (let x = 0; x < 64; x += 1) {
      const idx = (y * 128 + x) * 4;
      b[idx] = 20;
      b[idx + 1] = 20;
      b[idx + 2] = 20;
    }
  }
  const sigChanged = sampleFrameSignature(b, 128, 128);
  const diff = computeFrameDiff(sigA, sigChanged);
  assert.ok(diff >= 0.2 && diff <= 0.3, `expected ~0.25 diff, got ${diff}`);
});

test("cropAndScaleBgra extracts the requested sub-region and drawZoomGridBgra overlays reference ticks", async (t) => {
  const { cropAndScaleBgra, drawZoomGridBgra } = await loadModules(t);
  const src = solidBgra(400, 400, 250, 250, 250);
  // Fill bottom-right quadrant [200..400, 200..400] with blue.
  for (let y = 200; y < 400; y += 1) {
    for (let x = 200; x < 400; x += 1) {
      const idx = (y * 400 + x) * 4;
      src[idx] = 220;
      src[idx + 1] = 60;
      src[idx + 2] = 20;
    }
  }
  const cropped = cropAndScaleBgra(src, 400, 400, { x: 500, y: 500, width: 500, height: 500 }, 1280);
  assert.ok(cropped);
  assert.equal(cropped.width, 200);
  assert.equal(cropped.height, 200);
  // Sample centre of crop before grid drawing: should match blue quadrant.
  const centerIdx = (100 * 200 + 100) * 4;
  assert.equal(cropped.bitmap[centerIdx], 220);
  assert.equal(cropped.bitmap[centerIdx + 2], 20);

  drawZoomGridBgra(cropped.bitmap, cropped.width, cropped.height);
  // Dashed grid line at x=500/1000 (pixel ~100) should modify pixel color along dashed runs.
  const tickX = Math.round(0.5 * (cropped.width - 1));
  const lineIdx = (2 * cropped.width + tickX) * 4;
  assert.notEqual(cropped.bitmap[lineIdx + 1], 60, "expected zoom grid line to blend onto crop");
});

test("shouldRunOcrFallback respects secureInput and triggers on sparse or partial trees", async (t) => {
  const { shouldRunOcrFallback } = await loadModules(t);
  const baseInspection = {
    grantId: "cug_1",
    revision: 1,
    bounds: { x: 0, y: 0, width: 1000, height: 800 },
    fidelity: "full",
    nodes: [],
    truncated: false,
    secureInput: false,
  };
  assert.equal(shouldRunOcrFallback(baseInspection), true, "empty a11y tree needs OCR");
  assert.equal(shouldRunOcrFallback({ ...baseInspection, secureInput: true }), false, "never OCR during secure input");

  const denseNodes = Array.from({ length: 15 }, (_, i) => ({
    uid: `0.${i}#a1`,
    role: "AXButton",
    label: `Btn ${i}`,
    hasValue: false,
    enabled: true,
    focused: false,
    bounds: { x: 10, y: 10 + i * 30, width: 80, height: 24 },
    actions: ["click"],
  }));
  assert.equal(shouldRunOcrFallback({ ...baseInspection, nodes: denseNodes }), false, "dense full tree skips OCR");
  assert.equal(
    shouldRunOcrFallback({ ...baseInspection, fidelity: "partial", nodes: denseNodes }),
    true,
    "partial fidelity still triggers OCR",
  );
});

test("mergeOcrNodes deduplicates covered a11y nodes, ignores huge containers, and preserves reading order", async (t) => {
  const { mergeOcrNodes } = await loadModules(t);
  const windowBounds = { x: 100, y: 200, width: 1000, height: 600 };
  const a11yNodes = [
    {
      // Huge window container must not swallow OCR boxes inside it.
      uid: "#root",
      role: "Window",
      label: "WeChat",
      hasValue: false,
      enabled: true,
      focused: false,
      bounds: { x: 100, y: 200, width: 1000, height: 600 },
      actions: [],
    },
    {
      uid: "0.1#ab",
      role: "Button",
      label: "Close",
      hasValue: false,
      enabled: true,
      focused: false,
      bounds: { x: 1020, y: 210, width: 60, height: 24 },
      actions: ["click"],
    },
  ];
  const ocrBoxes = [
    // Overlaps existing Close button -> should be deduplicated.
    { text: "Close", bounds: { x: 0.92, y: 0.015, width: 0.06, height: 0.04 } },
    // Lower item first in input to verify top-to-bottom reading-order sort.
    { text: "发送", bounds: { x: 0.8, y: 0.85, width: 0.08, height: 0.05 } },
    { text: "文件传输助手", bounds: { x: 0.1, y: 0.2, width: 0.18, height: 0.05 } },
  ];
  const { nodes, addedCount } = mergeOcrNodes(a11yNodes, ocrBoxes, windowBounds, 50);
  assert.equal(addedCount, 2);
  assert.equal(nodes.length, 4);
  assert.equal(nodes[2].source, "ocr");
  assert.equal(nodes[2].uid, "ocr:1");
  assert.equal(nodes[2].label, "文件传输助手");
  assert.equal(nodes[3].label, "发送");
  assert.deepEqual(nodes[3].bounds, { x: 900, y: 710, width: 80, height: 30 });
});

test("annotateBitmapWithMarks filters to zoomed region while keeping global mark indices", async (t) => {
  const { annotateBitmapWithMarks } = await loadModules(t);
  const windowBounds = { x: 0, y: 0, width: 1000, height: 1000 };
  const nodes = [
    {
      uid: "0.1#a",
      role: "Button",
      label: "Outside",
      hasValue: false,
      enabled: true,
      focused: false,
      bounds: { x: 50, y: 50, width: 80, height: 30 },
      actions: ["click"],
    },
    {
      uid: "ocr:1",
      source: "ocr",
      role: "OCR",
      label: "Inside",
      hasValue: false,
      enabled: true,
      focused: false,
      bounds: { x: 600, y: 600, width: 100, height: 40 },
      actions: ["click"],
    },
  ];
  const bmp = solidBgra(400, 400, 255, 255, 255);
  const drawn = annotateBitmapWithMarks(bmp, 400, 400, windowBounds, nodes, {
    x: 500,
    y: 500,
    width: 500,
    height: 500,
  });
  assert.equal(drawn, 1, "only the node inside the zoomed sub-region should be drawn");
});

test("service user path enriches sparse windows via computer.ocr and clicks an OCR mark via basis coordinates", async (t) => {
  const { createComputerUseTool } = await loadModules(t);
  const hostCalls = [];
  const grant = {
    grantId: "cug_ocr",
    revision: 2,
    scope: "desktop",
    targetId: "55:9",
    targetLabel: "WeChat",
    appKey: "wechat",
    bounds: { x: 100, y: 100, width: 1000, height: 800 },
    inputPolicy: "autonomous-in-scope",
    capture: "a11y-and-pixels",
    remainingBudget: 5,
    sessionId: "s-ocr",
    createdAt: "2026-12-06T00:00:00.000Z",
    expiresAt: "2026-12-06T00:15:00.000Z",
    state: "active",
  };
  let active = grant;
  const host = {
    call: async (method, params) => {
      hostCalls.push({ method, params });
      if (method === "settings.get") {
        return { computerUse: { enabled: true, model: { providerId: "p1", modelId: "m1" } } };
      }
      if (method === "computer.grantDescribe") return { grant: active };
      if (method === "computer.grantRevoke") {
        active = null;
        return { revoked: true };
      }
      if (method === "computer.listTargets") return { targets: [] };
      if (method === "computer.listApps") return { apps: [] };
      if (method === "computer.inspect") {
        return {
          grantId: "cug_ocr",
          revision: 2,
          bounds: grant.bounds,
          fidelity: "full",
          nodes: [],
          truncated: false,
          secureInput: false,
        };
      }
      if (method === "computer.ocr") {
        return {
          boxes: [{ text: "发送", bounds: { x: 0.8, y: 0.9, width: 0.1, height: 0.05 }, confidence: 0.98 }],
        };
      }
      if (method === "computer.act") {
        return { grantId: "cug_ocr", revision: 2, remainingBudget: 4, dispatched: "window-event" };
      }
      throw new Error(`unexpected host call: ${method}`);
    },
  };

  let decisionIdx = 0;
  const seenPrompts = [];
  const tool = createComputerUseTool({
    getHost: () => host,
    overlay: { apply: () => {} },
    resolveProvider: async () => ({
      id: "p1",
      name: "P",
      modelId: "m1",
      supportsVision: true,
      apiKey: "",
      supportsReasoning: false,
      supportedThinkingLevels: ["off"],
    }),
    capture: async ({ enrichNodes }) => {
      await enrichNodes?.("iVBORw0KGgo=");
      return { mimeType: "image/png", base64: "iVBORw0KGgo=", width: 1000, height: 800 };
    },
    complete: async (_provider, ctx) => {
      const firstContent = ctx.messages[0].content;
      const text = Array.isArray(firstContent) ? firstContent[0].text : firstContent;
      seenPrompts.push(text);
      decisionIdx += 1;
      if (decisionIdx === 1) {
        return { text: '{"kind":"action","action":{"kind":"click","mark":1},"note":"click OCR Send button"}' };
      }
      if (decisionIdx === 3) return { text: '{"verdict":"complete"}' };
      return { text: '{"kind":"done","summary":"clicked Send"}' };
    },
  });

  const result = await tool({
    sessionId: "s-ocr",
    toolCallId: "tc-1",
    args: { instruction: "点击发送按钮" },
    signal: new AbortController().signal,
  });

  assert.equal(result.ok, true);
  assert.ok(seenPrompts[0].includes("Native OS OCR merged 1 text box"), "model should be told OCR boxes were merged");
  assert.ok(seenPrompts[0].includes('[1] uid=ocr:1 · OCR · "发送"'), "OCR box should appear as mark [1]");
  const actCall = hostCalls.find((c) => c.method === "computer.act");
  assert.ok(actCall, "clicking OCR mark must dispatch computer.act");
  assert.equal(actCall.params.action.uid, undefined, "fake OCR uid must not be sent to host-core");
  // Box [0.8..0.9, 0.9..0.95] on 1000x800 -> centre at window-relative (850, 740).
  assert.deepEqual(actCall.params.action.point, { x: 850, y: 740 });
  assert.deepEqual(actCall.params.action.basis, { revision: 2, bounds: grant.bounds });
});
