import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, realpath, symlink } from "node:fs/promises";
import { documentFormat } from "@pi-desktop/shared";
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
  if (!format && mimeType?.toLowerCase() !== "video/mp4") return target;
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
  if (format) {
    // Office apps can save edits. Never link to an immutable attachment or
    // overwrite a previous edit; a private copy also works without Windows symlink rights.
    const folder = await mkdtemp(join(directory, "document-"));
    const copy = join(folder, `${hash}.${format}`);
    await copyFile(target, copy, constants.COPYFILE_EXCL);
    return copy;
  }
  const alias = join(directory, `${hash.toLowerCase()}.mp4`);
  try {
    await symlink(target, alias, "file");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!(await lstat(alias)).isSymbolicLink() || (await realpath(alias)) !== target) {
      throw new Error("attachment open path is already occupied");
    }
  }
  return alias;
}
