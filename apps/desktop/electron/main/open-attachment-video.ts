import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, realpath, symlink } from "node:fs/promises";
import { documentFormat, previewMediaExtension } from "@pi-desktop/shared";
import { basename, dirname, join } from "node:path";

const ATTACHMENT_HASH = /^[0-9a-f]{64}$/i;

export async function openableAttachmentPath(
  dataDir: string,
  target: string,
  mimeType?: string,
): Promise<string> {
  const hash = basename(target);
  if (!ATTACHMENT_HASH.test(hash)) return target;
  const format = documentFormat(target, mimeType);
  const extension = format ?? previewMediaExtension(mimeType);
  if (!extension) return target;
  let attachmentRoot: string;
  try {
    attachmentRoot = await realpath(join(dataDir, "attachments"));
  } catch {
    return target;
  }
  if (dirname(target) !== attachmentRoot) return target;

  const directory = join(dataDir, "openable-attachments");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if ((await lstat(directory)).isSymbolicLink()) {
    throw new Error("attachment open directory is a symbolic link");
  }
  if (extension !== "mp4") {
    // Editors may save in place. Use a private copy on explicit OS handoff
    // and request copy-on-write where supported. Preserve existing MP4 aliases.
    const folder = await mkdtemp(join(directory, format ? "document-" : "media-"));
    const copy = join(folder, `${hash}.${extension}`);
    await copyFile(target, copy, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    return copy;
  }
  const alias = join(directory, `${hash.toLowerCase()}.mp4`);
  try {
    await symlink(target, alias, "file");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (process.platform === "win32" && (code === "EPERM" || code === "ENOSYS")) {
      // Windows machines without Developer Mode or elevated symlink privilege
      // refuse file symlinks with EPERM; fall back to an isolated private copy.
      const folder = await mkdtemp(join(directory, "video-"));
      const copy = join(folder, `${hash.toLowerCase()}.mp4`);
      await copyFile(target, copy, constants.COPYFILE_EXCL);
      return copy;
    }
    if (code !== "EEXIST") throw error;
    if (!(await lstat(alias)).isSymbolicLink() || (await realpath(alias)) !== target) {
      throw new Error("attachment open path is already occupied");
    }
  }
  return alias;
}
