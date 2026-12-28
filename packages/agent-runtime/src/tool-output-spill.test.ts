import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { boundExternalToolOutput } from "./tool-output-spill.js";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("boundExternalToolOutput", () => {
  it("returns small outputs untouched", async () => {
    const result = await boundExternalToolOutput({
      text: "line 1\nline 2",
      toolName: "mcp_demo_list",
    });
    expect(result.truncated).toBe(false);
    expect(result.text).toBe("line 1\nline 2");
    expect(result.spillPath).toBeUndefined();
  });

  it("truncates oversized MCP output and spills full content to scratchDir", async () => {
    const scratchDir = mkdtempSync(join(tmpdir(), "starai-spill-"));
    tempDirs.push(scratchDir);
    const lines = Array.from({ length: 1_200 }, (_, i) => `条目-${i + 1}: ${"中文日志内容".repeat(12)}`);
    const full = lines.join("\n");

    const result = await boundExternalToolOutput({
      text: full,
      toolName: "mcp_logcenter_search",
      scratchDir,
      maxBytes: 4_096,
      maxLines: 80,
    });

    expect(result.truncated).toBe(true);
    expect(result.spillPath).toBeDefined();
    expect(result.text).toContain("条目-1:");
    expect(result.text).toContain("条目-1200:");
    expect(result.text).toContain(result.spillPath!);
    expect(result.text).toContain("Full output saved to");
    expect(readFileSync(result.spillPath!, "utf8")).toBe(full);
  });

  it("caps oversized single-line payloads without disk spill on remote workspaces", async () => {
    const scratchDir = mkdtempSync(join(tmpdir(), "starai-spill-remote-"));
    tempDirs.push(scratchDir);
    const giant = `HEAD_${"汉".repeat(10_000)}_TAIL`;

    const result = await boundExternalToolOutput({
      text: giant,
      toolName: "plugin_demo_dump",
      scratchDir,
      remoteWorkspace: true,
      maxBytes: 2_048,
    });

    expect(result.truncated).toBe(true);
    expect(result.spillPath).toBeUndefined();
    expect(result.text).toContain("HEAD_");
    expect(result.text).toContain("_TAIL");
    expect(result.text).not.toContain("\uFFFD");
  });
});
