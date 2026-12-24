import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { useTranslation } from "react-i18next";
import type {
  AgentActivity,
  ContextCompactionMark,
} from "@pi-desktop/shared";
import { formatCompactTokenCount } from "@pi-desktop/shared";
import {
  type AssistantTurnEntry,
  type TranscriptEntry,
} from "../../../lib/assistant-turns";
import { useChatSessionCapability } from "../../../hooks/use-chat-session-capability";
import { useTranscriptContentWindow } from "../../../hooks/use-transcript-content-window";
import { useTranscriptTurnWindow } from "../../../hooks/use-transcript-turn-window";
import { TranscriptSearchContext } from "../../../lib/transcript-search-context";
import { turnContainsMessage } from "../../../lib/transcript-turn-window";
import {
  TurnRetentionContext,
  type TurnRetentionApi,
} from "../../../lib/turn-retention-context";
import { useSlotEntries, useSlotSessionId } from "../../../plugins/renderer-slots/use-slots";
import { groupTurnSender, visibleGroupTurn } from "../../../lib/group-turn-display";
import { useEmployeesStore } from "../../../stores/employees-store";
import { useAppStore } from "../../../stores/app-store";
import { IconBranch, IconReview } from "../../../components/icons";
import { TooltipButton } from "../../../components/ui";
import {
  CopyButton,
  MessageMeta,
  MessageTimestamp,
} from "./shared";
import { activityItemsEqual } from "./ActivityGroup";
import { MessageRow } from "./MessageRow";
import { assistantTurnMenuItems } from "./menu-items";
import {
  useChatTextActions,
  useTranscriptMenu,
} from "./TranscriptMenu";
import {
  getAssistantTurnSummary,
  getAssistantTurnContent,
  reuseReferences,
} from "../../../lib/transcript-summary";
import { AssistantTurnBody } from "./AssistantTurnBody";
import { ActionSlotSide } from "./ActionBarSlots";
import { EntryExtraStack } from "./EntryExtraStack";
import { TurnChangesCard } from "./TurnChangesCard";
import { slotMessage } from "../../../plugins/renderer-slots/slot-message";
import {
  GroupMessageCitations,
  GroupMessageIdentityHeader,
} from "../group/GroupMessageChrome";

type AssistantTurnProps = {
  entry: AssistantTurnEntry;
  isActive: boolean;
  delegationsLive?: boolean;
  runtimeActivity?: AgentActivity;
};

function assistantTurnPropsEqual(
  previous: AssistantTurnProps,
  next: AssistantTurnProps,
) {
  if (previous.isActive !== next.isActive || previous.delegationsLive !== next.delegationsLive || previous.runtimeActivity !== next.runtimeActivity) return false;
  if (previous.entry === next.entry) return true;
  if (
    previous.entry.id !== next.entry.id ||
    previous.entry.anchorId !== next.entry.anchorId ||
    previous.entry.parts.length !== next.entry.parts.length
  ) {
    return false;
  }
  if (previous.entry.parts === next.entry.parts) return true;
  return previous.entry.parts.every((part, index) => {
    const nextPart = next.entry.parts[index];
    if (part === nextPart) return true;
    if (part.kind !== nextPart.kind) return false;
    if (part.kind === "message" && nextPart.kind === "message") {
      return part.message === nextPart.message;
    }
    if (part.kind === "activity" && nextPart.kind === "activity") {
      return (
        part.endedAt === nextPart.endedAt &&
        part.items.length === nextPart.items.length &&
        (part.items === nextPart.items || part.items.every((item, itemIndex) =>
          activityItemsEqual(item, nextPart.items[itemIndex]),
        ))
      );
    }
    return false;
  });
}

export function compactionMarksEqual(
  previous: ContextCompactionMark,
  next: ContextCompactionMark,
): boolean {
  return (
    previous.id === next.id &&
    previous.throughMessageId === next.throughMessageId &&
    previous.generation === next.generation &&
    previous.summaryTokens === next.summaryTokens &&
    previous.summarized === next.summarized &&
    previous.fallback === next.fallback
  );
}

/** Compare the data that can change a transcript row's rendered output. */
export function transcriptEntryEqual(
  previous: TranscriptEntry,
  next: TranscriptEntry,
): boolean {
  if (previous === next) return true;
  if (previous.kind !== next.kind) return false;
  if (previous.kind === "message" && next.kind === "message") {
    return previous.message === next.message;
  }
  if (previous.kind === "compaction" && next.kind === "compaction") {
    return compactionMarksEqual(previous.mark, next.mark);
  }
  if (previous.kind === "assistant-turn" && next.kind === "assistant-turn") {
    return assistantTurnPropsEqual(
      { entry: previous, isActive: false },
      { entry: next, isActive: false },
    );
  }
  return false;
}

export function TranscriptEntryView({
  entry,
  isRunning,
  isActive,
  delegationsLive,
  runtimeActivity,
}: {
  entry: TranscriptEntry;
  isRunning: boolean;
  isActive: boolean;
  delegationsLive?: boolean;
  runtimeActivity?: AgentActivity;
}) {
  if (entry.kind === "assistant-turn") {
    // Several group speakers can be live even when a tool owns the tail.
    const liveSpeaker = isRunning && groupTurnSender(entry.parts)?.status === "streaming";
    return (
      <AssistantTurn
        entry={entry}
        isActive={isActive || liveSpeaker}
        delegationsLive={delegationsLive}
        runtimeActivity={runtimeActivity}
      />
    );
  }
  if (entry.kind === "compaction") {
    return <CompactionRow mark={entry.mark} />;
  }
  return <MessageRow message={entry.message} isRunning={isRunning} />;
}

function transcriptEntryKey(entry: TranscriptEntry): string {
  if (entry.kind === "compaction") return entry.mark.id;
  if (entry.kind === "assistant-turn") return entry.id;
  return entry.message.id;
}

type TranscriptHistoryProps = {
  entries: TranscriptEntry[];
  isRunning: boolean;
  liveDelegations?: ReadonlyMap<string, true>;
  /** The running session's live turn, when it renders inside the history list (#1949). */
  liveTurnId?: string;
};

/**
 * Keep the completed transcript out of the streaming reconciliation path.
 * The projection is still rebuilt for correctness, but React can now bail out
 * before walking every historical row when only the active tail changed. A
 * live turn that is not the tail entry still renders active via `liveTurnId`;
 * its streaming rows rebuild the projection anyway, so the bail-out only ever
 * skips settled rows.
 */
export const TranscriptHistory = memo(function TranscriptHistory({
  entries,
  isRunning,
  liveDelegations,
  liveTurnId,
}: TranscriptHistoryProps) {
  return (
    <>
      {entries.map((entry) => (
        <TranscriptEntryView
          key={transcriptEntryKey(entry)}
          entry={entry}
          isRunning={isRunning}
          isActive={entry.kind === "assistant-turn" && entry.id === liveTurnId}
          delegationsLive={entry.kind === "assistant-turn" && liveDelegations?.has(entry.id)}
        />
      ))}
    </>
  );
}, (previous, next) => {
  if (
    previous.isRunning !== next.isRunning ||
    previous.liveDelegations !== next.liveDelegations ||
    previous.liveTurnId !== next.liveTurnId ||
    previous.entries.length !== next.entries.length
  ) {
    return false;
  }
  if (previous.entries === next.entries) return true;
  return previous.entries.every((entry, index) =>
    transcriptEntryEqual(entry, next.entries[index]),
  );
});

export const TranscriptTail = memo(function TranscriptTail({
  entry,
  isRunning,
  isActive,
  runtimeActivity,
}: {
  entry: TranscriptEntry;
  isRunning: boolean;
  isActive: boolean;
  runtimeActivity?: AgentActivity;
}) {
  return (
    <TranscriptEntryView
      entry={entry}
      isRunning={isRunning}
      isActive={isActive}
      runtimeActivity={runtimeActivity}
    />
  );
}, (previous, next) =>
  previous.isRunning === next.isRunning &&
  previous.isActive === next.isActive &&
  previous.runtimeActivity === next.runtimeActivity &&
  transcriptEntryEqual(previous.entry, next.entry)
);

export const AssistantTurn = memo(function AssistantTurn({
  entry: rawEntry,
  isActive,
  delegationsLive,
  runtimeActivity,
}: AssistantTurnProps) {
  const { t } = useTranslation();
  const openTranscriptMenu = useTranscriptMenu();
  const { copyText, selectText } = useChatTextActions();
  const retryAssistantMessage = useAppStore((s) => s.retryAssistantMessage);
  const forkAssistantMessage = useAppStore((s) => s.forkAssistantMessage);
  const canEditMessages = useChatSessionCapability("canEditMessages");
  const paneSessionId = useSlotSessionId();
  const memberIds = useAppStore((state) => {
    const id = paneSessionId || state.activeSessionId;
    return state.sessions.find((session) => session.id === id)?.groupConfig?.memberIds;
  });
  const employees = useEmployeesStore((state) => memberIds ? state.employees : undefined);
  const members = useMemo(() => memberIds?.map((id) =>
    employees?.find((employee) => employee.id === id || employee.name === id) ?? { id, displayName: id },
  ), [memberIds, employees]);
  const entry = useMemo(() => members ? visibleGroupTurn(rawEntry, members) : rawEntry, [rawEntry, members]);
  const summary = getAssistantTurnSummary(entry);
  const { actionMessage, metaMessage, latestUsageMessage, usage, responseDurationMs, responseOutputTokens } = summary;
  const modelSource = metaMessage?.modelId ? metaMessage : latestUsageMessage;
  const modelId = modelSource?.modelId;
  const responseModelId = modelSource?.responseModelId;
  const hasFinalReply = !isActive && !summary.hasError && summary.hasContent;
  const complete = hasFinalReply && Boolean(actionMessage);
  const replyTimestamp = actionMessage?.createdAt ?? summary.responses.at(-1)?.message.createdAt;
  // A live reply is joined only on menu/copy demand. Finished reply plugins
  // still receive exactly the text that the completed turn's Copy action uses.
  const content = useMemo(
    () => hasFinalReply ? getAssistantTurnContent(entry) : "",
    [hasFinalReply, entry],
  );
  const slotReply = useMemo(() => complete && actionMessage
    ? slotMessage("assistant", { ...actionMessage, content }) : undefined,
  [complete, actionMessage, content]);
  const streaming = isActive && summary.streaming;
  const groupSenderMessage = useMemo(() => groupTurnSender(entry.parts), [entry.parts]);
  const [retainCount, setRetainCount] = useState(0);
  const retainTurn = useCallback(() => {
    setRetainCount((count) => count + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      setRetainCount((count) => Math.max(0, count - 1));
    };
  }, []);
  const retained = retainCount > 0;
  const turnRetention = useMemo<TurnRetentionApi>(
    () => ({ retain: retainTurn, retained }),
    [retainTurn, retained],
  );
  const selectCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { selectCleanupRef.current?.(); }, []);
  const selectFullTurnText = useCallback((element: HTMLElement | null) => {
    selectCleanupRef.current?.();
    const release = retainTurn();
    let frame1 = 0;
    let frame2 = 0;
    const cleanup = () => {
      cancelAnimationFrame(frame1);
      cancelAnimationFrame(frame2);
      release();
      if (selectCleanupRef.current === cleanup) selectCleanupRef.current = null;
    };
    selectCleanupRef.current = cleanup;
    // Let React mount any offscreen Markdown chunks before selectText runs
    // `range.selectNodeContents(body)`, then release once the live selection
    // owns those chunks natively.
    selectText(element);
    frame1 = requestAnimationFrame(() => {
      frame2 = requestAnimationFrame(cleanup);
    });
  }, [retainTurn, selectText]);
  /*
    The turn owns the menu for its whole subtree, the answer rows it renders
    included: Regenerate and Branch act on the turn's answer message, so a menu
    owned by a single message part could not offer them honestly.
  */
  const onContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    openTranscriptMenu(event, {
      label: t("chat.messageMenu"),
      items: assistantTurnMenuItems({
        t,
        answer: hasFinalReply ? content : getAssistantTurnContent(entry),
        selectTarget:
          [
            ...event.currentTarget.querySelectorAll<HTMLElement>(
              ".message-bubble",
            ),
          ].at(-1) ?? null,
        complete: complete && Boolean(actionMessage) && canEditMessages,
        actions: { copyText, selectText: selectFullTurnText },
        onRegenerate: () => {
          if (actionMessage) void retryAssistantMessage(actionMessage.id);
        },
        onBranch: () => {
          if (actionMessage) void forkAssistantMessage(actionMessage.id);
        },
      }),
      groupMemoryText: complete ? groupSenderMessage?.content : undefined,
      quoteText: hasFinalReply ? content : undefined,
    });
  };

  const toolsRef = useRef(summary.tools);
  const tools = reuseReferences(toolsRef.current, summary.tools);
  toolsRef.current = tools;
  const actions = useSlotEntries("assistantAction");
  const searchTarget = useContext(TranscriptSearchContext);
  const searchMatchesTurn = useMemo(
    () => Boolean(searchTarget && turnContainsMessage(entry, searchTarget.messageId)),
    [entry, searchTarget],
  );
  const hasFooterChrome = Boolean(
    groupSenderMessage?.routeMeta?.citations?.length ||
    hasFinalReply ||
    (!isActive && metaMessage) ||
    slotReply,
  );
  const footerRecyclable =
    hasFooterChrome &&
    !isActive &&
    !delegationsLive &&
    !streaming &&
    retainCount === 0 &&
    !searchMatchesTurn &&
    !actions.length;
  const { ref: footerRef, snapshot: footerSnapshot } = useTranscriptTurnWindow<HTMLDivElement>(
    entry.parts,
    footerRecyclable,
    "",
  );
  const { ref: actionsRef, snapshot } = useTranscriptContentWindow<HTMLDivElement>(
    entry.parts, hasFinalReply && !actions.length && !footerSnapshot, null,
  );
  return (
    <div
      className={`message-row assistant assistant-turn${streaming ? " streaming" : ""}`}
      data-minimap-id={entry.anchorId}
      data-row-role="assistant"
      onContextMenu={onContextMenu}
      role="article"
      aria-label={t("chat.assistantMessage")}
    >
      <TurnRetentionContext.Provider value={turnRetention}>
        <div className="message-col">
          {groupSenderMessage ? (
            <GroupMessageIdentityHeader message={groupSenderMessage} />
          ) : null}
          {groupSenderMessage?.status === "streaming" && !summary.hasContent && !groupSenderMessage.thinking ? (
            <div className="group-msg-thinking">
              <span className="group-speaking-dot" />
              <span>{t("groupChat.header.runningStatus")}</span>
            </div>
          ) : null}
          {groupSenderMessage?.routeMeta?.failure ? (
            <div className="group-msg-failure" role="alert">{t(`groupChat.failures.${groupSenderMessage.routeMeta.failure}`)}</div>
          ) : (
            <AssistantTurnBody
              entry={entry}
              isActive={isActive}
              delegationsLive={delegationsLive}
              runtimeActivity={runtimeActivity}
            />
          )}
          {hasFooterChrome ? (
            <div
              ref={footerRef}
              className={footerSnapshot ? "assistant-turn-footer-placeholder" : "assistant-turn-footer"}
              style={footerSnapshot ? { height: footerSnapshot.height, overflow: "clip" } : undefined}
            >
              {footerSnapshot ? null : (
                <>
                  {groupSenderMessage?.routeMeta?.citations?.length ? (
                    <GroupMessageCitations citations={groupSenderMessage.routeMeta.citations} />
                  ) : null}
                  {/* Mounted with the reply slots, so a streaming turn never grows it;
                      plugin entry extras stay beneath it. */}
                  {hasFinalReply ? <TurnChangesCard tools={tools} /> : null}
                  {!isActive && metaMessage ? (
                    <MessageMeta
                      modelId={modelId}
                      responseModelId={responseModelId}
                      usage={usage}
                      responseDurationMs={responseDurationMs}
                      responseOutputTokens={responseOutputTokens}
                      responseOutputEstimated={summary.responseOutputEstimated}
                    />
                  ) : null}
                  {hasFinalReply ? (
                    snapshot ? <div ref={actionsRef} className="message-actions-placeholder" style={{ height: snapshot.height }} /> :
                    <div ref={actionsRef} className="message-actions">
                      {replyTimestamp ? <MessageTimestamp createdAt={replyTimestamp} /> : null}
                      {slotReply ? <ActionSlotSide slot="assistantAction" side="left" message={slotReply} /> : null}
                      <CopyButton text={content} label={t("chat.copy")} />
                      {actionMessage && canEditMessages ? <TooltipButton
                        className="copy-btn icon"
                        tooltip={t("chat.forkResponse")}
                        ariaLabel={t("chat.forkResponse")}
                        onClick={() => void forkAssistantMessage(actionMessage.id)}
                      >
                        <IconBranch size={13} />
                      </TooltipButton> : null}
                      {actionMessage && canEditMessages ? <TooltipButton
                        className="copy-btn icon"
                        tooltip={t("chat.retry")}
                        ariaLabel={t("chat.retry")}
                        onClick={() => void retryAssistantMessage(actionMessage.id)}
                      >
                        <IconReview size={13} />
                      </TooltipButton> : null}
                      {slotReply ? <ActionSlotSide slot="assistantAction" side="right" message={slotReply} /> : null}
                    </div>
                  ) : null}
                  {slotReply ? <EntryExtraStack message={slotReply} /> : null}
                </>
              )}
            </div>
          ) : null}
        </div>
      </TurnRetentionContext.Provider>
    </div>
  );
}, assistantTurnPropsEqual);

/**
 * The transcript trace of one compaction, matching Codex's `ContextCompaction`
 * turn item: a divider that says the earlier turns above it are now a summary.
 * It carries no actions — nothing about a persisted checkpoint is undoable.
 */
export function CompactionRow({ mark }: { mark: ContextCompactionMark & { summary?: string } }) {
  const { t } = useTranslation();
  return (
    <div className="transcript-compaction-row" role="separator">
      <span className="transcript-compaction-label">
        {t("chat.compactionRow", { times: mark.generation })}
      </span>
      <span className="transcript-compaction-detail" title={mark.summarized && !mark.fallback && mark.summary?.trim() ? mark.summary : undefined}>
        {mark.fallback
          ? t("chat.compactionRowSummaryFailed")
          : mark.summarized
            ? t("chat.compactionRowSummary", {
                tokens: formatCompactTokenCount(mark.summaryTokens),
              })
            : t("chat.compactionRowNoSummary")}
      </span>
    </div>
  );
}
