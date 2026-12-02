import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { MAX_IMAGE_BYTES, MAX_TEXT_BYTES, previewFile } from "@pi-desktop/host-runtime";

const TWENTY_MIB = 20 * 1024 * 1024;
const FILE_MANAGER = resolve("resources/plugins/pi.file-manager");

function withPi(workspace, dataPath, run) {
  const previous = globalThis.pi;
  globalThis.pi = {
    workspace: { get: async () => workspace },
    plugin: {
      getDataPath: async () => dataPath,
      getSettings: async () => ({}),
    },
    fs: {},
  };
  return Promise.resolve()
    .then(run)
    .finally(() => {
      if (previous === undefined) delete globalThis.pi;
      else globalThis.pi = previous;
    });
}

test("File Manager previews text and image files up to 20 MiB and rejects above 20 MiB", async () => {
  const workspacePath = mkdtempSync(join(tmpdir(), "pi-fm-limit-"));
  const dataPath = join(workspacePath, ".plugin-data");
  try {
    // Text at 3 MiB (exceeds legacy 2 MiB), exact 20 MiB boundary, and 20 MiB + 1.
    writeFileSync(join(workspacePath, "three-mb.txt"), Buffer.alloc(3 * 1024 * 1024, 0x61));
    writeFileSync(join(workspacePath, "twenty-mb.txt"), Buffer.alloc(TWENTY_MIB, 0x62));
    writeFileSync(join(workspacePath, "over-twenty-mb.txt"), Buffer.alloc(TWENTY_MIB + 1, 0x63));
    // Image at 10 MiB (exceeds legacy 8 MiB) and 20 MiB + 1.
    writeFileSync(join(workspacePath, "ten-mb.png"), Buffer.alloc(10 * 1024 * 1024, 0x89));
    writeFileSync(join(workspacePath, "over-twenty-mb.png"), Buffer.alloc(TWENTY_MIB + 1, 0x89));

    await withPi({ path: workspacePath, name: "ws" }, dataPath, async () => {
      const require = createRequire(import.meta.url);
      const plugin = require(join(FILE_MANAGER, "main.js"));

      const hello = await plugin.onPanelInvoke("fm.hello", { workspacePath });
      assert.equal(hello.ok, true);
      assert.equal(hello.limits.maxReadBytes, TWENTY_MIB);
      assert.equal(hello.limits.maxWriteBytes, TWENTY_MIB);

      const threeMb = await plugin.onPanelInvoke("fm.read", {
        path: "three-mb.txt",
        workspacePath,
      });
      assert.equal(threeMb.ok, true);
      assert.equal(threeMb.kind, "text");
      assert.equal(threeMb.text.length, 3 * 1024 * 1024);

      const exactTwentyMb = await plugin.onPanelInvoke("fm.read", {
        path: "twenty-mb.txt",
        workspacePath,
      });
      assert.equal(exactTwentyMb.ok, true);
      assert.equal(exactTwentyMb.kind, "text");
      assert.equal(exactTwentyMb.text.length, TWENTY_MIB);

      const overTwentyMb = await plugin.onPanelInvoke("fm.read", {
        path: "over-twenty-mb.txt",
        workspacePath,
      });
      assert.equal(overTwentyMb.ok, true);
      assert.equal(overTwentyMb.kind, "tooLarge");
      assert.equal(overTwentyMb.limit, TWENTY_MIB);

      const tenMbImg = await plugin.onPanelInvoke("fm.read", {
        path: "ten-mb.png",
        workspacePath,
      });
      assert.equal(tenMbImg.ok, true);
      assert.equal(tenMbImg.kind, "image");
      assert.match(tenMbImg.dataUri, /^data:image\/png;base64,/);

      const overTwentyMbImg = await plugin.onPanelInvoke("fm.read", {
        path: "over-twenty-mb.png",
        workspacePath,
      });
      assert.equal(overTwentyMbImg.ok, true);
      assert.equal(overTwentyMbImg.kind, "tooLarge");
      assert.equal(overTwentyMbImg.limit, TWENTY_MIB);
    });
  } finally {
    rmSync(workspacePath, { recursive: true, force: true });
  }
});

test("host previewFile supports text and images up to 20 MiB", async () => {
  assert.equal(MAX_TEXT_BYTES, TWENTY_MIB);
  assert.equal(MAX_IMAGE_BYTES, TWENTY_MIB);
  const root = mkdtempSync(join(tmpdir(), "pi-host-preview-limit-"));
  try {
    const okText = join(root, "ok.md");
    const bigText = join(root, "big.md");
    const okImg = join(root, "ok.png");
    const bigImg = join(root, "big.png");
    writeFileSync(okText, Buffer.alloc(3 * 1024 * 1024, 0x61));
    writeFileSync(bigText, Buffer.alloc(TWENTY_MIB + 1, 0x61));
    writeFileSync(okImg, Buffer.alloc(6 * 1024 * 1024, 0x89));
    writeFileSync(bigImg, Buffer.alloc(TWENTY_MIB + 1, 0x89));

    const textRes = await previewFile(okText, "ok.md");
    assert.equal(textRes.kind, "text");
    assert.equal(textRes.size, 3 * 1024 * 1024);

    const bigTextRes = await previewFile(bigText, "big.md");
    assert.equal(bigTextRes.kind, "tooLarge");

    const imgRes = await previewFile(okImg, "ok.png");
    assert.equal(imgRes.kind, "image");
    assert.equal(imgRes.size, 6 * 1024 * 1024);

    const bigImgRes = await previewFile(bigImg, "big.png");
    assert.equal(bigImgRes.kind, "tooLarge");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
