import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { slotSsr } from "./helpers/slot-ssr.mjs";
import { handleMarkdownFileLinkClick } from "../src/lib/chat-links.ts";

test("chat Markdown exposes only the intended interaction", async (t) => {
  const ssr = await slotSsr(t);
  const { Markdown } = await ssr.load("/src/components/Markdown.tsx");
  const render = (source) => ssr.render(createElement(Markdown, { source, baseDir: "docs" }));
  await t.test("package versions and commands remain literal", () => {
    for (const source of ["`jayzeng/pi-memory 0.4.2`", "jayzeng/pi-memory 0.4.2", "`npm run scripts/build.js`", "`owner/repo@1.2.3`", "`store.messages`", "`0.11.0`"]) {
      assert.doesNotMatch(render(source), /<(?:a|button)\b/, source);
    }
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
    for (const [source, path, line] of [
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
      handleMarkdownFileLinkClick({ preventDefault() {} }, href, null, "docs", (p, _base, _mime, options) => calls.push([p, options.line]));
      assert.deepEqual(calls, [[path, line]], source);
    }
  });
  await t.test("session destinations survive sanitization as in-app actions", () => {
    for (const source of ["`pi-desktop://session/local-id`", "pi-desktop://session/local-id", "[chat](pi-desktop://session/local-id)"]) {
      const html = render(source);
      assert.match(html, /<button\b/, source);
      assert.doesNotMatch(html, /<a\b/, source);
    }
  });
});

test("non-file destinations never invoke the local file opener", () => {
  for (const href of ["mailto:dev@example.org", "#section", "?view=full", "https://example.org/a", "pi-desktop://session/local-id"]) {
    assert.equal(handleMarkdownFileLinkClick({ preventDefault: assert.fail }, href, null, undefined, assert.fail), false, href);
  }
});
