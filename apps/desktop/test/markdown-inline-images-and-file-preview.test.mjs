import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { catalogs } from "@pi-desktop/i18n";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import {
  extractMarkdownInlineImages,
  findMarkdownElementForOffset,
  isSafeRasterDataImageUri,
  lineStartOffset,
} from "../src/lib/markdown-inline-images.ts";
import { MAX_FILE_PREVIEW_MARKDOWN_CODE_UNITS } from "../src/lib/render-content-limits.ts";

const PNG_1X1 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";

test("extractMarkdownInlineImages compacts raster data URIs, ignores code blocks, rejects SVG/HTML, and preserves original offsets", () => {
  assert.equal(isSafeRasterDataImageUri(PNG_1X1), true);
  assert.equal(isSafeRasterDataImageUri("data:image/jpeg;base64,/9j/4AAQ"), true);
  assert.equal(isSafeRasterDataImageUri("data:image/webp;base64,UklGRg=="), true);
  assert.equal(isSafeRasterDataImageUri("data:image/svg+xml;base64,PHN2Zy8+"), false);
  assert.equal(isSafeRasterDataImageUri("data:text/html;base64,PHNjcmlwdD4="), false);
  assert.equal(isSafeRasterDataImageUri("javascript:alert(1)"), false);

  const source = [
    "# Intro",
    "",
    `![first](${PNG_1X1}) and ![second](<${PNG_1X1}> "caption")`,
    "",
    "```md",
    `![in-fence](${PNG_1X1})`,
    "```",
    "",
    `Inline code \`![in-code](${PNG_1X1})\` stays literal.`,
    "",
    "![svg](data:image/svg+xml;base64,PHN2Zy8+)",
    "",
    "![ref-img][fig1]",
    "",
    `[fig1]: ${PNG_1X1}`,
    "",
    "## Tail Heading",
  ].join("\n");

  const prepared = extractMarkdownInlineImages(source);
  assert.equal(prepared.images.size, 3);
  assert.ok(prepared.text.includes(`![in-fence](${PNG_1X1})`), "fenced code block stays untouched");
  assert.ok(prepared.text.includes(`\`![in-code](${PNG_1X1})\``), "inline code span stays untouched");
  assert.ok(
    prepared.text.includes("![svg](data:image/svg+xml;base64,PHN2Zy8+)"),
    "SVG data URI is never admitted into the inline image map",
  );

  // Verify exact source-offset round-trip at the tail heading and end of file.
  const tailMarker = "## Tail Heading";
  const compactedTailOffset = prepared.text.indexOf(tailMarker);
  const originalTailOffset = source.indexOf(tailMarker);
  assert.equal(prepared.mapOffset(compactedTailOffset), originalTailOffset);
  assert.equal(prepared.mapOffset(prepared.text.length), source.length);
});

test("extractMarkdownInlineImages handles a 7.5 MB base64-heavy spec rapidly", () => {
  const halfMegImage = `data:image/png;base64,${"A".repeat(512 * 1024)}`;
  const doc = Array.from(
    { length: 15 },
    (_, i) => `## Section ${i + 1}\n\n![shot-${i}](${halfMegImage})\n`,
  ).join("\n");
  assert.ok(doc.length > 7 * 1024 * 1024);

  const t0 = Date.now();
  const prepared = extractMarkdownInlineImages(doc);
  const elapsedMs = Date.now() - t0;

  assert.equal(prepared.images.size, 15);
  assert.ok(prepared.text.length < 4096, `compacted text should be tiny, got ${prepared.text.length}`);
  assert.ok(elapsedMs < 1000, `extraction took too long: ${elapsedMs} ms`);
  const lastHeading = "## Section 15";
  assert.equal(prepared.mapOffset(prepared.text.indexOf(lastHeading)), doc.indexOf(lastHeading));
});

test("lineStartOffset and findMarkdownElementForOffset map positioned Markdown lines to the tightest rendered node", () => {
  const content = "# Title\n\n## Section 2\n- item A\n- item B\n";
  assert.equal(lineStartOffset(content, 1), 0);
  assert.equal(lineStartOffset(content, 3), content.indexOf("## Section 2"));
  assert.equal(lineStartOffset(content, 5), content.indexOf("- item B"));

  const makeNode = (id, start, end) => ({
    id,
    getAttribute: (name) =>
      name === "data-source-start" ? String(start) : name === "data-source-end" ? String(end) : null,
  });
  const nodes = [
    makeNode("h1", 0, 7),
    makeNode("h2", 9, 21),
    makeNode("ul", 22, 40),
    makeNode("li-a", 22, 30),
    makeNode("li-b", 31, 39),
  ];
  const container = { querySelectorAll: () => nodes };

  // Line 5 (`- item B`) matches the tighter `li-b` instead of outer `ul`.
  assert.equal(findMarkdownElementForOffset(container, lineStartOffset(content, 5))?.id, "li-b");
  // Blank line 2 (offset 8) falls forward to `h2`.
  assert.equal(findMarkdownElementForOffset(container, lineStartOffset(content, 2))?.id, "h2");
  // Past end falls back to last preceding element.
  assert.equal(findMarkdownElementForOffset(container, 999)?.id, "ul");
});

test("production Markdown renders large base64-image documents inline while keeping SVG/HTML data URIs blocked", async () => {
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  const originalDocument = globalThis.document;
  try {
    globalThis.document = { documentElement: { dataset: {} } };
    const { Markdown } = await server.ssrLoadModule("/src/components/Markdown.tsx");
    const i18n = createInstance();
    await i18n.init({
      lng: "en",
      resources: { en: { translation: catalogs.en } },
    });
    const render = (props) =>
      renderToStaticMarkup(
        createElement(I18nextProvider, { i18n }, createElement(Markdown, props)),
      );

    // > 128 KiB because of an embedded PNG, yet prose is tiny -> renders as HTML + <img>, not <pre>.
    const bigPng = `data:image/png;base64,${"A".repeat(160 * 1024)}`;
    const specDoc = [
      "# Spec Title",
      "",
      `![diagram](${bigPng})`,
      "",
      "## Section 2.2",
      "",
      "![blocked-svg](data:image/svg+xml;base64,PHN2Zy8+)",
      "![blocked-html](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
    ].join("\n");
    assert.ok(specDoc.length > 160 * 1024);

    const html = render({ source: specDoc });
    assert.doesNotMatch(html, /markdown-plain-fallback/);
    assert.match(html, /<h1[^>]*>Spec Title<\/h1>/);
    assert.match(html, /<h2[^>]*>Section 2\.2<\/h2>/);
    assert.ok(html.includes(`src="${bigPng}"`), "embedded raster PNG renders in <img src>");
    assert.doesNotMatch(html, /data:image\/svg\+xml/i, "SVG data URI must remain stripped");
    assert.doesNotMatch(html, /data:text\/html/i, "HTML data URI must remain stripped");

    const sectionStart = specDoc.indexOf("## Section 2.2");
    assert.ok(
      html.includes(`data-source-start="${sectionStart}"`),
      `expected original offset ${sectionStart} on rendered heading`,
    );

    // Large pure-prose document (> 128 KiB) still falls back by default,
    // but renders when file preview passes MAX_FILE_PREVIEW_MARKDOWN_CODE_UNITS.
    const largeProse = Array.from(
      { length: 2200 },
      (_, i) => `Paragraph ${i}: summary content line with enough text to pass 128 KiB.`,
    ).join("\n\n");
    assert.ok(largeProse.length > 128 * 1024);
    assert.match(render({ source: largeProse }), /markdown-plain-fallback/);
    const filePreviewHtml = render({
      source: largeProse,
      maxSyncCodeUnits: MAX_FILE_PREVIEW_MARKDOWN_CODE_UNITS,
    });
    assert.doesNotMatch(filePreviewHtml, /markdown-plain-fallback/);
    assert.match(filePreviewHtml, /<p[^>]*>Paragraph 0:/);
  } finally {
    globalThis.document = originalDocument;
    await server.close();
  }
});
