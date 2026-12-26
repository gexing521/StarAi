import { readFile, writeFile, truncate } from "node:fs/promises";
import { join } from "node:path";

// A three-second solid blue, silent 96x64 H.264 clip with a trailing MP4
// free box. Both fixtures are sparse so the test never allocates 600 MiB.
export async function mediaSamples(dir, desktop) {
  const padding = 600 * 1024 ** 2;
  const clip = await readFile(join(desktop, "test/fixtures/preview-solid.mp4"));
  const box = Buffer.alloc(8);
  box.writeUInt32BE(padding);
  box.write("free", 4);
  const path = join(dir, "project", "clip one.mp4");
  await writeFile(path, Buffer.concat([clip, box]));
  await truncate(path, clip.length + padding);

  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(36 + padding, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(48000, 24);
  header.writeUInt32LE(192000, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(padding, 40);
  const audio = join(dir, "project", "sound.wav");
  await writeFile(audio, header);
  await truncate(audio, 44 + padding);
  await writeFile(join(dir, "private.wav"), header);
}
