import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const {
  captureVideoPoster,
  claimActiveTranscriptMedia,
  clearMediaPlaybackTime,
  getCachedMediaPlaybackTime,
  getCachedVideoMeta,
  observeTranscriptMediaProximity,
  releaseActiveTranscriptMedia,
  rememberMediaPlaybackTime,
  rememberVideoAspectRatio,
  resetTranscriptMediaCachesForTest,
  restoreMediaPlaybackTime,
} = await import("../src/lib/transcript-media-lifecycle.ts");
const {
  clearImagePreviewResizeCacheForTest,
  downscaleImageDataUrlWithFactory,
  normalizePreviewMaxEdge,
  pngHasTransparency,
} = await import("../electron/main/ipc/image-preview-resize-core.ts");

function makePngHeader(colorType, extraChunks = []) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(2000, 0);
  ihdrData.writeUInt32BE(1000, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = colorType;
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdr = Buffer.concat([ihdrLen, Buffer.from("IHDR", "ascii"), ihdrData, Buffer.alloc(4)]);
  const chunks = extraChunks.map(([type, data]) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    return Buffer.concat([len, Buffer.from(type, "ascii"), data, Buffer.alloc(4)]);
  });
  return Buffer.concat([sig, ihdr, ...chunks]);
}

test("observeTranscriptMediaProximity shares one observer per viewport/margin and cleans up", () => {
  const original = {
    ResizeObserver: globalThis.ResizeObserver,
    IntersectionObserver: globalThis.IntersectionObserver,
  };
  const intersections = [];
  let resizeCb;
  globalThis.ResizeObserver = class {
    observed = new Set();
    constructor(cb) { resizeCb = cb; }
    observe(el) { this.observed.add(el); }
    disconnect() { this.observed.clear(); }
  };
  globalThis.IntersectionObserver = class {
    observed = new Set();
    constructor(cb, options) { this.cb = cb; this.options = options; intersections.push(this); }
    observe(el) { this.observed.add(el); }
    unobserve(el) { this.observed.delete(el); }
    disconnect() { this.observed.clear(); }
  };
  try {
    let standaloneState = null;
    const stopStandalone = observeTranscriptMediaProximity({ closest: () => null }, 1, (near) => {
      standaloneState = near;
    });
    assert.equal(standaloneState, true);
    stopStandalone();

    const viewport = { clientHeight: 800 };
    const a = { closest: () => viewport };
    const b = { closest: () => viewport };
    const states = { a: [], b: [] };
    const stopA = observeTranscriptMediaProximity(a, 1, (near) => states.a.push(near));
    const stopB = observeTranscriptMediaProximity(b, 1, (near) => states.b.push(near));
    assert.equal(intersections.length, 1);
    assert.equal(intersections[0].options.rootMargin, "800px 0px");
    assert.equal(intersections[0].observed.size, 2);

    intersections[0].cb([{ target: a, isIntersecting: true }, { target: b, isIntersecting: false }]);
    assert.deepEqual(states.a, [true]);
    assert.deepEqual(states.b, [false]);

    viewport.clientHeight = 500;
    resizeCb();
    assert.equal(intersections.length, 2);
    assert.equal(intersections[1].options.rootMargin, "500px 0px");
    assert.equal(intersections[1].observed.size, 2);

    stopA();
    assert.equal(intersections[1].observed.size, 1);
    stopB();
    assert.equal(intersections[1].observed.size, 0);
  } finally {
    Object.assign(globalThis, original);
  }
});

test("single-active-media coordinator pauses previous clip when another starts playing", () => {
  resetTranscriptMediaCachesForTest();
  const makeMedia = () => ({
    paused: false,
    pauses: 0,
    pause() {
      this.paused = true;
      this.pauses += 1;
    },
  });
  const first = makeMedia();
  const second = makeMedia();
  claimActiveTranscriptMedia(first);
  assert.equal(first.pauses, 0);
  claimActiveTranscriptMedia(second);
  assert.equal(first.pauses, 1);
  assert.equal(first.paused, true);
  assert.equal(second.pauses, 0);
  releaseActiveTranscriptMedia(second);
  claimActiveTranscriptMedia(first);
  assert.equal(second.pauses, 0);
});

test("video metadata cache stores valid aspect ratios with LRU eviction", () => {
  resetTranscriptMediaCachesForTest();
  assert.equal(rememberVideoAspectRatio("pi-media://scratch/a.mp4", 1920, 1080), 1920 / 1080);
  assert.equal(getCachedVideoMeta("pi-media://scratch/a.mp4")?.aspectRatio, 1920 / 1080);
  assert.equal(rememberVideoAspectRatio("pi-media://scratch/bad.mp4", 0, 100), undefined);
  assert.equal(rememberVideoAspectRatio("pi-media://scratch/extreme.mp4", 5000, 10), undefined);
  for (let i = 0; i < 45; i += 1) {
    rememberVideoAspectRatio(`pi-media://scratch/v-${i}.mp4`, 1280, 720);
  }
  assert.equal(getCachedVideoMeta("pi-media://scratch/a.mp4"), undefined);
  assert.equal(getCachedVideoMeta("pi-media://scratch/v-44.mp4")?.aspectRatio, 1280 / 720);
});

test("pngHasTransparency and normalizePreviewMaxEdge classify inputs accurately", () => {
  assert.equal(pngHasTransparency(makePngHeader(2)), false); // RGB opaque
  assert.equal(pngHasTransparency(makePngHeader(6)), true); // RGBA
  assert.equal(pngHasTransparency(makePngHeader(4)), true); // Grayscale + alpha
  assert.equal(pngHasTransparency(makePngHeader(3, [["tRNS", Buffer.from([0])]])), true);
  assert.equal(pngHasTransparency(makePngHeader(3, [["IDAT", Buffer.from([1, 2, 3])]])), false);
  assert.equal(pngHasTransparency(Buffer.from("not a png")), false);

  assert.equal(normalizePreviewMaxEdge(160), 160);
  assert.equal(normalizePreviewMaxEdge(12), 64);
  assert.equal(normalizePreviewMaxEdge(9999), 2048);
  assert.equal(normalizePreviewMaxEdge(0), undefined);
  assert.equal(normalizePreviewMaxEdge(NaN), undefined);
});

test("downscaleImageDataUrlWithFactory resizes opaque PNG to JPEG, preserves alpha PNG, and caches results", () => {
  clearImagePreviewResizeCacheForTest();
  let createCalls = 0;
  const fakeFactory = {
    createFromBuffer() {
      createCalls += 1;
      return {
        isEmpty: () => false,
        getSize: () => ({ width: 2400, height: 1200 }),
        resize({ width, height }) {
          assert.equal(width, 960);
          assert.equal(height, 480);
          return {
            isEmpty: () => false,
            getSize: () => ({ width, height }),
            resize() { return this; },
            toPNG: () => Buffer.alloc(60, 0x22),
            toJPEG: () => Buffer.alloc(30, 0x33),
          };
        },
        toPNG: () => Buffer.alloc(60, 0x22),
        toJPEG: () => Buffer.alloc(30, 0x33),
      };
    },
  };

  const opaqueBytes = Buffer.concat([makePngHeader(2), Buffer.alloc(200, 0xaa)]);
  const opaqueResult = {
    kind: "image",
    dataUrl: `data:image/png;base64,${opaqueBytes.toString("base64")}`,
    size: opaqueBytes.length,
  };
  const first = downscaleImageDataUrlWithFactory(opaqueResult, 960, fakeFactory);
  assert.equal(first.downscaled, true);
  assert.equal(first.sourceMime, "image/png");
  assert.equal(first.width, 2400);
  assert.equal(first.height, 1200);
  assert.ok(first.dataUrl.startsWith("data:image/jpeg;base64,"));
  assert.equal(first.size, 30);

  // Second request hits the cache without decoding again and preserves sourceMime.
  const second = downscaleImageDataUrlWithFactory(opaqueResult, 960, fakeFactory);
  assert.equal(second.dataUrl, first.dataUrl);
  assert.equal(second.sourceMime, "image/png");
  assert.equal(createCalls, 1);

  // Transparent PNG stays PNG.
  const alphaBytes = Buffer.concat([makePngHeader(6), Buffer.alloc(200, 0xbb)]);
  const alphaResult = {
    kind: "image",
    dataUrl: `data:image/png;base64,${alphaBytes.toString("base64")}`,
    size: alphaBytes.length,
  };
  const alphaOut = downscaleImageDataUrlWithFactory(alphaResult, 960, fakeFactory);
  assert.equal(alphaOut.downscaled, true);
  assert.equal(alphaOut.sourceMime, "image/png");
  assert.ok(alphaOut.dataUrl.startsWith("data:image/png;base64,"));
  assert.equal(alphaOut.size, 60);

  // SVG and GIF bypass downscaling untouched.
  const gif = { kind: "image", dataUrl: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", size: 35 };
  assert.equal(downscaleImageDataUrlWithFactory(gif, 160, fakeFactory), gif);
});

test("media playback position persists across unmount/remount and clears on ended", () => {
  resetTranscriptMediaCachesForTest();
  const url = "pi-media://scratch/clip.mp4";
  rememberMediaPlaybackTime(url, 18.5, 60);
  assert.equal(getCachedMediaPlaybackTime(url), 18.5);

  const remounted = { currentTime: 0, duration: 60 };
  restoreMediaPlaybackTime(remounted, url);
  assert.equal(remounted.currentTime, 18.5);

  // Near-end timestamp clears instead of reopening at the very end.
  rememberMediaPlaybackTime(url, 59.7, 60);
  assert.equal(getCachedMediaPlaybackTime(url), undefined);

  rememberMediaPlaybackTime(url, 12, 60);
  clearMediaPlaybackTime(url);
  assert.equal(getCachedMediaPlaybackTime(url), undefined);
});

test("captureVideoPoster refreshes cached frame when forced on pause/seek", () => {
  resetTranscriptMediaCachesForTest();
  const originalDocument = globalThis.document;
  let frameTag = "frame0";
  globalThis.document = {
    createElement: (tag) => {
      assert.equal(tag, "canvas");
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {} }),
        toDataURL: () => `data:image/jpeg;base64,${frameTag}`,
      };
    },
  };
  try {
    const url = "pi-media://scratch/poster.mp4";
    const video = { readyState: 3, videoWidth: 1280, videoHeight: 720 };
    assert.equal(captureVideoPoster(video, url), "data:image/jpeg;base64,frame0");
    frameTag = "frame12";
    // Without force, keep initial cached poster.
    assert.equal(captureVideoPoster(video, url), "data:image/jpeg;base64,frame0");
    // With force (pause/seek), replace with the current frame.
    assert.equal(captureVideoPoster(video, url, true), "data:image/jpeg;base64,frame12");
    assert.equal(getCachedVideoMeta(url)?.poster, "data:image/jpeg;base64,frame12");
  } finally {
    globalThis.document = originalDocument;
  }
});
