import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const {
  formatGeneratedAudioBytes,
  generatedAudioDownloadName,
  generatedAudioMediaKind,
  isTrustedGeneratedMediaUrl,
  parseGeneratedAudioPayload,
} = await import("../src/features/chat/transcript/generated-audio.ts");
const { getAssistantTurnSummary } = await import("../src/lib/transcript-summary.ts");
const { getToolSummary } = await import("../src/lib/tool-display.ts");
const { toolResultChips } = await import("../src/lib/tool-presentation.ts");
const { starAiEn, starAiTw, starAiZh } = await import("../src/locales/star-ai.ts");

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("isTrustedGeneratedMediaUrl only accepts pi-media://scratch paths", () => {
  assert.equal(
    isTrustedGeneratedMediaUrl("pi-media://scratch/sess-1/generated-audio-1.mp3"),
    true,
  );
  assert.equal(
    isTrustedGeneratedMediaUrl("pi-media://scratch/sess-1/samples/%E6%A0%B7%E9%9F%B3%2001.wav"),
    true,
  );
  assert.equal(
    isTrustedGeneratedMediaUrl("pi-media://scratch/sess-1/audio-sync.mp4"),
    true,
  );

  const rejected = [
    "",
    "   ",
    null,
    undefined,
    42,
    "https://example.com/audio.mp3",
    "http://localhost:8080/audio.mp3",
    "file:///tmp/audio.mp3",
    "data:audio/mpeg;base64,AAAA",
    "blob:https://example.com/123",
    "javascript:alert(1)",
    "pi-media://employee-avatar/starai-v1-linche-designer.webp",
    "pi-media://other/sess-1/audio.mp3",
    "pi-media://scratch/",
    "pi-media://scratch/sess-1/../secret.mp3",
    "pi-media://scratch/sess-1/%2e%2e/secret.mp3",
    "pi-media://scratch/sess-1/./audio.mp3",
    "pi-media://scratch/sess-1/a%2fb.mp3",
    "pi-media://scratch/sess-1/a%5cb.mp3",
    "pi-media://scratch/sess-1/audio.mp3?download=1",
    "pi-media://scratch/sess-1/audio.mp3#t=5",
    "pi-media://user:pass@scratch/sess-1/audio.mp3",
  ];
  for (const candidate of rejected) {
    assert.equal(isTrustedGeneratedMediaUrl(candidate), false, `expected rejected: ${String(candidate)}`);
  }
});

test("parseGeneratedAudioPayload parses generated-audio, audio-preview, video/mp4 sync, and strips untrusted URLs", () => {
  const generated = parseGeneratedAudioPayload({
    kind: "generated-audio",
    model: "starai-music",
    taskId: "task_123",
    files: [
      {
        path: "/tmp/scratch/sess-1/track-1.mp3",
        url: "pi-media://scratch/sess-1/track-1.mp3",
        mimeType: "audio/mpeg",
        bytes: 1_572_864,
      },
      {
        path: "/tmp/scratch/sess-1/sync-clip.mp4",
        url: "pi-media://scratch/sess-1/sync-clip.mp4",
        mimeType: "video/mp4",
        bytes: 4_194_304,
      },
      {
        path: "/tmp/scratch/sess-1/untrusted.wav",
        url: "https://evil.example/untrusted.wav",
        mimeType: "audio/wav",
        bytes: 65_536,
      },
    ],
  });

  assert.ok(generated && generated.kind === "generated-audio");
  assert.equal(generated.model, "starai-music");
  assert.equal(generated.taskId, "task_123");
  assert.equal(generated.files.length, 3);
  assert.equal(generated.files[0].mediaKind, "audio");
  assert.equal(generated.files[0].trustedUrl, "pi-media://scratch/sess-1/track-1.mp3");
  assert.equal(generated.files[0].downloadName, "track-1.mp3");
  assert.equal(generated.files[1].mediaKind, "video");
  assert.equal(generated.files[1].trustedUrl, "pi-media://scratch/sess-1/sync-clip.mp4");
  assert.equal(generated.files[1].downloadName, "sync-clip.mp4");
  assert.equal(generated.files[2].mediaKind, "audio");
  assert.equal(generated.files[2].trustedUrl, undefined);
  assert.equal(generated.files[2].path, "/tmp/scratch/sess-1/untrusted.wav");

  const preview = parseGeneratedAudioPayload({
    kind: "audio-preview",
    files: [
      {
        path: "/tmp/scratch/sess-1/official-sample",
        url: "pi-media://scratch/sess-1/official-sample.wav",
        mimeType: "audio/wav",
        bytes: 1024,
      },
    ],
  });
  assert.ok(preview && preview.kind === "audio-preview");
  assert.equal(preview.files.length, 1);
  assert.equal(preview.files[0].downloadName, "audio-preview.wav");

  const error = parseGeneratedAudioPayload({
    kind: "audio-generation-error",
    errorCode: "STARAI_LOGIN_REQUIRED",
    message: "Sign in required",
  });
  assert.deepEqual(error, {
    kind: "audio-generation-error",
    errorCode: "STARAI_LOGIN_REQUIRED",
    message: "Sign in required",
  });

  assert.equal(parseGeneratedAudioPayload({ kind: "generated-audio", files: [] }), null);
  assert.equal(parseGeneratedAudioPayload({ kind: "generated-video", result: {} }), null);
  assert.equal(generatedAudioMediaKind(undefined, "/tmp/out.mp4"), "video");
  assert.equal(generatedAudioMediaKind("audio/mpeg", "/tmp/out.bin"), "audio");
  assert.equal(generatedAudioDownloadName(undefined, "audio/flac", 1), "generated-audio-2.flac");
  assert.equal(formatGeneratedAudioBytes(512), "512 B");
  assert.equal(formatGeneratedAudioBytes(1536), "1.5 KB");
  assert.equal(formatGeneratedAudioBytes(2 * 1024 * 1024), "2.0 MB");
  assert.equal(formatGeneratedAudioBytes(0), null);
});

test("repeated audio errors collapse per turn without losing files or tool details", async () => {
  const { visibleAudioResults } = await import("../src/features/chat/transcript/generated-audio.ts");
  const failure = { kind: "audio-generation-error", errorCode: "INVALID_ARGUMENT", message: "Use one audio operation at a time." };
  const row = (id, details) => ({ id, toolName: "GenerateAudio", toolArgs: { listModels: true }, toolResult: { details } });
  const failures = Array.from({ length: 12 }, (_, i) => row(String(i), failure));
  const login = row("login", { ...failure, errorCode: "STARAI_LOGIN_REQUIRED" });
  const result = { kind: "generated-audio", files: [{ path: "/tmp/a.mp3" }] };
  const files = [row("a", result), row("b", result)];
  const rows = [...failures, login, ...files];
  assert.deepEqual(visibleAudioResults(rows), [failures[0], login, ...files]);
  assert.equal(rows.length, 15);
  assert.deepEqual(visibleAudioResults([failures[1]]), [failures[1]]);
  assert.deepEqual(visibleAudioResults([...failures, row("ok", { kind: "audio-models" })]), []);
  for (const locale of [starAiEn, starAiZh, starAiTw]) assert.ok(locale.audioInvalidArguments);
});

test("transcript summary, tool summary, and result chips support GenerateAudio", () => {
  const audioTool = {
    id: "tool-audio-1",
    role: "tool",
    content: "",
    createdAt: "2026-12-17T00:00:00.000Z",
    toolName: "GenerateAudio",
    toolArgs: { prompt: "Welcome to StarAI" },
    toolResult: {
      details: {
        kind: "generated-audio",
        model: "starai-doubao-seed-audio-1-5",
        taskId: "t1",
        files: [
          {
            path: "/tmp/scratch/s/a.mp3",
            url: "pi-media://scratch/s/a.mp3",
            mimeType: "audio/mpeg",
            bytes: 2048,
          },
          {
            path: "/tmp/scratch/s/b.mp4",
            url: "pi-media://scratch/s/b.mp4",
            mimeType: "video/mp4",
            bytes: 4096,
          },
        ],
      },
    },
    toolStatus: "success",
  };
  const turn = {
    kind: "assistant-turn",
    id: "turn-audio",
    parts: [{ kind: "activity", items: [{ kind: "tool", message: audioTool }] }],
  };
  const summary = getAssistantTurnSummary(turn);
  assert.deepEqual(summary.generatedAudios, [audioTool]);
  assert.deepEqual(summary.generatedVideos, []);
  assert.deepEqual(summary.generatedImages, []);

  assert.equal(getToolSummary("GenerateAudio", { prompt: "Lo-fi rain loop" }), "Lo-fi rain loop");
  assert.deepEqual(toolResultChips(audioTool), [
    { role: "files", count: 2 },
    { role: "size", text: "6.0 KB" },
  ]);
});

test("GeneratedAudios renderer enforces native controls, preload=none, no autoplay, trusted URLs, and shared UI primitives", async () => {
  const [component, turnBody, toolRow, css] = await Promise.all([
    read("../src/features/chat/transcript/GeneratedAudios.tsx"),
    read("../src/features/chat/transcript/AssistantTurnBody.tsx"),
    read("../src/features/chat/transcript/ToolRow.tsx"),
    read("../src/styles/generated-images.css"),
  ]);

  assert.match(component, /<audio[\s\S]*?src=\{file\.trustedUrl\}[\s\S]*?controls[\s\S]*?preload="none"/);
  assert.match(component, /<video[\s\S]*?src=\{file\.trustedUrl\}[\s\S]*?controls[\s\S]*?playsInline[\s\S]*?preload="none"/);
  assert.doesNotMatch(component, /autoPlay|autoplay/i);
  assert.match(component, /import \{ Button, TooltipButton \} from "\.\.\/\.\.\/\.\.\/components\/ui"/);
  assert.doesNotMatch(component, /className="btn-|className="badge-/);
  assert.match(component, /useOpenChatFileRef/);
  assert.match(component, /useRevealChatFileRef/);
  assert.match(component, /useChatNativeFilesAllowed/);
  assert.match(component, /download=\{file\.downloadName\}/);

  assert.match(turnBody, /import \{ GeneratedAudios \} from "\.\/GeneratedAudios"/);
  assert.match(turnBody, /message\.toolName === "GenerateAudio"/);
  assert.match(turnBody, /\{generatedAudios\}/);

  assert.match(toolRow, /import \{ GeneratedAudios \} from "\.\/GeneratedAudios"/);
  assert.match(toolRow, /\{!imagesInTurn && <GeneratedAudios message=\{message\} \/>\}/);

  assert.match(css, /\.generated-audios\b/);
  assert.match(css, /\.generated-audio-card\b/);
  assert.match(css, /\.generated-audio-player\b/);

  for (const key of [
    "audioModel",
    "generatedAudio",
    "audioPreview",
    "downloadGeneratedAudio",
    "generatedAudioVideo",
    "downloadGeneratedAudioVideo",
    "audioGenerationFailed",
    "audioSignInHint",
    "audioPreviewUnavailable",
  ]) {
    assert.ok(typeof starAiEn[key] === "string" && starAiEn[key].length > 0, `missing en.${key}`);
    assert.ok(typeof starAiZh[key] === "string" && starAiZh[key].length > 0, `missing zh.${key}`);
    assert.ok(typeof starAiTw[key] === "string" && starAiTw[key].length > 0, `missing tw.${key}`);
  }
});
