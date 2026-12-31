import { expect, it } from "vitest";
import { groupUserQuestion } from "./group-chat.js";

it("preserves quoted examples and named members in archived transcripts", () => {
  expect(groupUserQuestion("@用户 选一项？")?.marker).toEqual([0, 4]);
  expect(groupUserQuestion("@用户 选一项？", [{ id: "x", displayName: "用户" }])).toBeUndefined();
  expect(groupUserQuestion("> @User example")).toBeUndefined();
  expect(groupUserQuestion("```text\n@用户 示例")).toBeUndefined();
  expect(groupUserQuestion("Can you help?")).toBeUndefined();
});
