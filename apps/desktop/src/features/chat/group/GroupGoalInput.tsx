import { useEffect, useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { FileText, Film, Image, Music, Paperclip, X } from "lucide-react";
import { MAX_COMPOSER_FILES, MAX_GROUP_GOAL_LENGTH } from "@pi-desktop/shared";
import { Button, Field, Input, Textarea, TooltipButton } from "../../../components/ui";
import { api } from "../../../lib/api";
import { composerDropItems, hasComposerFileDrag } from "../../../lib/composer-drop";
import { clipboardFiles, preferClipboardText } from "../composer/editor";
import { addGoalFiles, goalInputType, type GoalFileIssue } from "./goal-files";
import type { useGroupGoal } from "./useGroupGoal";

export function GroupGoalInput({ goal, busy }: { goal: ReturnType<typeof useGroupGoal>; busy: boolean }) {
  const { t } = useTranslation();
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [issue, setIssue] = useState<GoalFileIssue>();
  const disabled = busy || goal.filesLocked;
  useEffect(() => {
    const clear = () => setDragging(false);
    window.addEventListener("dragend", clear);
    window.addEventListener("drop", clear);
    return () => {
      window.removeEventListener("dragend", clear);
      window.removeEventListener("drop", clear);
    };
  }, []);

  function add(incoming: File[], folder = false) {
    if (disabled) return;
    const next = addGoalFiles(goal.files, incoming, api.getDroppedFilePath);
    setIssue(next.issue ?? (folder ? "folderDrop" : undefined));
    if (next.files !== goal.files) goal.editFiles(next.files);
  }

  function transfer(data: DataTransfer) {
    const items = composerDropItems(data, api.getDroppedFilePath);
    const files = items.filter(item => !item.isDirectory).map(item => item.file);
    add(files, !files.length || files.length !== items.length);
  }

  function dragOver(event: DragEvent<HTMLDivElement>) {
    if (!hasComposerFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = disabled ? "none" : "copy";
    setDragging(!disabled);
  }

  return (
    <div className={`group-goal-input${dragging && !disabled ? " is-dragging" : ""}`}
      onDragEnter={dragOver} onDragOver={dragOver}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false);
      }}
      onDrop={event => {
        if (!hasComposerFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        setDragging(false);
        if (disabled) return;
        transfer(event.dataTransfer);
      }}>
      <Field label={t("groupChat.goal.label")}>
        <Textarea rows={goal.plan ? 2 : 4} maxLength={MAX_GROUP_GOAL_LENGTH} value={goal.goal}
          disabled={busy || goal.locked} placeholder={t("groupChat.goal.example")}
          onChange={event => goal.editGoal(event.target.value)}
          onPaste={event => {
            const files = clipboardFiles(event.clipboardData);
            if (!files.length || preferClipboardText(event.clipboardData.getData("text/plain"), files, api.getDroppedFilePath)) return;
            event.preventDefault();
            event.stopPropagation();
            transfer(event.clipboardData);
          }} />
      </Field>
      {!!goal.files.length && (
        <ul className="group-goal-files" aria-label={t("chat.messageAttachments")} aria-live="polite">
          {goal.files.map((file, index) => {
            const kind = goalInputType(file);
            const Icon = kind === "image" ? Image : kind === "video" ? Film : kind === "audio" ? Music : FileText;
            return (
              <li key={index}>
                <Icon size={14} aria-hidden />
                <span title={file.name} dir="auto">{file.name}</span>
                <TooltipButton type="button" className="group-goal-remove-file" disabled={disabled}
                  tooltip={t("chat.removeFileReference", { name: file.name })}
                  onClick={() => { setIssue(undefined); goal.editFiles(goal.files.filter((_, i) => i !== index)); }}>
                  <X size={13} aria-hidden />
                </TooltipButton>
              </li>
            );
          })}
        </ul>
      )}
      <div className="group-goal-file-actions">
        <Input type="file" hidden multiple ref={picker} disabled={disabled} aria-label={t("chat.addFiles")}
          onChange={event => {
            add(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = "";
          }} />
        <Button variant="ghost" type="button" size="sm" disabled={disabled || goal.files.length >= MAX_COMPOSER_FILES}
          onClick={() => picker.current?.click()}>
          <Paperclip size={14} aria-hidden />{t("chat.addFiles")}
        </Button>
        {issue ? <span role="alert">{t(`groupChat.goal.${issue}`, { count: MAX_COMPOSER_FILES })}</span>
          : <span>{t("groupChat.goal.fileHint")}</span>}
      </div>
    </div>
  );
}
