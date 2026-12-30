import type { CanvasImportBytes } from "@pi-desktop/shared";
import { api } from "../../lib/api";
import { composerDropItems, hasComposerFileDrag } from "../../lib/composer-drop";

export { hasComposerFileDrag };

export async function pickCanvasImportToken(): Promise<string | null> {
  const result = await api.pickFiles();
  if (result.canceled || !result.token) return null;
  return result.token;
}

export async function extractCanvasTransfer(
  dataTransfer: DataTransfer,
): Promise<{ token?: string; files?: CanvasImportBytes[] } | null> {
  const items = composerDropItems(dataTransfer, api.getDroppedFilePath).filter(item => !item.isDirectory);
  if (!items.length) return null;
  const sliced = items.slice(0, 12);
  const diskFiles = sliced.filter(item => item.path).map(item => item.file);
  const token = diskFiles.length ? await api.getDroppedFileToken(diskFiles) : null;
  const registered = new Set(token ? diskFiles : []);
  const byteItems = sliced.filter(item => !registered.has(item.file));
  const files: CanvasImportBytes[] = await Promise.all(
    byteItems.map(async ({ file }) => ({
      name: file.name || undefined,
      mimeType: file.type || undefined,
      data: await file.arrayBuffer(),
    })),
  );
  if (!token && !files.length) return null;
  return {
    ...(token ? { token } : {}),
    ...(files.length ? { files } : {}),
  };
}
