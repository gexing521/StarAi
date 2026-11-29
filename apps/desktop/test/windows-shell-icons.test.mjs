import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function readIcon(filename) {
  const file = await readFile(new URL("../build/" + filename, import.meta.url));
  assert.equal(file.readUInt16LE(2), 1, "icon resource type");
  const frames = new Map();
  for (let i = 0; i < file.readUInt16LE(4); i++) {
    const entry = 6 + 16 * i;
    const size = file[entry] || 256;
    assert.equal(file[entry + 1] || 256, size);
    const offset = file.readUInt32LE(entry + 12);
    frames.set(size, file.subarray(offset, offset + file.readUInt32LE(entry + 8)));
  }
  return frames;
}

test("the Windows taskbar and notification area have readable native-size StarAI marks", async () => {
  const app = await readIcon("icon.ico");
  const tray = await readIcon("tray-icon-win.ico");
  for (const size of [16, 20, 24, 28, 32, 40, 48]) {
    const frame = tray.get(size);
    assert.ok(frame, size + "px tray frame");
    assert.deepEqual(app.get(size), frame, size + "px app frame");
    assert.equal(frame.readUInt32LE(0), 40, "BITMAPINFOHEADER");
    assert.equal(frame.readInt32LE(4), size);
    assert.equal(frame.readInt32LE(8), 2 * size, "stacked bitmap and mask");
    assert.equal(frame.readUInt16LE(14), 32);
    const mask = 40 + size * size * 4;
    const stride = Math.ceil(size / 32) * 4;
    assert.equal(frame.length, mask + stride * size);
    let coloredPixels = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const offset = 40 + 4 * (y * size + x);
        const [b, g, r, a] = frame.subarray(offset, offset + 4);
        const masked = frame[mask + y * stride + (x >> 3)] & (0x80 >> (x % 8));
        assert.equal(Boolean(masked), a === 0, "AND mask follows alpha");
        if (a > 127 && Math.max(r, g, b) - Math.min(r, g, b) > 60) coloredPixels++;
      }
    }
    assert.ok(frame[43] < 4, "clear corner within resampling tolerance");
    assert.ok(coloredPixels > 0.40 * size * size, size + "px mark should fill the slot");
  }
  for (const size of [64, 128, 256]) {
    assert.ok(app.has(size) && tray.has(size));
    assert.notDeepEqual(app.get(size), tray.get(size), "only the app keeps its large branded tile");
  }
});
