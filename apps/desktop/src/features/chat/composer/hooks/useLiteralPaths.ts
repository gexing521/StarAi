import { useLayoutEffect } from "react";
import type { TFunction } from "i18next";
import { editorSelectionRange, paintLiteralPaths } from "../editor";
import { literalPathSpans } from "../literal-paths";
import type { ComposerDraftController } from "./useComposerDraft";

/** Run after the draft paints its sentinels and before the composer measures its height. */
export function useLiteralPaths(draft: ComposerDraftController, enabled: boolean, t: TFunction) {
  const { ref, value, composing, cursor, inputFocused, fileReferences } = draft;
  useLayoutEffect(() => {
    const editor = ref.current;
    if (!editor || composing || !value.includes("@")) return;
    // The DOM selection moves before React receives focus/selectionchange.
    // Never immediately fold the range a user just opened for editing.
    const caret = editor.ownerDocument.activeElement === editor ? editorSelectionRange(editor).start : null;
    const spans = enabled ? literalPathSpans(value, caret) : [];
    paintLiteralPaths(editor, value, spans, (name) => t("chat.removeFileReference", { name }));
  }, [ref, value, composing, cursor, inputFocused, fileReferences, enabled, t]);
}
