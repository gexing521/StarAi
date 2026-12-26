import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBreadcrumbSegments,
  classifyFileView,
  findTextSearchMatches,
  isNumericColumn,
  parseStructuredJson,
  sortTableBodyRows,
  supportsDualMode,
} from "../src/components/workpanel/file-viewer-helpers.ts";

test("classifyFileView and supportsDualMode cover every supported file family", () => {
  const cases = [
    ["/Users/tal/Downloads/orders.csv", undefined, "csv", true],
    ["C:\\Users\\tal\\data.tsv", undefined, "tsv", true],
    ["reports/q4.xlsx", undefined, "workbook", false],
    ["README.md", undefined, "markdown", true],
    ["guide.mdx", undefined, "markdown", true],
    ["config.json", undefined, "json", true],
    ["tsconfig.jsonc", undefined, "json", true],
    ["events.jsonl", undefined, "json", true],
    ["diagram.svg", undefined, "svg", true],
    ["index.html", undefined, "html", false],
    ["deck.pptx", undefined, "document", false],
    ["spec.docx", undefined, "document", false],
    ["paper.pdf", undefined, "document", false],
    ["shot.png", undefined, "image", false],
    ["banner.webp", undefined, "image", false],
    ["clip.mp4", undefined, "video", false],
    ["demo.mov", undefined, "video", false],
    ["track.mp3", undefined, "audio", false],
    ["voice.wav", undefined, "audio", false],
    ["src/app.tsx", undefined, "code", false],
    ["export.py", undefined, "code", false],
    ["attachments/" + "a".repeat(64), "video/mp4", "video", false],
    ["attachments/" + "b".repeat(64), "audio/mpeg", "audio", false],
  ];
  for (const [path, mime, expectedCategory, expectedDual] of cases) {
    const actual = classifyFileView(path, mime);
    assert.equal(actual, expectedCategory, `${path} -> ${expectedCategory}`);
    assert.equal(supportsDualMode(actual), expectedDual, `${path} dual mode`);
  }
});

test("buildBreadcrumbSegments splits macOS POSIX, Windows, UNC, and workspace-relative paths", () => {
  assert.deepEqual(
    buildBreadcrumbSegments("/Users/tal/Downloads/overdue_gift.csv", "/Users/tal/src"),
    [
      { label: "Users", isLast: false },
      { label: "tal", isLast: false },
      { label: "Downloads", isLast: false },
      { label: "overdue_gift.csv", isLast: true },
    ],
  );
  assert.deepEqual(
    buildBreadcrumbSegments("C:\\Users\\tal\\Downloads\\report.xlsx", "C:\\project"),
    [
      { label: "C:", isLast: false },
      { label: "Users", isLast: false },
      { label: "tal", isLast: false },
      { label: "Downloads", isLast: false },
      { label: "report.xlsx", isLast: true },
    ],
  );
  assert.deepEqual(
    buildBreadcrumbSegments("src/components/App.tsx", "/Users/tal/project"),
    [
      { label: "src", workspaceDir: "src", isLast: false },
      { label: "components", workspaceDir: "src/components", isLast: false },
      { label: "App.tsx", isLast: true },
    ],
  );
});

test("parseStructuredJson handles JSON, JSONC comments/trailing commas without breaking string URLs, and JSONL", () => {
  const jsonc = `{
    // comment with url
    "url": "https://starlinkaisite.com/a//b",
    /* block comment */
    "items": [1, 2, 3,],
  }`;
  const parsed = parseStructuredJson(jsonc, "settings.jsonc");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.isJsonl, false);
  assert.deepEqual(parsed.value, {
    url: "https://starlinkaisite.com/a//b",
    items: [1, 2, 3],
  });

  const jsonl = '{"id": 1, "name": "a"}\n{"id": 2, "name": "b"}\n';
  const parsedLines = parseStructuredJson(jsonl, "trace.jsonl");
  assert.equal(parsedLines.ok, true);
  assert.equal(parsedLines.isJsonl, true);
  assert.deepEqual(parsedLines.value, [
    { id: 1, name: "a" },
    { id: 2, name: "b" },
  ]);

  const broken = parseStructuredJson("{bad json", "broken.json");
  assert.equal(broken.ok, false);
});

test("findTextSearchMatches locates case-insensitive hits with 1-based line numbers", () => {
  const matches = findTextSearchMatches(
    ["Hello World", "hello again, HELLO", "no hit"],
    "hello",
  );
  assert.deepEqual(matches, [
    { line: 1, start: 0, end: 5 },
    { line: 2, start: 0, end: 5 },
    { line: 2, start: 13, end: 18 },
  ]);
});

test("table numeric column detection and sorting keep empties at bottom", () => {
  const rows = [
    ["name", "count"],
    ["b", "20"],
    ["a", "3"],
    ["c", ""],
    ["d", "100"],
  ];
  assert.equal(isNumericColumn(rows, 0, 1), false);
  assert.equal(isNumericColumn(rows, 1, 1), true);
  assert.deepEqual(
    sortTableBodyRows(rows.slice(1), 1, "asc", true),
    [
      ["a", "3"],
      ["b", "20"],
      ["d", "100"],
      ["c", ""],
    ],
  );
  assert.deepEqual(
    sortTableBodyRows(rows.slice(1), 1, "desc", true),
    [
      ["d", "100"],
      ["b", "20"],
      ["a", "3"],
      ["c", ""],
    ],
  );
});
