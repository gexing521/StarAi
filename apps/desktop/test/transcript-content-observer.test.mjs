import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { observeTranscriptContent, scheduleTranscriptContent } = await import("../src/lib/transcript-content-observer.ts");

test("content observers share viewport work and dispose after the last shell", () => {
  const original = { ResizeObserver: globalThis.ResizeObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame };
  const frames = new Map();
  const observers = [];
  let sequence = 0;
  globalThis.requestAnimationFrame = callback => { frames.set(++sequence, callback); return sequence; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  globalThis.ResizeObserver = class {
    observed = new Set();
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(element) { this.observed.add(element); }
    unobserve(element) { this.observed.delete(element); }
    disconnect() { this.observed.clear(); }
  };
  try {
    const viewport = new EventTarget();
    viewport.ownerDocument = new EventTarget();
    const first = { closest: () => viewport };
    const second = { closest: () => viewport };
    let firstCalls = 0;
    let secondCalls = 0;
    const stopFirst = observeTranscriptContent(first, () => firstCalls++);
    const stopSecond = observeTranscriptContent(second, () => secondCalls++);
    assert.equal(observers.length, 1);
    assert.equal(observers[0].observed.size, 3);
    viewport.dispatchEvent(new Event("scroll"));
    viewport.dispatchEvent(new Event("focusin"));
    observers[0].callback();
    assert.equal(frames.size, 1);
    const callbacks = [...frames.values()]; frames.clear();
    callbacks.forEach(callback => callback());
    assert.equal(firstCalls, 1); assert.equal(secondCalls, 1);
    stopFirst();
    viewport.dispatchEvent(new Event("scroll"));
    assert.equal(frames.size, 1);
    stopSecond();
    assert.equal(frames.size, 0);
    assert.equal(observers[0].observed.size, 0);
    viewport.dispatchEvent(new Event("scroll"));
    viewport.ownerDocument.dispatchEvent(new Event("selectionchange"));
    assert.equal(frames.size, 0);
    const stopRemount = observeTranscriptContent(first, () => firstCalls++);
    assert.equal(observers.length, 2);
    stopRemount();
    assert.equal(frames.size, 0);
  } finally { Object.assign(globalThis, original); }
});

test("content outside a transcript does not allocate viewport resources", () => {
  const stop = observeTranscriptContent({ closest: () => null }, () => assert.fail("unexpected callback"));
  stop();
});

test("native boundary notifications wake only crossing shells and resize margins with the viewport", () => {
  const original = { ResizeObserver: globalThis.ResizeObserver, IntersectionObserver: globalThis.IntersectionObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame };
  const frames = new Map();
  const flush = () => { for (const callback of frames.values()) callback(); frames.clear(); };
  globalThis.requestAnimationFrame = callback => { frames.set(1, callback); return 1; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  const boundaries = [];
  let resize;
  globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe() {} unobserve() {} disconnect() {}
  };
  globalThis.IntersectionObserver = class {
    observed = new Set();
    constructor(callback, options) { this.callback = callback; this.options = options; boundaries.push(this); }
    observe(el) { this.observed.add(el); }
    unobserve(el) { this.observed.delete(el); }
    disconnect() { this.observed.clear(); }
  };
  try {
    const viewport = Object.assign(new EventTarget(), { clientHeight: 600, ownerDocument: new EventTarget() });
    const rows = Array.from({ length: 1000 }, () => ({ closest: () => viewport }));
    const calls = [];
    const stop = rows.map((row, i) => observeTranscriptContent(row, () => calls.push(i)));
    flush(); calls.length = 0;
    viewport.dispatchEvent(new Event("scroll"));
    assert.equal(frames.size, 0);
    assert.deepEqual(boundaries.map(b => b.options.rootMargin), ["1800px 0px", "3000px 0px"]);
    for (const boundary of boundaries) boundary.callback([{ target: rows[32] }, { target: rows[42] }]);
    stop[42](); flush();
    assert.deepEqual(calls, [32]);
    viewport.clientHeight = 300;
    resize([{ target: viewport }]);
    assert.equal(boundaries[0].observed.size, 0);
    assert.equal(boundaries[2].options.rootMargin, "900px 0px");
    stop.forEach((dispose, index) => { if (index !== 42) dispose(); });
    assert.equal(frames.size, 0);
    assert(boundaries.every(b => b.observed.size === 0));
  } finally { Object.assign(globalThis, original); }
});

test("scheduleTranscriptContent re-queues one observed shell across frame delivery", () => {
  const original = { ResizeObserver: globalThis.ResizeObserver, IntersectionObserver: globalThis.IntersectionObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame };
  const frames = new Map();
  let nextFrame = 0;
  const flush = () => {
    const queued = [...frames.values()];
    frames.clear();
    for (const callback of queued) callback();
  };
  globalThis.requestAnimationFrame = callback => { const id = ++nextFrame; frames.set(id, callback); return id; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  globalThis.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  try {
    const viewport = Object.assign(new EventTarget(), { clientHeight: 600, ownerDocument: new EventTarget() });
    const row = { closest: () => viewport };
    let calls = 0;
    const stop = observeTranscriptContent(row, () => {
      calls++;
      // Scheduling inside a frame callback must survive the current batch clear.
      if (calls === 1) scheduleTranscriptContent(row);
    });
    flush();
    assert.equal(calls, 1);
    assert.equal(frames.size, 1);
    flush();
    assert.equal(calls, 2);
    assert.equal(frames.size, 0);
    scheduleTranscriptContent({ closest: () => null });
    assert.equal(frames.size, 0);
    stop();
  } finally { Object.assign(globalThis, original); }
});

test("document selectionchange outside the transcript viewport does not wake transcript shells", () => {
  const original = {
    ResizeObserver: globalThis.ResizeObserver,
    IntersectionObserver: globalThis.IntersectionObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  const frames = new Map();
  let nextFrame = 0;
  const flush = () => {
    const queued = [...frames.values()];
    frames.clear();
    for (const callback of queued) callback();
  };
  globalThis.requestAnimationFrame = callback => { const id = ++nextFrame; frames.set(id, callback); return id; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  globalThis.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  try {
    const composerNode = {};
    const transcriptNode = {};
    let currentSelection = { isCollapsed: true, anchorNode: composerNode, focusNode: composerNode };
    const doc = Object.assign(new EventTarget(), { getSelection: () => currentSelection });
    const viewport = Object.assign(new EventTarget(), {
      clientHeight: 600,
      ownerDocument: doc,
      contains: node => node === transcriptNode,
      getBoundingClientRect: () => ({ top: 40 }),
    });
    const row = { closest: () => viewport };
    let calls = 0;
    let lastMetrics = null;
    const stop = observeTranscriptContent(row, (metrics) => {
      calls += 1;
      lastMetrics = metrics;
    });
    flush();
    assert.equal(calls, 1);
    assert.deepEqual(lastMetrics, { top: 40, height: 600 });

    // Typing / moving caret in the composer must not wake transcript shells.
    doc.dispatchEvent(new Event("selectionchange"));
    assert.equal(frames.size, 0);

    // Selecting text inside the transcript wakes shells, and clearing it wakes once more.
    currentSelection = { isCollapsed: false, anchorNode: transcriptNode, focusNode: transcriptNode };
    doc.dispatchEvent(new Event("selectionchange"));
    assert.equal(frames.size, 1);
    flush();
    assert.equal(calls, 2);

    currentSelection = { isCollapsed: true, anchorNode: composerNode, focusNode: composerNode };
    doc.dispatchEvent(new Event("selectionchange"));
    assert.equal(frames.size, 1);
    flush();
    assert.equal(calls, 3);

    // Subsequent composer caret changes stay quiet again.
    doc.dispatchEvent(new Event("selectionchange"));
    assert.equal(frames.size, 0);
    stop();
  } finally {
    Object.assign(globalThis, original);
  }
});
