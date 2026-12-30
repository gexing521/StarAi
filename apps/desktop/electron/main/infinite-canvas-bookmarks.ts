import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isCanvasId, type CanvasOwner } from "./infinite-canvas-cli.ts";

/** Keep navigation hints outside the CLI's library. They never authorize a tool. */
export function canvasBookmarks(dataDir: string) {
  const directory = join(dataDir, "canvas-bookmarks");
  function file({ projectPath, sessionId }: CanvasOwner) {
    const key = createHash("sha256").update(JSON.stringify([projectPath, sessionId])).digest("hex");
    return join(directory, key);
  }
  let writes = Promise.resolve();
  return {
    async read(owner: CanvasOwner) {
      if (!owner.sessionId) return;
      await writes;
      try {
        const id = await readFile(file(owner), "utf8");
        if (isCanvasId(id)) return id;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    },
    save(owner: CanvasOwner, id: string) {
      if (!owner.sessionId || !isCanvasId(id)) return;
      const path = file(owner);
      writes = writes.then(async () => {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const temp = `${path}.${randomUUID()}.tmp`;
        try {
          await writeFile(temp, id, { flag: "wx", mode: 0o600 });
          await rename(temp, path);
        } finally {
          await rm(temp, { force: true });
        }
      }).catch(() => console.warn("Could not save the conversation canvas bookmark"));
    },
    flush: () => writes,
  };
}
