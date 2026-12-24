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

test("dropped directory insertion pads boundaries so adjacent chips and subsequent typing stay separate", async () => {
  const vm = await import("node:vm");
  const ts = (await import("typescript")).default;
  const hook = await read("../src/features/chat/composer/hooks/useComposerAttachments.ts");
  const editor = await read("../src/features/chat/composer/editor.ts");
  const { formatFileInsert } = await import("@pi-desktop/shared");
  const extract = (source, name) => {
    const tree = ts.createSourceFile("module.ts", source, ts.ScriptTarget.Latest, true);
    let result;
    const visit = (node) => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === name) result = node.getText(tree).replace(/^export\s+/, "");
      if (ts.isVariableDeclaration(node) && node.name.getText(tree) === name) result = node.initializer?.getText(tree);
      ts.forEachChild(node, visit);
    };
    visit(tree);
    assert.ok(result, name);
    return result;
  };
  const runDrop = async (initialText, selectionStart, items) => {
    const drafts = [];
    const env = {
      module: { exports: {} },
      isInputBlocked: false,
      activeSessionId: "s1",
      draftKey: "s1",
      HOME_DRAFT_KEY: "home",
      draft: {
        ref: { current: { textContent: initialText } },
        valueRef: { current: initialText },
        applyEditorDraft: (text, references, caret) => drafts.push({ text, references, caret }),
      },
      readEditorValue: (el) => el.textContent,
      editorSelectionRange: () => ({ start: selectionStart, end: selectionStart }),
      snapshotReferences: () => [],
      setPasting() {},
      materializeDraftSession: async () => "s1",
      importComposerTransferFiles: async () => [],
      api: {},
      nextChipToken: () => "\ue009",
      createFileReference: (path, name, sessionId, meta) => ({ path, name, sessionId, ...meta }),
      draftFileReference: (ref) => ref,
      writeComposerDraft() {},
      deleteComposerDraft() {},
      showToast() {},
      showErrorToast(err) { throw err; },
      t: (k) => k,
      useAppStore: { getState: () => ({ activeSessionId: "s1" }) },
      formatFileInsert,
    };
    const code = `${extract(editor, "formatDroppedDirectoryPath")}\nmodule.exports = ${extract(hook, "attachDroppedItems")}`;
    vm.runInNewContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, env);
    await env.module.exports(items);
    return drafts[0];
  };

  const afterChip = await runDrop("\ue001", 1, [{ isDirectory: true, path: "/Users/tal/Desktop/像素MV/同桌的你MV" }]);
  assert.equal(afterChip.text, "\ue001 @/Users/tal/Desktop/像素MV/同桌的你MV/ ");
  assert.equal(afterChip.caret, afterChip.text.length);

  const emptyDraft = await runDrop("", 0, [{ isDirectory: true, path: "/Users/tal/Desktop/像素 MV/同桌的你 MV" }]);
  assert.equal(emptyDraft.text, '@"/Users/tal/Desktop/像素 MV/同桌的你 MV/" ');
  assert.equal(emptyDraft.caret, emptyDraft.text.length);

  const beforeSpace = await runDrop("请看 严格", 2, [{ isDirectory: true, path: "/tmp/dir" }]);
  assert.equal(beforeSpace.text, "请看 @/tmp/dir/ 严格");
  assert.equal(beforeSpace.caret, "请看 @/tmp/dir/".length);
});
