/**
 * The right-click action every file reference in the conversation shares.
 *
 * Every local file reference exposes a consistent, IDE-style action set across
 * all file types: Add to Chat (or Quote image for inline raster previews),
 * Open File (in the side preview panel, plus explicit Open with destinations),
 * Reveal in Finder / File Explorer, Copy Path, and Download (Save As).
 * Each action goes through the same resolver as a normal click, so a reference
 * that resolves to nothing cannot act on a lookalike somewhere else.
 */
import { useCallback, type MouseEvent as ReactMouseEvent } from "react";
import { safeOutputPath } from "@pi-desktop/shared";
import { useTranslation } from "react-i18next";
import { useContextMenu, type ContextMenuItem } from "../components/ContextMenu";
import {
  IconBrowser,
  IconChat,
  IconCopy,
  IconDownload,
  IconExternal,
  IconFileText,
  IconFolderOpen,
  IconGlobe,
  IconImage,
} from "../components/icons";
import { isHtmlFilePath } from "../lib/chat-links";
import { useChatNativeFilesAllowed, useChatSessionCapability } from "./use-chat-session-capability";
import { requestChatQuote } from "../lib/chat-quote";
import { useSlotSessionId } from "../plugins/renderer-slots/use-slots";
import {
  useAddChatFileRef,
  useCopyChatFileRef,
  useDownloadChatFileRef,
  useOpenChatFileRef,
  useRevealChatFileRef,
} from "./use-preview-target";

export type ChatFileMenuTarget = {
  /** The reference as the surface spelled it, before completion. */
  path: string;
  /** Markdown file the reference was read from, for `./` and `../`. */
  baseDir?: string;
  quoteImage?: { dataUrl: string; name?: string; mimeType?: string; localReference?: string };
};

const QUOTE_IMAGE_MIME_RE = /^image\/(?:png|jpeg|webp|gif|avif|bmp|heic|tiff)$/i;

function revealLabelKey(): "chat.revealInFinder" | "chat.revealInExplorer" | "chat.revealFileInFolder" {
  const platform =
    (typeof window !== "undefined" && (window as { piDesktop?: { platform?: string } }).piDesktop?.platform) ||
    (typeof document !== "undefined" ? document.documentElement?.dataset?.platform : undefined);
  if (platform === "darwin") return "chat.revealInFinder";
  if (platform === "win32") return "chat.revealInExplorer";
  return "chat.revealFileInFolder";
}

/** Only a successfully resolved, local raster preview may offer its original. */
function imageQuoteItems(sessionId: string, path: string, image: NonNullable<ChatFileMenuTarget["quoteImage"]>, label: string): ContextMenuItem[] {
  const previewMime = /^data:(image\/(?:png|jpeg|webp|gif|avif|bmp|heic|tiff));base64,/i.exec(image.dataUrl)?.[1];
  if (!previewMime || !path.trim() || /^(?:[\\/]{2}|(?:file|blob|data|https?):)/i.test(path.trim())) return [];
  const originalCandidate = image.mimeType?.trim();
  const mimeType = originalCandidate && QUOTE_IMAGE_MIME_RE.test(originalCandidate)
    ? originalCandidate.toLowerCase()
    : previewMime.toLowerCase();
  const name = image.name || path.split(/[\\/]/).at(-1) || "image";
  const localReference = image.localReference;
  return [{
    id: "quote-image", label, icon: <IconImage size={14} />,
    onSelect: () => requestChatQuote(sessionId, { kind: "image", path, name, mimeType, localReference }),
  }];
}

export function useChatFileMenuItems() {
  const { t } = useTranslation();
  const nativeFilesAllowed = useChatNativeFilesAllowed();
  const pane = useSlotSessionId();
  const attach = useChatSessionCapability("canAttach");
  const prompt = useChatSessionCapability("canPrompt");
  const quoteSession = nativeFilesAllowed && attach && prompt && !pane?.startsWith("native-pi:") ? pane : undefined;
  const addFileRef = useAddChatFileRef();
  const openFileRef = useOpenChatFileRef();
  const revealFileRef = useRevealChatFileRef();
  const copyFileRef = useCopyChatFileRef();
  const downloadFileRef = useDownloadChatFileRef();
  return useCallback(
    ({ path, baseDir, quoteImage }: ChatFileMenuTarget): ContextMenuItem[] => {
      const imageItems = quoteSession && quoteImage
        ? imageQuoteItems(quoteSession, path, quoteImage, t("chat.quoteImage"))
        : [];
      const addToChatItem: ContextMenuItem[] = quoteSession && !imageItems.length
        ? [{
            id: "add-to-chat",
            label: t("chat.addToChat"),
            icon: <IconChat size={14} />,
            onSelect: () => addFileRef(path, baseDir),
          }]
        : [];
      const html = isHtmlFilePath(path);
      const leaf = path.split(/[\\/]/).at(-1) ?? "";
      const allowExternalDefault = !html && safeOutputPath(leaf);
      const hasPrimaryActions = imageItems.length > 0 || addToChatItem.length > 0;
      return [
        ...imageItems,
        ...addToChatItem,
        ...(nativeFilesAllowed && !html
          ? [{
              id: "open-in-panel",
              label: t("chat.openFileInPanel"),
              icon: <IconFileText size={14} />,
              separatorBefore: hasPrimaryActions,
              onSelect: () => openFileRef(path, baseDir, undefined, { allowDirectory: true }),
            }]
          : []),
        ...(nativeFilesAllowed && html
          ? [{
              id: "open-with",
              label: t("chat.openWith"),
              icon: <IconExternal size={14} />,
              separatorBefore: hasPrimaryActions,
              submenu: [
                {
                  id: "open-with-preview-panel",
                  label: t("chat.openWithPreviewPanel"),
                  icon: <IconFileText size={14} />,
                  onSelect: () =>
                    openFileRef(path, baseDir, undefined, {
                      destination: "preview-panel",
                    }),
                },
                {
                  id: "open-with-file-manager",
                  label: t("chat.openWithFileManager"),
                  icon: <IconFolderOpen size={14} />,
                  onSelect: () =>
                    openFileRef(path, baseDir, undefined, {
                      destination: "file-manager",
                    }),
                },
                {
                  id: "open-with-built-in-browser",
                  label: t("chat.openWithBuiltInBrowser"),
                  icon: <IconBrowser size={14} />,
                  onSelect: () =>
                    openFileRef(path, baseDir, undefined, {
                      destination: "built-in-browser",
                    }),
                },
                {
                  id: "open-with-default-browser",
                  label: t("chat.openWithDefaultBrowser"),
                  icon: <IconGlobe size={14} />,
                  onSelect: () =>
                    openFileRef(path, baseDir, undefined, {
                      destination: "default-browser",
                    }),
                },
              ],
            }]
          : []),
        ...(nativeFilesAllowed && allowExternalDefault
          ? [{
              id: "open-with-default-application",
              label: t("chat.openFile"),
              icon: <IconExternal size={14} />,
              onSelect: () => openFileRef(path, baseDir, undefined, { destination: "default-application", allowDirectory: true }),
            }]
          : []),
        ...(nativeFilesAllowed
          ? [{
              id: "reveal-in-folder",
              label: t(revealLabelKey()),
              icon: <IconFolderOpen size={14} />,
              onSelect: () => revealFileRef(path, baseDir),
            }]
          : []),
        {
          id: "copy-full-path",
          label: t("chat.copyFullPath"),
          icon: <IconCopy size={14} />,
          separatorBefore: nativeFilesAllowed,
          onSelect: () => copyFileRef(path, baseDir, "absolute"),
        },
        {
          id: "copy-relative-path",
          label: t("chat.copyRelativePath"),
          icon: <IconCopy size={14} />,
          onSelect: () => copyFileRef(path, baseDir, "relative"),
        },
        ...(nativeFilesAllowed
          ? [{
              id: "download-file",
              label: t("chat.downloadFile"),
              icon: <IconDownload size={14} />,
              separatorBefore: true,
              onSelect: () => downloadFileRef(path, baseDir, quoteImage?.mimeType),
            }]
          : []),
      ];
    },
    [addFileRef, copyFileRef, downloadFileRef, nativeFilesAllowed, openFileRef, quoteSession, revealFileRef, t],
  );
}

/**
 * The item plus the open request, for a surface that owns its own menu.
 *
 * A row-level menu is a different surface from this one, so a reference inside
 * a row cannot hand its item to that menu's opener and still say which file it
 * means. Callers therefore take the pair and render one `<ContextMenu>` where
 * the reference lives — a tool row, a tool result list, an attachment
 * thumbnail — while `Markdown` shares a single pair across its whole tree.
 */
export function useChatFileMenu() {
  const fileMenuItems = useChatFileMenuItems();
  const { contextMenu, openContextMenu, closeContextMenu } = useContextMenu();
  const openFileMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>, target: ChatFileMenuTarget) =>
      openContextMenu(event, { items: fileMenuItems(target) }),
    [fileMenuItems, openContextMenu],
  );
  return { fileMenu: contextMenu, openFileMenu, closeFileMenu: closeContextMenu };
}
