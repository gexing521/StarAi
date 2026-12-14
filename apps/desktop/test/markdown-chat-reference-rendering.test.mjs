import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { slotSsr } from "./helpers/slot-ssr.mjs";
import { handleMarkdownFileLinkClick } from "../src/lib/chat-links.ts";

test("chat Markdown exposes only the intended interaction", async (t) => {
  const ssr = await slotSsr(t);
  const { Markdown } = await ssr.load("/src/components/Markdown.tsx");
  const render = (source) => ssr.render(createElement(Markdown, { source, baseDir: "docs" }));
  await t.test("only inferred chat filenames wait for confirmation", () => {
    const source = 'missing.go `missing.go:2` @given.go `src/a.go` [Explicit](missing.go) ' +
      '<a href="authored.go" data-inferred-filename="true">HTML</a>';
    const html = ssr.render(createElement(Markdown, { source }));
    assert.match(html, /missing\.go <code\b[^>]*>missing\.go:2<\/code>/);
    assert.deepEqual([...html.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map(m => m[1]),
      ["given.go", "src/a.go", "missing.go", "authored.go"]);
    assert.doesNotMatch(html, /data-inferred-filename/);
    assert.match(render("`missing.go`"), /<a\b[^>]*href="missing.go"/);
  });
  await t.test("package versions and commands remain literal", () => {
    for (const source of ["`jayzeng/pi-memory 0.4.2`", "jayzeng/pi-memory 0.4.2", "`npm run scripts/build.js`", "`owner/repo@1.2.3`", "`store.messages`", "`0.11.0`"]) {
      assert.doesNotMatch(render(source), /<(?:a|button)\b/, source);
    }
  });
  await t.test("package syntax and multi-token code spans are not files", () => {
    for (const source of ["@scope/pkg@1.2.3", "`@scope/pkg@1.2.3-beta.1`", "Node.js v24.1.0",
      "`src/a.ts and docs/b.ts`", "`docs/run.js --flag config.json`", "`src/a.ts 和 docs/b.ts`"])
      assert.doesNotMatch(render(source), /<(?:a|button)\b/, source);
  });
  await t.test("raw HTML link labels retain the outer destination", () => {
    const html = render('<a href="https://example.org/doc">**docs/a.md**</a> then docs/b.ts');
    assert.deepEqual([...html.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map(m => m[1]),
      ["https://example.org/doc", "docs/b.ts"]);
  });
  await t.test("an explicit or reference-style label cannot add a second destination", () => {
    const url = render("`https://example.org/doc`");
    assert.match(url, /<a\b[^>]*href="https:\/\/example.org\/doc"[^>]*><code\b/);
    assert.doesNotMatch(url, /<button\b/);
    for (const source of ["[`src/a.ts`](https://example.org/doc)", "[`src/a.ts`][doc]\n\n[doc]: https://example.org/doc", "[src/a.ts][doc]\n\n[doc]: https://example.org/doc", "[![notes](page.png)](https://example.org/doc)"]) {
      const html = render(source);
      assert.deepEqual([...html.matchAll(/<(a|button)\b/g)].map(m => m[1]), ["a"], source);
      assert.match(html, /href="https:\/\/example.org\/doc"/);
    }
  });
  await t.test("file clicks retain the path and position through rendering", () => {
    for (const [source, path, line, column] of [
      ["[setup](./guide.md?raw=1#install)", "docs/guide.md"],
      ["[line](./guide.md?raw=1#L12-L15)", "docs/guide.md", 12],
      ["[hash](./guide.md%23L12)", "docs/guide.md#L12"],
      ["[query](./guide%3Fone.md)", "docs/guide?one.md"],
      ["[scope](<@scope/pkg/src/index.ts:3>)", "@scope/pkg/src/index.ts", 3],
      ["[file](<hello(world).ts:8:2>)", "hello(world).ts", 8, 2],
      ["[file](<NOTICEFILE:12>)", "NOTICEFILE", 12],
      ["[file](<docs/name%3A12#L8:2>)", "docs/name:12", 8, 2],
      ['@"docs/my notes.md:11:2"', "docs/my notes.md", 11, 2],
      ['@"docs/my notes.md":11:2', "docs/my notes.md", 11, 2],
      ["See @src/a.ts, then continue", "src/a.ts"],
      ["See (@src/a.ts)", "src/a.ts"],
      ["打开 @src/报告.ts，接着继续", "src/报告.ts"],
      ["(@src/a(b).ts:7)", "src/a(b).ts", 7],
      ["`docs/my report.md`", "docs/my report.md"],
      ['@"scope/pkg@1.2.3"', "scope/pkg@1.2.3"],
      ["`./my notes/报告.md:8`", "docs/my notes/报告.md", 8],
      ["[notes](<./my notes/NOTICEFILE:8>)", "docs/my notes/NOTICEFILE", 8],
      ["[release](<owner/repo 1.2.3>)", "owner/repo 1.2.3", undefined],
      ["`src/app-1.2.3-beta.js`", "src/app-1.2.3-beta.js", undefined],
      ["`C:/my notes/报告.md:12`", "C:/my notes/报告.md", 12],
      ["[report](</tmp/my notes/报告.md#L3>)", "/tmp/my notes/报告.md", 3],
      ["See docs/page.md", "docs/page.md", undefined],
    ]) {
      const html = render(source);
      assert.doesNotMatch(html, /<button\b/, source);
      const href = html.match(/<a\b[^>]*\bhref="([^"]+)"/)?.[1];
      assert.ok(href, source);
      const calls = [];
      handleMarkdownFileLinkClick({ preventDefault() {} }, href, null, "docs", (p, _base, _mime, options) => calls.push([p, options.line, options.column]));
      assert.deepEqual(calls, [[path, line, column]], source);
    }
  });
  await t.test("session destinations survive sanitization as in-app actions", () => {
    for (const source of ["`pi-desktop://session/local-id`", "pi-desktop://session/local-id", "[chat](pi-desktop://session/local-id)"]) {
      const html = render(source);
      assert.match(html, /<button\b/, source);
      assert.doesNotMatch(html, /<a\b/, source);
    }
  });
  await t.test("a malformed session URL never selects its valid-looking prefix", () => {
    for (const tail of ["remote:host", "local/docs/a.ts", "local?tab=one", "local#message"])
      assert.doesNotMatch(render(`pi-desktop://session/${tail}`), /<(?:button|a)\b/, tail);
    assert.doesNotMatch(render("xpi-desktop://session/local"), /<button\b/);
    assert.match(render("(pi-desktop://session/local)."), /<button\b/);
  });
  await t.test("a rejected path cannot fall through to native navigation", () => {
    assert.doesNotMatch(render("[outside](../../../outside.txt)"), /href=/);
    assert.doesNotMatch(render("[heading](#heading)"), /target="_blank"/);
    assert.match(render("[mail](mailto:qa@example.org)"), /href="mailto:qa@example.org"/);
  });
});

test("non-file destinations never invoke the local file opener", () => {
  for (const href of ["mailto:dev@example.org", "#section", "?view=full", "https://example.org/a", "pi-desktop://session/local-id"]) {
    assert.equal(handleMarkdownFileLinkClick({ preventDefault: assert.fail }, href, null, undefined, assert.fail), false, href);
  }
});
