import { describe, expect, it } from "vitest";
import { linkedOutputs, virtualOutputPath } from "./output-links.js";

describe("virtual output destinations", () => {
  it("matches links and referenced definitions without relying on the label or version layout", () => {
    expect(linkedOutputs("[zip][bundle] [page](<sandbox:/mnt/data/my page.htm>)\n\n[bundle]: qw-file://workspace/导出/a%20b.zip"))
      .toEqual(["my page.htm", "导出/a b.zip"]);
    expect(linkedOutputs("[a](computer:///mnt/user-data/outputs/a.csv) [a](computer:///mnt/user-data/outputs/a.csv)"))
      .toEqual(["a.csv"]);
  });
  it("ignores examples, source references and unsafe destinations", () => {
    const url = "qw-file://workspace/data.pdf";
    expect(linkedOutputs(`\`[a](${url})\`\n~~~md\n[a](${url})\n~~~\n[a](${url}#L2)\n[unused]: ${url}`)).toEqual([]);
    for (const tail of ["../a.pdf", "%2e%2E/a.pdf", "a%2Fb.pdf", "a%5cb.pdf", "bad.exe", "//a.pdf", "a.pdf?b", "C:/a.pdf"]) {
      expect(virtualOutputPath(`sandbox:/mnt/data/${tail}`)).toBeUndefined();
    }
  });
});
