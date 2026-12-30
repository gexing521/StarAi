import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatStarAiMediaPrice } from "@pi-desktop/shared";
import { Check, Clapperboard, Copy, ExternalLink, FileText, Film, Image, MessageSquarePlus, Mic, Music, Trash2 } from "lucide-react";
import { Button, Input, SegmentedControl, Textarea } from "../../components/ui";
import { MediaPreview, ProjectImage } from "./Media";
import type { Card } from "./canvas-graph";

export function CardKindIcon({ kind, size = 14 }: { kind: Card["kind"]; size?: number }) {
  if (kind === "shot") return <Clapperboard size={size} aria-hidden />;
  if (kind === "image") return <Image size={size} aria-hidden />;
  if (kind === "video") return <Film size={size} aria-hidden />;
  if (kind === "voice") return <Mic size={size} aria-hidden />;
  if (kind === "music") return <Music size={size} aria-hidden />;
  return <FileText size={size} aria-hidden />;
}

export interface CardDraftEditorState {
  mode: "create" | "edit";
  id?: string;
  kind: "text" | "shot";
  title: string;
  text: string;
  anchor?: { x: number; y: number };
}

export function CardEditorDialog({
  draft,
  onSave,
  onAskAgent,
  onClose,
}: {
  draft: CardDraftEditorState;
  onSave: (value: { kind: "text" | "shot"; title: string; text: string }) => void;
  onAskAgent?: (value: { kind: "text" | "shot"; title: string; text: string }) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState<"text" | "shot">(draft.kind);
  const [title, setTitle] = useState(draft.title);
  const [text, setText] = useState(draft.text);

  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const valid = title.trim().length > 0 && text.trim().length > 0;

  return (
    <dialog
      ref={dialogRef}
      className="drama-review canvas-card-dialog"
      aria-labelledby="canvas-editor-title"
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
    >
      <form
        onSubmit={event => {
          event.preventDefault();
          if (valid) onSave({ kind, title: title.trim(), text: text.trim() });
        }}
      >
        <div className="canvas-dialog-head">
          <h3 id="canvas-editor-title">
            {t(draft.mode === "create" ? "drama.newCard" : "drama.editCard")}
          </h3>
          {draft.mode === "create" && (
            <SegmentedControl
              label={t("drama.cardType")}
              value={kind}
              options={[
                { value: "text", label: t("drama.card.text") },
                { value: "shot", label: t("drama.card.shot") },
              ]}
              onChange={value => setKind(value as "text" | "shot")}
            />
          )}
        </div>
        <Input
          aria-label={t("drama.cardTitle")}
          maxLength={120}
          placeholder={t("drama.cardTitlePlaceholder")}
          value={title}
          onChange={event => setTitle(event.target.value)}
        />
        <Textarea
          autoFocus
          rows={7}
          maxLength={8000}
          aria-label={t("drama.cardContent")}
          placeholder={t(kind === "shot" ? "drama.shotContentPlaceholder" : "drama.textContentPlaceholder")}
          value={text}
          onChange={event => setText(event.target.value)}
        />
        <footer>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          {onAskAgent && (
            <Button
              type="button"
              disabled={!valid}
              onClick={() => onAskAgent({ kind, title: title.trim(), text: text.trim() })}
            >
              <MessageSquarePlus size={14} aria-hidden />
              {t("drama.saveAndAsk")}
            </Button>
          )}
          <Button type="submit" variant="primary" disabled={!valid}>
            {t("common.save")}
          </Button>
        </footer>
      </form>
    </dialog>
  );
}

export function MediaLightboxDialog({
  node,
  related,
  busy,
  onRename,
  onReference,
  onOpenInPanel,
  onRemove,
  onJumpTo,
  onClose,
}: {
  node: Card;
  related: { upstream: Card[]; downstream: Card[] };
  busy: boolean;
  onRename: (title: string) => void;
  onReference: () => void;
  onOpenInPanel: () => void;
  onRemove: () => void;
  onJumpTo: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(node.title);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setTitle(node.title);
  }, [node.title]);

  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const commitTitle = () => {
    const next = title.trim();
    if (next && next !== node.title && !busy) onRename(next);
    else setTitle(node.title);
  };

  const copyPrompt = async () => {
    if (!node.job?.prompt) return;
    try {
      await navigator.clipboard.writeText(node.job.prompt);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard write unavailable in restricted contexts.
    }
  };

  const version = node.path ? { id: node.id, targetId: node.id, path: node.path } : undefined;

  return (
    <dialog
      ref={dialogRef}
      className="drama-review canvas-lightbox"
      aria-labelledby="canvas-lightbox-title"
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="canvas-lightbox-body">
        <div className="canvas-lightbox-stage" data-kind={node.kind}>
          {version && node.kind === "image" && (
            <ProjectImage version={{ ...version, kind: "image" }} alt={node.title} />
          )}
          {version && node.kind !== "image" && (
            <MediaPreview version={{ ...version, kind: node.kind === "video" ? "video" : "audio" }} />
          )}
        </div>
        <aside className="canvas-lightbox-meta">
          <div className="canvas-lightbox-header">
            <span className="canvas-kind-pill" data-kind={node.kind}>
              <CardKindIcon kind={node.kind} size={13} />
              {t(`drama.card.${node.kind}`)}
            </span>
            {node.job?.model && <code className="canvas-meta-code">{node.job.model}</code>}
            {node.job?.ratio && <span className="canvas-meta-tag">{node.job.ratio}</span>}
            {typeof node.cost === "number" && (
              <span className="canvas-meta-tag canvas-meta-cost">
                {t("drama.spentAmount", { cost: formatStarAiMediaPrice(node.cost) })}
              </span>
            )}
          </div>
          <Input
            id="canvas-lightbox-title"
            aria-label={t("drama.cardTitle")}
            maxLength={120}
            disabled={busy}
            value={title}
            onChange={event => setTitle(event.target.value)}
            onBlur={commitTitle}
            onKeyDown={event => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitTitle();
                (event.currentTarget as HTMLInputElement).blur();
              }
            }}
          />
          {node.job?.prompt && (
            <div className="canvas-prompt-box">
              <div className="canvas-prompt-head">
                <small>{t("drama.promptLabel")}</small>
                <Button size="sm" variant="ghost" type="button" onClick={() => void copyPrompt()}>
                  {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
                  {t(copied ? "drama.copied" : "drama.copyPrompt")}
                </Button>
              </div>
              <p>{node.job.prompt}</p>
            </div>
          )}
          {(related.upstream.length > 0 || related.downstream.length > 0) && (
            <div className="canvas-related-links">
              {related.upstream.length > 0 && (
                <div>
                  <small>{t("drama.references")}</small>
                  <div className="canvas-chip-list">
                    {related.upstream.map(card => (
                      <Button key={card.id} size="sm" variant="ghost" type="button" onClick={() => onJumpTo(card.id)}>
                        <CardKindIcon kind={card.kind} size={12} />
                        <span>{card.title}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              {related.downstream.length > 0 && (
                <div>
                  <small>{t("drama.derivedOutputs")}</small>
                  <div className="canvas-chip-list">
                    {related.downstream.map(card => (
                      <Button key={card.id} size="sm" variant="ghost" type="button" onClick={() => onJumpTo(card.id)}>
                        <CardKindIcon kind={card.kind} size={12} />
                        <span>{card.title}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          <footer className="canvas-lightbox-actions">
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onRemove}>
              <Trash2 size={14} aria-hidden />
              {t("drama.removeCard")}
            </Button>
            {node.path && (
              <Button type="button" size="sm" variant="ghost" onClick={onOpenInPanel}>
                <ExternalLink size={14} aria-hidden />
                {t("drama.openInViewer")}
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>
              {t("common.close")}
            </Button>
            <Button type="button" size="sm" variant="primary" onClick={onReference}>
              <MessageSquarePlus size={14} aria-hidden />
              {t("drama.referenceInChat")}
            </Button>
          </footer>
        </aside>
      </div>
    </dialog>
  );
}
