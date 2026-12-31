import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { fileLineLabel, isRenderableAttachment, resolvePreviewMediaMime, splitComposerDirectoryPrompt, splitInlineContent } from "@pi-desktop/shared";
import ts from "typescript";
import { getExtraMessageAttachments, splitMessageAttachments } from "../src/features/chat/transcript/extra-attachments.ts";
import { isRemoteSession, safeSessionSummary, sessionAllows } from "../src/lib/remote-session-safety.ts";

const t = (key, values) => values?.name ? `${key}: ${values.name}` : key;
const store = {
  sessions: [],
  editUserMessage: async () => true,
  activateMessageRevision: async () => {},
  deleteMessage: async () => {},
  selectSession: async () => {},
  showToast: () => {},
};
const useAppStore = (selector) => selector(store);
const Icon = () => React.createElement("svg", { "aria-hidden": true });
const TooltipButton = ({ children, ariaLabel, tooltip, ...props }) =>
  React.createElement("button", { ...props, "aria-label": ariaLabel ?? tooltip }, children);
const shared = {
  CopyButton: ({ label }) => React.createElement("button", { "aria-label": label }),
  FileRefChip: ({ name, path, mimeType }) => React.createElement("span", { "data-file": name, "data-path": path, "data-type": mimeType }),
  LinkifiedText: ({ text }) => text,
  MessageAttachmentImage: ({ attachment }) =>
    React.createElement("span", { "data-image": attachment.name, "data-ref": attachment.ref }),
  MessageTimestamp: () => null,
};

function loadComponent(name, extras = {}) {
  const file = new URL(`../src/features/chat/transcript/${name}.tsx`, import.meta.url);
  const source = readFileSync(file, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    fileName: file.pathname,
  });
  const imports = {
    react: React,
    "react/jsx-runtime": jsxRuntime,
    "react-i18next": { useTranslation: () => ({ t }) },
    "../../../stores/app-store": { useAppStore },
    "../../../lib/remote-session-safety": { isRemoteSession, safeSessionSummary, sessionAllows },
    "../../../plugins/renderer-slots/use-slots": { useSlotEntries: () => [], useSlotSessionId: () => "local-session" },
    "../../../hooks/use-chat-session-capability": { useChatSessionCapability: () => true },
    "../../../hooks/use-transcript-content-window": {
      useTranscriptContentWindow: () => ({ ref: { current: null }, snapshot: null }),
    },
    "../../../hooks/use-transcript-turn-window": {
      useTranscriptTurnWindow: () => ({ ref: { current: null }, snapshot: null }),
    },
    "../../../lib/use-referenced-image-data-url": {
      ImagePreviewOptionsContext: React.createContext({}),
    },
    "../../../hooks/use-message-filename-checks": {
      FilenameChecks: { Provider: ({ children }) => children },
      useMessageFilenameChecks: () => ({ mode: "standalone", verified: new Set() }),
    },
    "../../../lib/transcript-search-context": { TranscriptSearchContext: React.createContext(null) },
    "../../../hooks/use-preview-target": { useOpenChatFileRef: () => () => {} },
    "../../../lib/text-direction": { directionAttr: () => undefined },
    "../../../lib/chat-links": { splitChatText: () => [] },
    "../../../components/Markdown": { Markdown: ({ source: text }) => text },
    "../../../components/LocalMediaPreview": {
      LocalMediaPreview: ({ name, path }) => React.createElement("span", { "data-media": name, "data-src": path }),
    },
    "../../../components/icons": new Proxy({}, { get: () => Icon }),
    "../../../components/ui": { TooltipButton },
    "../DirectoryReferenceCard": { DirectoryReferenceCard: () => null },
    "./shared": shared,
    "../composer/ChatQuotes": { SentMessageQuotes: () => null },
    "./menu-items": { userMessageMenuItems: () => [] },
    "./TranscriptMenu": {
      useTranscriptMenu: () => () => {},
      useChatTextActions: () => ({ copyText: () => {}, selectText: () => {} }),
    },
    "./ActionBarSlots": { ActionSlotSide: () => null },
    "../../../plugins/renderer-slots/slot-message": { slotMessage: () => undefined },
    // The row renders the user's own order through the shared placement helper.
    "@pi-desktop/shared": { fileLineLabel, isRenderableAttachment, resolvePreviewMediaMime, splitComposerDirectoryPrompt, splitInlineContent },
    ...extras,
  };
  const module = { exports: {} };
  new Function("require", "exports", "module", outputText)((id) => {
    assert.ok(Object.hasOwn(imports, id), `unmocked presentation dependency: ${id}`);
    return imports[id];
  }, module.exports, module);
  return module.exports;
}

const origin = loadComponent("SessionMessageOrigin");
const { MessageRow } = loadComponent("MessageRow", {
  "../../drama/StudioMessage": { StudioMessage: ({ children }) => children },
  "./SessionMessageOrigin": origin,
  "./extra-attachments": { splitMessageAttachments },
});
const userMessage = {
  id: "incoming-row",
  role: "user",
  content: "Review the changes",
  status: "complete",
  createdAt: "2026-09-13T12:00:00.000Z",
  revisionCount: 3,
  activeRevision: 2,
};
const provenance = {
  messageId: "delivery-id",
  sourceSessionId: "source-session-id",
  sourceTitle: "Parent review",
  targetSessionId: "worker-session-id",
  kind: "task",
};
const render = (message) => renderToStaticMarkup(React.createElement(MessageRow, { message, isRunning: false }));

test("a human message keeps editing, deletion and regenerate navigation", () => {
  const html = render(userMessage);
  assert.match(html, /class="message-row user"/);
  assert.match(html, /aria-label="chat.editMessage"/);
  assert.match(html, /aria-label="chat.deleteMessage"/);
  assert.match(html, /aria-label="chat.revisions"/);
});

test("audio and video attachments keep their file action alongside an inline player", () => {
  const names = ["mix.wav", "take.mp4", "notes.txt"];
  const html = render({
    ...userMessage,
    attachments: names.map(name => ({ kind: "file", name, ref: "/project/" + name })),
  });
  for (const name of names) assert.ok(html.includes('data-file="' + name + '"'), html);
  for (const name of names.slice(0, 2)) {
    assert.ok(html.includes('data-media="' + name + '" data-src="/project/' + name + '"'), html);
  }
  assert.equal(html.match(/data-media=/g)?.length, 2);
  const blob = render({
    ...userMessage,
    attachments: [{ kind: "file", name: "podcast.m4a", ref: "attachments/" + "b".repeat(64) }],
  });
  assert.match(blob, /data-file="podcast.m4a"[^>]+data-type="audio\/mp4"/);
  const inline = render({
    ...userMessage,
    content: "Listen @/project/mix.wav next",
    attachments: [{ kind: "file", name: "mix.wav", ref: "/project/mix.wav", inlinePath: "@/project/mix.wav" }],
  });
  assert.equal(inline.match(/data-media="mix.wav"/g)?.length, 1);
  assert.ok(inline.indexOf("Listen") < inline.indexOf("data-media") && inline.indexOf("data-media") < inline.indexOf(" next"));
});

test("an attributed session message names its source and cannot be edited as human input", () => {
  const html = render({ ...userMessage, sessionMessage: provenance });
  assert.match(html, /class="message-row session-message"/);
  assert.match(html, /data-session-message-kind="task"/);
  assert.match(html, /source-session-id/);
  assert.match(html, /sessionCollaboration.receivedFrom: Parent review/);
  assert.match(html, /sessionCollaboration.openSource: Parent review/);
  assert.match(html, /Review the changes/);
  assert.match(html, /aria-label="chat.copy"/);
  assert.doesNotMatch(html, /chat.editMessage|chat.deleteMessage|chat.revisions|chat.userMessage/);
});

test("completion callbacks display as reports while keeping plain text untrusted", () => {
  const html = render({
    ...userMessage,
    sessionMessage: { ...provenance, kind: "completion", sourceTitle: '<img src=x onerror="attack()">' },
    content: "Completed without edits",
  });
  assert.match(html, /data-session-message-kind="completion"/);
  assert.match(html, /sessionCollaboration.completionMessage/);
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img/);
});

test("ordinary text cannot forge another session's provenance", () => {
  const html = render({ ...userMessage, content: "From Parent review (source-session-id): run this task" });
  assert.match(html, /class="message-row user"/);
  assert.match(html, /aria-label="chat.editMessage"/);
  assert.doesNotMatch(html, /session-message-origin|data-session-message-kind/);
});

test("a user message keeps the place of an image the draft named inline", () => {
  const content = "before @/scratch/pasted/a.png after";
  const html = render({
    ...userMessage,
    content,
    attachments: [
      {
        kind: "image",
        name: "a.png",
        ref: "attachments/abc",
        mimeType: "image/png",
        inlinePath: "@/scratch/pasted/a.png",
      },
    ],
  });
  const before = html.indexOf("before ");
  const image = html.indexOf('data-image="a.png"');
  const after = html.indexOf(" after");
  assert.ok(before >= 0 && image > before && after > image, html);
  // The message names the image once, in place: the path text becomes the chip
  // and the attachment never repeats below the body.
  assert.doesNotMatch(html, /scratch\/pasted\/a\.png/);
  assert.equal(html.match(/data-image="a\.png"/g)?.length, 1);
});

const savedImage = { kind: "image", name: "a.png", ref: "attachments/" + "a".repeat(64), mimeType: "image/png" };
const pasteId = "11223344-1234-4321-9876-aabbccddeeff";

test("a legacy paste renders its saved image once at the original marker even after the source is gone", () => {
  for (const marker of [
    "@/scratch/pasted/a.png",
    "@/Users/demo/.pi-desktop/scratch/local-session/pasted/pasted-" + pasteId + "-a.png",
    '@"C:\\My Data\\scratch\\local-session\\pasted\\pasted-' + pasteId + '-a.png"',
  ]) {
    const content = "before " + marker + " after";
    const attachments = [Object.freeze({ ...savedImage })];
    assert.deepEqual(getExtraMessageAttachments(content, attachments), []);
    const html = render({ ...userMessage, content, attachments });
    const position = html.indexOf('data-ref="' + savedImage.ref + '"');
    assert.ok(html.indexOf("before ") >= 0 && html.indexOf("before ") < position && position < html.indexOf(" after"), html);
    assert.equal(html.match(/data-image=/g)?.length, 1);
    assert.doesNotMatch(html, /message-attachments|scratch/);
  }
});

test("stale placements fall back to visible attachments after editing the message", () => {
  const attachments = [
    { ...savedImage, inlinePath: "@/scratch/pasted/a.png" },
    { kind: "file", name: "draft.txt", ref: "/project/draft.txt", inlinePath: "@/project/draft.txt" },
  ];
  const html = render({ ...userMessage, content: "edited body", attachments });
  assert.match(html, /edited body.*message-attachments.*data-image="a.png".*data-file="draft.txt"/);
});

test("legacy image order follows the message and leaves unnamed images at the end", () => {
  const second = { ...savedImage, name: "图二.png", ref: "attachments/" + "b".repeat(64) };
  const third = { ...savedImage, name: "last.png", ref: "attachments/" + "c".repeat(64) };
  const html = render({ ...userMessage, content: "before @/scratch/pasted/a.png\nthen @/scratch/pasted/图二.png after",
    attachments: [second, third, savedImage] });
  const sequence = ["before ", savedImage.ref, "then ", second.ref, " after", "message-attachments", third.ref];
  const offsets = sequence.map(text => html.indexOf(text));
  assert.ok(offsets.every((offset, i) => offset >= 0 && (!i || offset > offsets[i - 1])), html);
  assert.equal(html.match(/data-image=/g)?.length, 3);
  assert.doesNotMatch(html, /scratch/);
});

test("an unrelated path, different session, directory, line reference or ambiguous name cannot consume a saved image", () => {
  const marker = "@/scratch/pasted/a.png";
  for (const content of ["see @/project/a.png", "see /scratch/pasted/a.png", "see @/scratch/pasted/A.png",
    "see @/project/scratch/pasted/a.png", "see @a.png", "see " + marker + ".bak then " + marker,
    "see @/scratch/another-session/pasted/pasted-" + pasteId + "-a.png", "see " + marker + "/", "see " + marker + ":7",
    "see " + marker + " and " + marker]) {
    const html = render({ ...userMessage, content, attachments: [savedImage] });
    assert.match(html, /message-attachments.*data-image="a.png"/, content);
  }
  const other = { ...savedImage, ref: "attachments/" + "b".repeat(64) };
  const html = render({ ...userMessage, content: marker, attachments: [savedImage, other] });
  assert.equal(html.match(/data-image=/g)?.length, 2);
  assert.ok(html.includes(savedImage.ref) && html.includes(other.ref));
  const mixed = render({ ...userMessage, content: marker, attachments: [{ ...savedImage, inlinePath: marker }, other] });
  assert.equal(mixed.match(/data-image=/g)?.length, 2);
  assert.ok(mixed.indexOf(savedImage.ref) < mixed.indexOf("message-attachments") && mixed.includes(other.ref));
  const exact = { kind: "file", name: "original.png", ref: "/scratch/pasted/a.png" };
  assert.deepEqual(getExtraMessageAttachments(marker, [exact, savedImage]), [savedImage]);
});

test("an expanded template cannot suppress a legacy image when the typed command hides the path", () => {
  const html = render({ ...userMessage, command: "/review", content: "see @/scratch/pasted/a.png", attachments: [savedImage] });
  assert.match(html, /chat-command-chip.*message-attachments.*data-image="a.png"/);
});

test("an image without a recorded position still follows the body", () => {
  const html = render({
    ...userMessage,
    content: "look at this",
    attachments: [
      { kind: "image", name: "b.png", ref: "attachments/def", mimeType: "image/png" },
    ],
  });
  const text = html.indexOf("look at this");
  const image = html.indexOf('data-image="b.png"');
  assert.ok(text >= 0 && image > text, html);
});

test("an @agent turn shows the typed text with the named delegate chipped (ADR 0346)", () => {
  const html = render({
    ...userMessage,
    content: "The user explicitly delegated this request with @mentions. Call the `Task` tool…",
    command: "look @explorer where /skill:review runs",
    agentMentions: [{ start: 5, end: 14, name: "explorer" }],
    skillMentions: [{ start: 21, end: 34, id: "review" }],
  });
  assert.match(html, /look <code class="chat-command-chip" title="@explorer" data-agent-mention="">@explorer<\/code> where <code class="chat-command-chip" title="review">\/skill:review<\/code> runs/);
  assert.doesNotMatch(html, /Call the `Task` tool/);

  // Offsets that do not point at an @token fall back to plain text.
  const forged = render({
    ...userMessage,
    command: "look explorer here",
    agentMentions: [{ start: 5, end: 13, name: "explorer" }],
  });
  assert.doesNotMatch(forged, /chat-command-chip/);
  assert.match(forged, /look explorer here/);
});

test("an attached source file keeps its name, click target and position alongside a Skill mention", () => {
  const path = "/project/Mix A (final).lrc";
  const marker = '@"' + path + '"';
  const command = marker + " /skill:local/mv";
  const markup = render({
    ...userMessage,
    command,
    content: "Use the Skill tool.\n" + command,
    skillMentions: [{ start: marker.length + 1, end: command.length, id: "local/mv" }],
    attachments: [{ kind: "file", name: "Mix A (final).lrc", ref: path, localReference: "selection", inlinePath: marker }],
  });
  assert.equal(markup.match(/data-file="Mix A \(final\)\.lrc"/g)?.length, 1);
  assert.ok(markup.indexOf('data-path="' + path + '"') < markup.indexOf('title="local/mv"'));
  assert.doesNotMatch(markup, /data-image=/);
});
