import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, writeFile, rm, truncate, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { build, loadConfigFromFile } from "vite";
import { ZipWriter, Uint8ArrayReader, Uint8ArrayWriter } from "@zip.js/zip.js";
import { mediaSamples } from "./helpers/preview-media-samples.mjs";
import { uhdPng } from "./helpers/generated-image-sample.mjs";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

const root = repositoryRoot();
const desktop = join(root, "apps/desktop");
const esbuild = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");
async function zip(files) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const [path, content] of Object.entries(files)) {
    await writer.add(path, new Uint8ArrayReader(Buffer.from(content)), { level: 0 });
  }
  return writer.close();
}

function pdf(padding = 0) {
  const paint = "1 0 0 rg 0 0 100 100 re f\n";
  // The second page spells 星光 in a non-embedded Chinese Type 0 font.
  const text = "BT /F1 24 Tf 15 50 Td <661F5149> Tj ET\n";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>",
    `<< /Length ${paint.length} >>\nstream\n${paint}endstream`,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>",
    `<< /Length ${text.length} >>\nstream\n${text}endstream`,
    "<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [8 0 R] >>",
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /DW 1000 >>"];
  let file = "%PDF-1.4\n" + " ".repeat(padding);
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  objects.forEach((value, i) => {
    xref += String(file.length).padStart(10, "0") + " 00000 n \n";
    file += `${i + 1} 0 obj\n${value}\nendobj\n`;
  });
  return file + xref + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF\n`;
}

async function samples(dir) {
  const scratch = join(dir, "scratch", "temporary");
  await mkdir(scratch, { recursive: true });
  await mkdir(join(dir, "project"));
  const save = (name, data) => writeFile(join(scratch, name), data);
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  const word = (text) => zip({
    "word/document.xml": `<document xmlns:r="urn:r"><body><p><r><t>${text}</t><blip r:embed="i"/></r></p></body></document>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="i" Target="media/a.png"/></Relationships>',
    "word/media/a.png": image,
  });
  await writeFile(join(dir, "报告.docx"), await word("星光"));
  await writeFile(join(dir, "project/project.docx"), await word("Project contents"));
  for (const folder of ["orders", "gifts"]) {
    await mkdir(join(dir, "project", folder));
    await writeFile(join(dir, "project", folder, "order_service.go"), `package ${folder}`);
  }
  await writeFile(join(dir, "project/orders/unique_order.go"), "package orders\n// unique source");
  await save("slow.docx", await word("Stale"));
  await save("演示.pptx", await zip({
    "ppt/presentation.xml": '<presentation xmlns:r="urn:r"><sldIdLst><sldId r:id="a"/><sldId r:id="b"/></sldIdLst></presentation>',
    "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="a" Target="slides/a.xml"/><Relationship Id="b" Target="slides/b.xml"/></Relationships>',
    "ppt/slides/a.xml": "<sld><cSld><p><r><t>Slide A</t></r></p></cSld></sld>",
    "ppt/slides/b.xml": "<sld><cSld><p><r><t>Slide B</t></r></p></cSld></sld>",
  }));
  await save("数据.xlsx", await zip({
    "xl/workbook.xml": '<workbook xmlns:r="urn:r"><sheets><sheet name="A" r:id="a"/><sheet name="B" r:id="b"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="a" Target="worksheets/a.xml"/><Relationship Id="b" Target="worksheets/b.xml"/></Relationships>',
    "xl/worksheets/a.xml": "<worksheet><sheetData><row><c><v>First value</v></c></row></sheetData></worksheet>",
    "xl/worksheets/b.xml": "<worksheet><sheetData><row><c><v>Second value</v></c></row></sheetData></worksheet>",
  }));
  await save("rows.csv", '"One, two"\n' + "row\n".repeat(99) + "Last row");
  await save("rows.tsv", "a\tTSV");
  await save("long.ts", "// line\n".repeat(5600) + "// match-after-page-boundary");
  await save("tree.json", JSON.stringify(Array.from({ length: 124 }, (_, index) => ({
    nested: { label: index === 123 ? "x".repeat(310) + "needle-in-tail" : "other" },
  }))));
  await save("sample.pdf", pdf());
  await save("notes.md", '# Notes\n\n![skip](https://example.invalid/a.png)\n\n<video src="https://example.invalid/a.mp4"></video>');
  await save("broken.docx", "broken");
  await save("locked.docx", Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
  const large = 21 * 1024 ** 2;
  await save("large.pdf", pdf(large));
  await save("large.docx", await zip({
    "word/document.xml": "<document><body><p><r><t>Large Word sample</t></r></p></body></document>",
    "word/media/unused.dat": new Uint8Array(large),
  }));
  await save("large.png", image);
  await save("generated-6dfeef67-cbfb-4f0d-915a-aa777ea45432.png", uhdPng());
  await truncate(join(scratch, "large.png"), large);
  await save("large.log", "start log\n" + "a".repeat(large) + "end log");
  await writeFile(join(dir, "project", "huge.log"), "project log\n" + "b".repeat(large));

}

test("isolated Electron: local chat files render through the sandboxed bridge and production workers offline", {
  skip: process.platform === "linux" && !process.env.DISPLAY ? "Electron requires a display" : false,
}, async (t) => {
  const dir = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "document-probe-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await samples(dir);
  await mediaSamples(dir, desktop);
  const { config } = await loadConfigFromFile({ command: "build", mode: "production" }, join(desktop, "electron.vite.config.ts"));
  const renderer = config.renderer;
  await build({ ...renderer, configFile: false, root: desktop, base: "./", logLevel: "error",
    build: { ...renderer.build, outDir: join(dir, "renderer"), target: "esnext" },
    plugins: [...renderer.plugins, { name: "document-probe", transformIndexHtml: {
      order: "pre", handler: (html) => html.replace("/src/main.tsx", "/test/helpers/document-preview-renderer.jsx"),
    } }],
  });
  await symlink(join(desktop, "node_modules"), join(dir, "node_modules"), "junction");
  await esbuild.build({ entryPoints: [join(desktop, "electron/preload/index.ts")], outfile: join(dir, "preload.cjs"),
    bundle: true, platform: "node", format: "cjs", external: ["electron"] });
  await esbuild.build({ entryPoints: [join(desktop, "test/helpers/document-preview-main.mjs")], outfile: join(dir, "main.mjs"),
    bundle: true, platform: "node", format: "esm", packages: "external" });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const { stdout } = await promisify(execFile)(resolveElectronBinary(root).electronBinary, [join(dir, "main.mjs")],
    { env, timeout: 75000, killSignal: "SIGKILL" }).catch((error) => {
      throw Error([error.message, `code=${error.code} signal=${error.signal} killed=${error.killed}`,
        error.stdout, error.stderr].join("\n").slice(-5000));
    });
  assert.match(stdout, /DOCUMENT_PROBE_OK/);
});
