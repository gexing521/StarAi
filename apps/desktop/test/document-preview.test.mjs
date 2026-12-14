import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, symlink, truncate, realpath, readFile, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ZipWriter, Uint8ArrayReader, Uint8ArrayWriter } from "@zip.js/zip.js";
import { readUserOpenableFile } from "@pi-desktop/host-runtime";
import { documentFormat } from "@pi-desktop/shared";
import { readLocalDocument } from "../electron/main/read-local-document.ts";

const wordMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const parse = async (...args) => (await import("../src/lib/documents/parse.ts")).parseDocument(...args);
async function zip(files, password) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, password });
  for (const [name, content] of Object.entries(files)) {
    await writer.add(name, new Uint8ArrayReader(typeof content === "string" ? Buffer.from(content) : content));
  }
  return writer.close();
}
const paragraph = "<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>星光 &amp; Sky</w:t></w:r></w:p>";
const word = (body) => `<w:document xmlns:w="urn:w" xmlns:a="urn:a" xmlns:r="urn:r"><w:body>${body}</w:body></w:document>`;

test("bounded document read uses the clicked file, not generic binary or an escaping relative path", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "document-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project");
  const stores = [join(root, "scratch"), join(root, "attachments")];
  for (const folder of [project, ...stores]) await mkdir(folder);
  const scope = { remoteFileWorkspace: async () => null, optionalWorkspaceRoot: async () => project,
    fsExtraRoots: async () => stores, localFileStores: stores };
  const bytes = await zip({ "word/document.xml": word(paragraph) });
  const hash = "a".repeat(64);
  const name = "报告.docx";
  for (const file of [join(project, name), join(root, name), join(stores[0], name), join(stores[1], hash)]) await writeFile(file, bytes);
  assert.equal((await readUserOpenableFile(name, project, stores)).kind, "binary");
  for (const path of [name, join(root, name), join(stores[0], name), `attachments/${hash}`]) {
    const result = await readLocalDocument({ path, mimeType: wordMime }, scope);
    assert.equal(result.kind, "document");
    assert.deepEqual(result.bytes, bytes);
    assert.equal(result.format, "docx");
  }
  assert.equal(documentFormat("report.txt", wordMime), undefined);
  assert.equal(documentFormat(hash, wordMime), undefined);
  assert.equal(documentFormat("C:\\附件\\x.PDF", wordMime), "pdf");
  for (const path of ["../报告.docx", "attachments/missing", "plain.txt"]) await assert.rejects(readLocalDocument({ path }, scope));
  await assert.rejects(readLocalDocument({ path: name, sessionId: "remote:h:s" }, scope));
  await assert.rejects(readLocalDocument({ path: name }, { ...scope, remoteFileWorkspace: async () => ({}) }));
  if (process.platform !== "win32") {
    await symlink(join(root, name), join(project, "link.docx"));
    await assert.rejects(readLocalDocument({ path: "link.docx" }, scope));
  }
  await truncate(join(project, name), 20 * 1024 * 1024 + 1);
  assert.deepEqual(await readLocalDocument({ path: name }, scope), { kind: "tooLarge", size: 20 * 1024 * 1024 + 1 });
});

test("Word preserves runs and tables, accepts internal rasters and never renders external links or markup", async () => {
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  const result = await parse("docx", await zip({
    "word/document.xml": word(`${paragraph}<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl><w:p><w:r><a:blip r:embed="i"/><a:blip r:embed="x"/></w:r></w:p>`),
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="i" Target="media/x.png"/><Relationship Id="x" TargetMode="External" Target="https://example.invalid/x.png"/></Relationships>',
    "word/media/x.png": image,
  }));
  assert.equal(result.blocks[0].runs[0].text, "星光 & Sky");
  assert.equal(result.blocks[0].runs[0].bold, true);
  assert.deepEqual(result.blocks[1].rows, [["星光 & Sky"]]);
  assert.equal(result.images.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /https:/);
});

test("slide order follows presentation relationships, not ZIP order", async () => {
  const slide = (text) => `<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const result = await parse("pptx", await zip({
    "ppt/presentation.xml": '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldIdLst><p:sldId id="256" r:id="b"/><p:sldId id="257" r:id="a"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="slides/slide2.xml"/></Relationships>',
    "ppt/slides/slide1.xml": slide("Last"), "ppt/slides/slide2.xml": slide("First"),
  }));
  assert.deepEqual(result.slides.map((s) => s[0].runs[0].text), ["First", "Last"]);
});

test("workbook keeps worksheet names, gaps, cached formula values and shared text", async () => {
  const result = await parse("xlsx", await zip({
    "xl/workbook.xml": '<workbook xmlns:r="urn:r"><sheets><sheet name="明细" r:id="s"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="s" Target="/xl/worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>项目</t></si></sst>",
    "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row><c t="s" r="A1"><v>0</v></c><c r="C1"><f>1+2</f><v>3</v></c></row></sheetData></worksheet>',
  }));
  assert.deepEqual(result.sheets, [{ name: "明细", rows: [["项目", "", "3"]] }]);
});

test("delimited tables respect quotes, embedded line breaks and tabs", async () => {
  const csv = await parse("csv", Buffer.from('\ufeffa,"b,c"\r\n"d\n""e",f\n'));
  assert.deepEqual(csv.sheets[0].rows, [["a", "b,c"], ['d\n"e', "f"]]);
  assert.deepEqual((await parse("tsv", Buffer.from("甲\t乙"))).sheets[0].rows, [["甲", "乙"]]);
});

test("broken, encrypted, oversized and entity-bearing containers fail closed", async () => {
  await assert.rejects(parse("docx", Buffer.from("broken")));
  await assert.rejects(parse("docx", await zip({ "word/document.xml": word(paragraph) }, "fixture")), /encrypted/);
  await assert.rejects(parse("docx", await zip({ "word/document.xml": "<!DOCTYPE test>" + word(paragraph) })));
  await assert.rejects(parse("docx", await zip({ "word/document.xml": word("<w:p>".repeat(120)) })), /limit/);
  await assert.rejects(parse("docx", await zip({ "word/document.xml": "a".repeat(9 * 1024 * 1024) })), /limit/);
  await assert.rejects(parse("csv", Buffer.from(",".repeat(10000))), /limit/);
});

test("document handoff uses a fresh, typed copy, never a link into attachment storage", async (t) => {
  const { openableAttachmentPath } = await import("../electron/main/open-attachment-video.ts");
  const root = await mkdtemp(join(tmpdir(), "document-copy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "attachments"));
  const hash = "b".repeat(64);
  const path = join(root, "attachments", hash);
  await writeFile(path, "original");
  const target = await realpath(path);
  const copy = await openableAttachmentPath(root, target, `${wordMime}; charset=binary`);
  assert.match(copy, /\.docx$/);
  assert.equal((await lstat(copy)).isSymbolicLink(), false);
  assert.equal(await readFile(copy, "utf8"), "original");
  await writeFile(copy, "edited");
  assert.equal(await readFile(target, "utf8"), "original");
  assert.notEqual(await openableAttachmentPath(root, target, wordMime), copy);
  assert.equal(await openableAttachmentPath(root, target, "application/x-msdownload"), target);
  assert.equal(await openableAttachmentPath(root, join(root, hash), wordMime), join(root, hash));
  if (process.platform !== "win32") {
    const other = await mkdtemp(join(root, "profile-"));
    await symlink(join(root, "attachments"), join(other, "attachments"));
    await symlink(root, join(other, "openable-attachments"));
    await assert.rejects(openableAttachmentPath(other, target, wordMime), /symbolic link/);
  }
});

test("empty Office table rows still consume the rendering budget", async () => {
  const body = `<w:tbl>${"<w:tr/>".repeat(20001)}</w:tbl>`;
  await assert.rejects(parse("docx", await zip({ "word/document.xml": word(body) })), /limit/);
});

test("resource limits count expanded rows across sheets, repeated images and actual ZIP output", async () => {
  const sparse = '<worksheet><sheetData><row r="30000"/></sheetData></worksheet>';
  await assert.rejects(parse("xlsx", await zip({
    "xl/workbook.xml": '<workbook xmlns:r="urn:r"><sheets><sheet name="A" r:id="a"/><sheet name="B" r:id="b"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="a" Target="worksheets/a.xml"/><Relationship Id="b" Target="worksheets/b.xml"/></Relationships>',
    "xl/worksheets/a.xml": sparse, "xl/worksheets/b.xml": sparse,
  })), /limit/);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  await assert.rejects(parse("docx", await zip({
    "word/document.xml": word('<w:p><a:blip r:embed="r"/></w:p>'.repeat(101)),
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="r" Target="media/i.png"/></Relationships>',
    "word/media/i.png": png,
  })), /limit/);
  const bytes = Buffer.from(await zip({ "word/document.xml": word(paragraph.repeat(2000)) }));
  const directory = bytes.indexOf(Buffer.from([0x50, 0x4b, 1, 2]));
  assert.ok(directory > 0);
  bytes.writeUInt32LE(16, directory + 24);
  await assert.rejects(parse("docx", bytes));
});
