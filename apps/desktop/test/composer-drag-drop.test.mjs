import { readComposerSource } from "./helpers/source-contracts.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  composerDropItems,
  hasComposerFileDrag,
  importComposerTransferFiles,
} from "../src/lib/composer-drop.ts";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

const [composer, api, preload, styles] = await Promise.all([
  readComposerSource(),
  read("../src/lib/api.ts"),
  read("../electron/preload/index.ts"),
  read("../src/styles/composer.css"),
]);

function droppedFile(name, type = "text/plain") {
  return { name, type };
}

function droppedItem(file, isDirectory) {
  return {
    kind: "file",
    getAsFile: () => file,
    webkitGetAsEntry: () => ({ isDirectory }),
  };
}

function transfer(items) {
  return {
    items,
    files: items.map((item) => item.getAsFile()).filter(Boolean),
  };
}

test("a mixed transfer registers original disk files and copies only pathless bytes in input order", async () => {
  const song = new File([], "Mix A.mp3");
  const cover = new File([], "Mix A.png", { type: "image/png" });
  const snapshot = new File(["clipboard pixels"], "Screenshot.png", { type: "image/png" });
  const native = [song, cover];
  for (const file of native) file.arrayBuffer = () => assert.fail("disk bytes were read in the renderer");
  const files = await importComposerTransferFiles("session", [song, snapshot, cover], {
    getDroppedFilePath: file => native.includes(file) ? "/project/" + file.name : null,
    async getDroppedFileToken(files) {
      assert.deepEqual(files, native);
      return "selection";
    },
    async importFiles(session, token, preferReference) {
      assert.deepEqual([session, token, preferReference], ["session", "selection", true]);
      return { files: native.map(file => ({ path: "/project/" + file.name, name: file.name, localReference: "ref" })) };
    },
    async pasteFiles(session, payload) {
      assert.equal(session, "session");
      assert.equal(payload.length, 1);
      assert.equal(new TextDecoder().decode(payload[0].data), "clipboard pixels");
      return { files: [{ path: "/scratch/Screenshot.png", name: snapshot.name }] };
    },
  });
  assert.deepEqual(files.map(file => file.path), ["/project/Mix A.mp3", "/scratch/Screenshot.png", "/project/Mix A.png"]);
  assert.deepEqual(files.map(file => file.localReference), ["ref", undefined, "ref"]);
});

test("native drops preserve mixed file/folder order and identify directories", () => {
  const file = droppedFile("notes.txt");
  const folder = droppedFile("source", "application/x-directory");
  const fileItem = droppedItem(file, false);
  const folderItem = droppedItem(folder, true);
  const data = transfer([fileItem, folderItem]);

  assert.equal(hasComposerFileDrag(data), true);
  assert.deepEqual(
    composerDropItems(data, (item) =>
      item === file ? "/tmp/notes.txt" : "/Users/lan/project/source",
    ).map((item) => ({ path: item.path, isDirectory: item.isDirectory })),
    [
      { path: "/tmp/notes.txt", isDirectory: false },
      { path: "/Users/lan/project/source", isDirectory: true },
    ],
  );
});

test("a failed native selection does not silently convert disk files to byte attachments", async () => {
  const file = new File([], "track.mp3");
  await assert.rejects(importComposerTransferFiles("session", [file], {
    getDroppedFilePath: () => "/project/track.mp3",
    getDroppedFileToken: async () => null,
    importFiles: () => assert.fail("missing native selection"),
    pasteFiles: () => assert.fail("unexpected byte fallback"),
  }), /register the selected files/);
});

test("native drop normalization does not duplicate DataTransfer files", () => {
  const file = droppedFile("duplicate.md");
  const secondFileObject = droppedFile("duplicate.md");
  const data = {
    items: [droppedItem(file, false), droppedItem(secondFileObject, false)],
    files: [file, secondFileObject],
  };

  assert.equal(
    composerDropItems(data, () => "/tmp/duplicate.md").length,
    1,
  );
});

test("Composer handles native drops through the existing file bridge", () => {
  assert.match(composer, /onDragEnter=\{onComposerDragEnter\}/);
  assert.match(composer, /onDragOver=\{onComposerDragOver\}/);
  assert.match(composer, /onDrop=\{onComposerDrop\}/);
  assert.match(composer, /event\.dataTransfer\.dropEffect = "copy"/);
  assert.match(composer, /composerDropItems\(event\.dataTransfer, api\.getDroppedFilePath\)/);
  assert.match(composer, /formatDroppedDirectoryPath\(item\.path\)/);
  assert.match(composer, /formatFileInsert\(normalized, "dir"\)/);
  assert.match(composer, /api\.pasteFiles\(/);
  assert.match(composer, /applyEditorDraft\(nextText, nextReferences/);
  assert.match(api, /getDroppedFilePath: \(file: File\)/);
  assert.match(preload, /import \{ contextBridge, ipcRenderer, webUtils \} from "electron"/);
  assert.match(preload, /webUtils\.getPathForFile\(file\)/);
  assert.match(styles, /\.composer-shell\.is-drop-target\s*\{[\s\S]*?outline:/);
  assert.match(styles, /outline-offset: 3px/);
});
