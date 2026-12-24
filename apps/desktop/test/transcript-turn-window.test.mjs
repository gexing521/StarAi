import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const {
  shouldMountTranscriptContent,
  TURN_ENTRY_SCREENS,
  TURN_EXIT_SCREENS,
} = await import("../src/lib/transcript-content-window.ts");
const {
  MARKDOWN_CHUNK_SIZE,
  observeTranscriptTurnWindow,
  partitionMarkdownBlocks,
  stripMarkdownPreview,
  turnContainsMessage,
  turnPlaceholderExcerpt,
} = await import("../src/lib/transcript-turn-window.ts");

test("turn window bounds mounted turns tightly across a 1000-turn transcript", () => {
  let mounted = Array.from({ length: 1000 }, () => true);
  for (const scrollTop of [0, 15000, 75000, 150000, 220000, 80000, 0]) {
    mounted = mounted.map((previous, index) =>
      shouldMountTranscriptContent({
        top: index * 250 - scrollTop,
        bottom: (index + 1) * 250 - scrollTop,
        viewportHeight: 600,
        measuredHeight: 250,
        measuredWidth: 760,
        width: 760,
        mounted: previous,
        protected: false,
        entryScreens: TURN_ENTRY_SCREENS,
        exitScreens: TURN_EXIT_SCREENS,
      }),
    );
    assert(
      mounted.filter(Boolean).length <= 19,
      `expected bounded mounted turns, got ${mounted.filter(Boolean).length}`,
    );
    const visible = Math.floor(scrollTop / 250);
    assert(mounted.slice(visible, visible + 3).every(Boolean));
  }
});

test("observeTranscriptTurnWindow uses 2/3-screen boundaries and ignores composer selectionchange", () => {
  const original = {
    ResizeObserver: globalThis.ResizeObserver,
    IntersectionObserver: globalThis.IntersectionObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  const frames = new Map();
  let nextFrame = 0;
  const flush = () => {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const cb of callbacks) cb();
  };
  const boundaries = [];
  globalThis.requestAnimationFrame = (cb) => { const id = ++nextFrame; frames.set(id, cb); return id; };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  globalThis.IntersectionObserver = class {
    observed = new Set();
    constructor(cb, options) { this.cb = cb; this.options = options; boundaries.push(this); }
    observe(el) { this.observed.add(el); }
    unobserve(el) { this.observed.delete(el); }
    disconnect() { this.observed.clear(); }
  };
  try {
    const composerNode = {};
    const turnNode = {};
    let selection = { isCollapsed: true, anchorNode: composerNode, focusNode: composerNode };
    const doc = Object.assign(new EventTarget(), { getSelection: () => selection });
    const viewport = Object.assign(new EventTarget(), {
      clientHeight: 700,
      ownerDocument: doc,
      contains: (node) => node === turnNode,
      getBoundingClientRect: () => ({ top: 20 }),
    });
    const row = { closest: () => viewport };
    let calls = 0;
    const stop = observeTranscriptTurnWindow(row, () => { calls += 1; });
    assert.deepEqual(
      boundaries.map((b) => b.options.rootMargin),
      ["1400px 0px", "2100px 0px"],
    );
    flush();
    assert.equal(calls, 1);

    doc.dispatchEvent(new Event("selectionchange"));
    assert.equal(frames.size, 0);

    selection = { isCollapsed: false, anchorNode: turnNode, focusNode: turnNode };
    doc.dispatchEvent(new Event("selectionchange"));
    assert.equal(frames.size, 1);
    flush();
    assert.equal(calls, 2);

    stop();
    assert(boundaries.every((b) => b.observed.size === 0));
  } finally {
    Object.assign(globalThis, original);
  }
});

test("turnContainsMessage matches turn ids, answers, tools, and delegated subagent rows", () => {
  const entry = {
    kind: "assistant-turn",
    id: "turn-1",
    anchorId: "anchor-1",
    parts: [
      {
        kind: "activity",
        items: [
          {
            kind: "tool",
            message: { id: "tool-1", role: "tool", content: "", createdAt: "" },
            delegate: {
              items: [
                {
                  kind: "message",
                  message: { id: "sub-msg-1", role: "assistant", content: "hi", createdAt: "" },
                },
              ],
            },
          },
        ],
      },
      {
        kind: "message",
        message: { id: "reply-1", role: "assistant", content: "Final answer text", createdAt: "" },
      },
    ],
  };

  assert.equal(turnContainsMessage(entry, "turn-1"), true);
  assert.equal(turnContainsMessage(entry, "anchor-1"), true);
  assert.equal(turnContainsMessage(entry, "tool-1"), true);
  assert.equal(turnContainsMessage(entry, "sub-msg-1"), true);
  assert.equal(turnContainsMessage(entry, "reply-1"), true);
  assert.equal(turnContainsMessage(entry, "other-id"), false);
  assert.equal(turnContainsMessage(entry, undefined), false);
});

test("turnPlaceholderExcerpt extracts a bounded plain excerpt without DOM reads", () => {
  const longText = "A".repeat(400);
  const entry = {
    kind: "assistant-turn",
    id: "t1",
    anchorId: "t1",
    parts: [
      { kind: "message", message: { id: "m1", role: "assistant", content: "Earlier", createdAt: "" } },
      { kind: "message", message: { id: "m2", role: "assistant", content: `  ${longText}  `, createdAt: "" } },
    ],
  };
  const excerpt = turnPlaceholderExcerpt(entry);
  assert.equal(excerpt.length, 280);
  assert.equal(excerpt, "A".repeat(280));

  const emptyEntry = { kind: "assistant-turn", id: "t2", anchorId: "t2", parts: [] };
  assert.equal(turnPlaceholderExcerpt(emptyEntry), "");
});

test("partitionMarkdownBlocks groups consecutive prose into recyclable chunks while isolating fences and tables", () => {
  const blocks = [
    "Para 0\n\n",
    "Para 1\n\n",
    "Para 2\n\n",
    "Para 3\n\n",
    "Para 4\n\n",
    "Para 5\n\n",
    "Para 6\n\n",
    "```ts\nconst x = 1;\n```\n\n",
    "Para 7\n\n",
    "A | B\n--- | ---\n1 | 2\n\n",
    "Para 8",
  ];
  const full = blocks.join("");
  const { groups, hasStateful } = partitionMarkdownBlocks(blocks, full, MARKDOWN_CHUNK_SIZE);
  assert.equal(hasStateful, true);
  assert.deepEqual(
    groups.map((g) => (g.kind === "chunk" ? `chunk:${g.items.length}` : `single:${g.item.index}`)),
    ["chunk:6", "chunk:1", "single:7", "chunk:1", "single:9", "chunk:1"],
  );
  // Every slice preserves its exact source offset in preparedText.
  for (const group of groups) {
    const slices = group.kind === "chunk" ? group.items : [group.item];
    for (const slice of slices) {
      assert.equal(full.slice(slice.start, slice.start + slice.raw.length), slice.originalRaw);
    }
  }
});

test("stripMarkdownPreview hides raw URLs and Markdown syntax in chunk placeholders", () => {
  const raw = "### Summary\n\n> Read **bold** [Release Notes](https://internal.example/token=secret) and ![chart](./plot.png) with `npm test`.";
  const clean = stripMarkdownPreview(raw);
  assert.equal(clean, "Summary\n\nRead bold Release Notes and chart with npm test.");
  assert.ok(!clean.includes("https://"));
  assert.ok(!clean.includes("###"));
  assert.ok(!clean.includes("**"));

  const { groups } = partitionMarkdownBlocks([raw], raw, MARKDOWN_CHUNK_SIZE);
  assert.equal(groups[0].kind, "chunk");
  assert.equal(groups[0].excerpt, clean);
});
