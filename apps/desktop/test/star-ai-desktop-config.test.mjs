import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  defaultThinkingLevelForProvider,
  parseVideoGenerationInput,
  resolveStarAiGroupService,
  sortStarAiModels,
} from "@pi-desktop/shared";
import { StarAiSession } from "../electron/main/star-ai-session.ts";
import {
  composerModelsForProvider,
  isStarAiRecommendedModel,
} from "../src/lib/composer-models.ts";
import { composerModelSections } from "../src/features/chat/composer/model-sections.ts";
import { starAiDraft } from "../src/components/settings/star-ai-selection.ts";
import { readComposerModule } from "./helpers/source-contracts.mjs";
import { loadStyles } from "./helpers/styles.mjs";

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

test("StarAiSession.directory resolves relay capability overrides with exact precedence and sanitizes bounds", async () => {
  const capturedChatHeaders = [];
  const fetchImpl = async (url, init = {}) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/api/user/auth/refresh") {
      return jsonResponse({
        success: true,
        data: {
          access_token: "tok-1",
          access_expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: 7, username: "alice" },
          session: { sid: "sid-1" },
        },
      });
    }
    if (pathname === "/api/user/desktop/bootstrap") return Response.json({ error: { type: "invalid_request_error", message: `Invalid URL (GET ${pathname})` } }, { status: 404 });
    if (pathname === "/api/user/self/groups") {
      return jsonResponse({
        success: true,
        data: {
          "企业高速": { desc: "Enterprise Gemini", ratio: 1 },
          "claude-custom": { desc: "Claude custom", ratio: 1.5 },
        },
        studio_video_models: [{
          model: "future-video", min_seconds: 2, max_seconds: 45, default_seconds: 5,
          min_images: 0, max_images: 50, max_videos: 10, max_audio: 10,
          resolutions: ["720p"], ratios: ["16:9"], billing_mode: "per-second", prices: { "720p": 0.3 },
        }],
        starai_config: {
          service_overrides: {
            gemini: { context_window: 1_000_000, max_tokens: 32_000, default_thinking_level: "high" },
          },
          group_overrides: {
            "企业高速": { service: "gemini", default_thinking_level: "medium" },
            "claude-custom": { service: "claude" },
          },
          model_overrides: {
            "gemini-4-neon": { max_tokens: 64_000, supports_documents: true },
            "text-only-chat": { thinking_levels: [], supports_images: false },
            "custom-media-model": { chat_eligible: false },
            "forced-chat-model": { chat_eligible: true },
            "invalid-bounds": { context_window: 50, max_tokens: 99_999_999 },
          },
          group_model_overrides: {
            "企业高速": {
              "gemini-4-neon": { context_window: 2_000_000 },
            },
          },
          recommended_models: [
            { group: "企业高速", model: "gemini-4-neon" },
            { model: "text-only-chat" },
            { group: "claude-custom", model: "claude-opus-5-5" },
          ],
          default_selection: { group: "企业高速", model: "gemini-4-neon" },
          studio_defaults: {
            image_model: "gpt-image-2.6-flare",
            video_model: "minimax_h3_480p",
          },
        },
      });
    }
    if (pathname === "/api/pricing") {
      return jsonResponse({
        success: true,
        vendors: [{ id: 1, name: "Google" }, { id: 2, name: "Anthropic" }],
        data: [
          { model_name: "gemini-4-neon", enable_groups: ["企业高速"], vendor_id: 1 },
          { model_name: "text-only-chat", enable_groups: ["企业高速"], vendor_id: 1 },
          { model_name: "custom-media-model", enable_groups: ["企业高速"], vendor_id: 1 },
          { model_name: "forced-chat-model", enable_groups: ["企业高速"], vendor_id: 1, tags: "video" },
          { model_name: "invalid-bounds", enable_groups: ["企业高速"], vendor_id: 1 },
          { model_name: "claude-opus-5-5", enable_groups: ["claude-custom"], vendor_id: 2 },
        ],
      });
    }
    if (pathname === "/api/user/models") {
      const group = searchParams.get("group");
      if (group === "企业高速") {
        return jsonResponse({
          success: true,
          data: ["gemini-4-neon", "text-only-chat", "custom-media-model", "forced-chat-model", "invalid-bounds"],
        });
      }
      return jsonResponse({ success: true, data: ["claude-opus-5-5"] });
    }
    if (pathname === "/pg/chat/completions") {
      capturedChatHeaders.push(Object.fromEntries(new Headers(init.headers).entries()));
      return jsonResponse({ id: "cmpl-1", choices: [] });
    }
    throw new Error(`unexpected URL: ${url}`);
  };

  const sessionApi = new StarAiSession(fetchImpl, async () => true);
  const auth = await sessionApi.session();
  assert.ok(auth);

  const dir = await sessionApi.directory(auth);
  assert.equal(dir.videoModels[0].model, "future-video");
  assert.equal(dir.videoModels[0].prices["720p"], 0.3);
  assert.deepEqual(dir.defaultSelection, { group: "企业高速", model: "gemini-4-neon" });
  assert.deepEqual(dir.studioDefaults, { imageModel: "gpt-image-2.6-flare", videoModel: "minimax_h3_480p" });

  const enterprise = dir.groups.find((g) => g.id === "企业高速");
  assert.ok(enterprise);
  assert.equal(enterprise.service, "gemini");
  assert.equal(enterprise.defaultThinkingLevel, "medium");
  assert.deepEqual(enterprise.recommendedModels, ["gemini-4-neon", "text-only-chat"]);
  assert.ok(!enterprise.chatModels?.includes("custom-media-model"), "chat_eligible=false excludes model");
  assert.ok(enterprise.chatModels?.includes("forced-chat-model"), "chat_eligible=true overrides media tag");

  // Group+Model (2M) > Model (maxTokens 64k, docs true) > Group (defaultThinking medium) > Service (1M, 32k, high)
  assert.deepEqual(enterprise.modelOverrides?.["gemini-4-neon"], {
    contextWindow: 2_000_000,
    maxTokens: 64_000,
    defaultThinkingLevel: "medium",
    supportsDocuments: true,
  });
  assert.deepEqual(enterprise.modelOverrides?.["text-only-chat"], {
    contextWindow: 1_000_000,
    maxTokens: 32_000,
    thinkingLevels: [],
    defaultThinkingLevel: "medium",
    supportsImages: false,
  });
  // Out-of-bounds model overrides are dropped, falling back to service defaults.
  assert.deepEqual(enterprise.modelOverrides?.["invalid-bounds"], {
    contextWindow: 1_000_000,
    maxTokens: 32_000,
    defaultThinkingLevel: "medium",
  });

  // Service classification affects the catalog, not the chat client identity.
  const res = await sessionApi.submitChat(
    { accountId: 7, group: "claude-custom", model: "claude-opus-5-5" },
    { messages: [{ role: "user", content: "hi" }] },
    new AbortController().signal,
  );
  assert.equal(res.status, 200);
  assert.equal(capturedChatHeaders[0]["x-starai-client"], "starai-desktop");
  assert.equal(capturedChatHeaders[0]["x-app"], undefined);
});

test("recommended models pin to the top in configured priority order and expose flame helper", () => {
  const models = ["gpt-6.2-astra", "gpt-5.6-sol", "gemini-4-neon", "gpt-6.1-terra"];
  assert.deepEqual(
    sortStarAiModels(models, { recommendedModels: ["gpt-5.6-sol", "GPT-6.1-TERRA"] }),
    ["gpt-5.6-sol", "gpt-6.1-terra", "gemini-4-neon", "gpt-6.2-astra"],
  );

  const provider = {
    id: "starai-managed-gemini",
    defaultModelId: "gemini-3.5-flash-lite",
    models: [
      { id: "gemini-3.5-flash-lite", thinkingLevels: [] },
      { id: "gemini-4-neon", thinkingLevels: [] },
      { id: "gemini-4-carbon", thinkingLevels: [] },
    ],
    starAiGroup: {
      id: "gemini",
      service: "gemini",
      chatModels: ["gemini-3.5-flash-lite", "gemini-4-neon", "gemini-4-carbon"],
      recommendedModels: ["gemini-4-carbon"],
    },
  };
  const ordered = composerModelsForProvider(provider, undefined, null, false);
  assert.deepEqual(
    ordered.map((m) => m.modelId),
    ["gemini-4-carbon", "gemini-4-neon", "gemini-3.5-flash-lite"],
  );
  assert.equal(isStarAiRecommendedModel(provider, "gemini-4-carbon"), true);
  assert.equal(isStarAiRecommendedModel(provider, "gemini-4-neon"), false);
});

test("relay-pushed service and defaultThinkingLevel integrate with service routing and thinking defaults", () => {
  assert.equal(resolveStarAiGroupService({ id: "企业专线", service: "gemini" }), "gemini");
  assert.equal(
    defaultThinkingLevelForProvider({
      id: "starai-managed-custom",
      name: "企业专线",
      starAiGroup: { id: "企业专线", service: "domestic" },
    }),
    "max",
  );
  assert.equal(
    defaultThinkingLevelForProvider({
      id: "starai-managed-custom",
      name: "企业专线",
      starAiGroup: { id: "企业专线", service: "gemini", defaultThinkingLevel: "medium" },
    }),
    "medium",
  );

  const sections = composerModelSections([
    {
      provider: {
        id: "starai-managed-custom",
        name: "企业专线",
        vendorKey: "custom",
        type: "openai_compatible",
        protocol: "openai_compatible",
        enabled: true,
        authKind: "api_key_and_base_url",
        hasSecret: true,
        models: [{ id: "gemini-4-neon", contextWindow: 1_000_000, maxTokens: 64_000, thinkingLevels: [], defaultThinkingLevel: null }],
        supportsReasoning: true,
        supportedThinkingLevels: ["high"],
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        starAiGroup: { id: "企业专线", service: "gemini", chatModels: ["gemini-4-neon"] },
      },
      providerDisplayName: "企业专线",
      providerSearchText: "企业专线",
      models: [{ modelId: "gemini-4-neon", displayName: "gemini-4-neon", providerId: "starai-managed-custom", capabilities: ["text"], source: "user" }],
    },
  ]);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].kind, "service");
  assert.equal(sections[0].service, "gemini");

  const draft = starAiDraft({
    account: { id: 1, name: "alice" },
    groups: [{ id: "企业专线", label: "企业专线", service: "gemini", models: ["gemini-4-neon"], chatModels: ["gemini-4-neon"] }],
    selection: { group: "企业专线", model: "gemini-4-neon", providerId: "starai-managed-custom" },
  });
  assert.equal(draft.service, "gemini");
});

test("parseVideoGenerationInput honors relay-configured Studio default video model", () => {
  const parsed = parseVideoGenerationInput({ prompt: "ocean waves" }, "minimax_h3_480p");
  assert.equal(parsed.model, "minimax_h3_480p");
  const explicit = parseVideoGenerationInput({ prompt: "ocean waves", model: "gk-video-3.5-lk" }, "minimax_h3_480p");
  assert.equal(explicit.model, "gk-video-3.5-lk");
});

test("recommended flame renders only in model dropdown rows and never in the closed composer trigger chip", async () => {
  const [listSource, pickerSource, subagentPickerSource, stylesSource] = await Promise.all([
    readComposerModule("ComposerModelList.tsx"),
    readComposerModule("ComposerModelPicker.tsx"),
    readFile(new URL("../src/components/settings/SubagentModelPicker.tsx", import.meta.url), "utf8"),
    loadStyles(),
  ]);

  assert.match(listSource, /<RecommendedModelFlame\s+label=\{t\("starAi:recommendedModel"\)\}/);
  assert.match(listSource, /data-recommended=\{recommended \? "true" : undefined\}/);
  assert.match(subagentPickerSource, /<RecommendedModelFlame\s+label=\{t\("starAi:recommendedModel"\)\}/);
  assert.doesNotMatch(pickerSource, /RecommendedModelFlame|starai-recommended-flame/);
  assert.match(stylesSource, /\.starai-recommended-flame\s*\{/);
  assert.match(stylesSource, /@keyframes starai-flame-flicker/);
  assert.match(stylesSource, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.starai-recommended-flame-svg/);
});
