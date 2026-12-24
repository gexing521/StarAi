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

test("literal paths directly after chips or CJK prose and punctuation render as chips", () => {
  assert.deepEqual(
    tokens("\ue001@/Users/tal/Desktop/像素MV/同桌的你MV/ 严格按照提示词开始制作"),
    ["@/Users/tal/Desktop/像素MV/同桌的你MV/"],
  );
  assert.deepEqual(
    tokens('\ue001@"/Users/tal/Desktop/像素 MV/同桌的你 MV/" 严格按照提示词开始制作'),
    ['@"/Users/tal/Desktop/像素 MV/同桌的你 MV/"'],
  );
  assert.deepEqual(
    tokens("\ue001@/tmp/a/\ue002@src/index.ts"),
    ["@/tmp/a/", "@src/index.ts"],
  );
  assert.deepEqual(
    tokens("请参考@/Users/tal/Desktop/像素MV/同桌的你MV/ 严格按照提示词开始制作"),
    ["@/Users/tal/Desktop/像素MV/同桌的你MV/"],
  );
  assert.deepEqual(
    tokens("（@/Users/tal/Desktop/像素MV/同桌的你MV/）"),
    ["@/Users/tal/Desktop/像素MV/同桌的你MV/"],
  );
  assert.deepEqual(
    tokens("看@/Users/tal/Desktop/像素MV/同桌的你MV/，@src/图，表.ts，谢谢"),
    ["@/Users/tal/Desktop/像素MV/同桌的你MV/", "@src/图，表.ts"],
  );
  assert.deepEqual(
    tokens("(@/tmp/demo/) and (@src/a(b).ts)."),
    ["@/tmp/demo/", "@src/a(b).ts"],
  );
  assert.deepEqual(
    tokens("@产品经理，请看@/Users/tal/Desktop/像素MV/同桌的你MV/"),
    ["@/Users/tal/Desktop/像素MV/同桌的你MV/"],
  );
  assert.deepEqual(
    tokens("@src/a.ts,@src/b.ts"),
    ["@src/a.ts", "@src/b.ts"],
  );
  assert.deepEqual(
    tokens("(@/tmp/a/)(@/tmp/b/)"),
    ["@/tmp/a/", "@/tmp/b/"],
  );
  assert.deepEqual(tokens("@a.ts@b.ts"), []);
  assert.equal(detectTrigger("\ue001@src/a", 7)?.query, "src/a");
  assert.equal(detectTrigger('\ue001@"my dir/mix', 13)?.query, "my dir/mix");
  assert.equal(detectTrigger("\ue001/skill", 7)?.mode, "slash");
});

test("ordinary text, agents, URLs and partial queries remain editable", () => {
  for (const text of ["@", "@read", "@agent", "\ue001@", "\ue001@agent", "a@b.test", "café@example.com", "user@host/dir/", "@/", "@C:\\", "/tmp/file.png", "@https://example.org/a.txt", '@"unfinished query', "@src/child.ts"]) {
    assert.deepEqual(tokens(text, text === "@src/child.ts" ? 3 : text.length), []);
  }
});
