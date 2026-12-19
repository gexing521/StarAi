import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { literalPathSpans } = await import("../src/features/chat/composer/literal-paths.ts");
const { detectTrigger, formatFileInsert } = await import("@pi-desktop/shared");

const tokens = (text, caret = text.length) => literalPathSpans(text, caret).map(({ start, end }) => text.slice(start, end));

test("a folder stays a full completion query behind its compact label", () => {
  for (const path of ["/demo/音频自动化生产", "项目/音频 制作", "src"]) {
    const prefix = formatFileInsert(path, "dir");
    const text = `🎵 ${prefix}mix`;
    assert.deepEqual(tokens(text), [prefix]);
    assert.equal(detectTrigger(text, text.length).query, `${path}/mix`);
    assert.deepEqual(tokens(text, 5), []);
  }
});

test("quoted and Windows paths retain exact text and do not swallow adjacent chips", () => {
  const paths = ['@"C:\\音频 项目\\成品.wav"', '@"/tmp/demo 1/"', '@/tmp/demo/', '@src/测试.ts', '@README.md'];
  assert.deepEqual(tokens(paths.join(" \n")), paths);
  assert.deepEqual(tokens("@demo/\ue004"), ["@demo/"]);
});

test("ordinary text, agents, URLs and partial queries remain editable", () => {
  for (const text of ["@", "@read", "@agent", "a@b.test", "@/", "/tmp/file.png", "@https://example.org/a.txt", '@"unfinished query', "@src/child.ts"]) {
    assert.deepEqual(tokens(text, text === "@src/child.ts" ? 3 : text.length), []);
  }
});
