import { randomUUID } from "node:crypto";
import type { StarAiRequestObserver } from "./star-ai-request-capture.ts";
import { readRelayFailure, type StarAiChatRoute } from "./star-ai-transport.ts";
import {
  DEFAULT_STARAI_CURRENCY_CONFIG,
  parseStudioVideoModels,
  type StudioVideoModel,
  isSessionThinkingLevel,
  isStarAiChatModel,
  isStarAiService,
  normalizeStarAiCurrencyConfig,
  resolveStarAiGroupService,
  THINKING_LEVELS,
  THINKING_PROTOCOLS,
  type SessionThinkingLevel,
  type StarAiBalanceSnapshot,
  type StarAiCurrencyConfig,
  type StarAiDefaultSelection,
  type StarAiDesktopConfig,
  type StarAiGroup,
  type StarAiGroupOverride,
  type StarAiModelCapabilityOverride,
  type StarAiRecommendedModel,
  type StarAiService,
  type StarAiStudioDefaults,
  type ThinkingLevel,
  type ThinkingProtocol,
} from "@pi-desktop/shared";
import { isStarAiClaudeGroup, STARAI_CLAUDE_CODE_HEADERS } from "./star-ai-claude-headers.ts";
import { prepareStarAiClaudeRequest } from "./star-ai-claude-request.ts";
import { prepareStarAiClaudeTools, restoreStarAiClaudeTools } from "./star-ai-claude-tools.ts";

export const STARAI_ORIGIN = "https://starlinkaisite.com";
export const STARAI_COOKIE = "new_api_refresh";
export const STARAI_REFRESH = "/api/user/auth/refresh";
export const STARAI_CLIENT_NAME = "StarAI";
export const STARAI_CLIENT_ID = "starai-desktop";

export function starAiError(code: string, message: string) {
  return Object.assign(new Error(message), { errorCode: code });
}

type AccountSession = { account: { id: number; name: string }; token: string; sid: string; expires: number };
type RecordValue = Record<string, unknown>;
type RequestOptions = { includeStarAiHeaders?: boolean };
const record = (value: unknown): RecordValue =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
const invalid = () => starAiError("STARAI_INVALID_RESPONSE", "StarAI returned an invalid response.");
const required = () => starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");

const STARAI_MIN_CONTEXT_WINDOW = 1_024;
const STARAI_MAX_CONTEXT_WINDOW = 10_000_000;
const STARAI_MIN_MAX_TOKENS = 256;
const STARAI_MAX_MAX_TOKENS = 1_000_000;
const STARAI_MAX_IDENTIFIER_LENGTH = 256;

function safeIdentifier(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > STARAI_MAX_IDENTIFIER_LENGTH || /\p{Cc}/u.test(trimmed)) return undefined;
  return trimmed;
}

function boundedInt(value: unknown, min: number, max: number): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
}

function parseCapabilityOverride(raw: unknown): StarAiModelCapabilityOverride | undefined {
  const input = record(raw);
  const out: StarAiModelCapabilityOverride = {};
  const contextWindow = boundedInt(input.context_window, STARAI_MIN_CONTEXT_WINDOW, STARAI_MAX_CONTEXT_WINDOW);
  if (contextWindow !== undefined) out.contextWindow = contextWindow;
  const maxTokens = boundedInt(input.max_tokens, STARAI_MIN_MAX_TOKENS, STARAI_MAX_MAX_TOKENS);
  if (maxTokens !== undefined) out.maxTokens = maxTokens;
  if (Array.isArray(input.thinking_levels)) {
    const valid = new Set<ThinkingLevel>();
    let allStrings = true;
    for (const item of input.thinking_levels) {
      if (typeof item !== "string") { allStrings = false; break; }
      const level = item.trim().toLowerCase();
      if ((THINKING_LEVELS as readonly string[]).includes(level)) valid.add(level as ThinkingLevel);
    }
    if (allStrings) {
      out.thinkingLevels = THINKING_LEVELS.filter((level) => valid.has(level));
    }
  }
  if (typeof input.default_thinking_level === "string") {
    const level = input.default_thinking_level.trim().toLowerCase();
    if (isSessionThinkingLevel(level)) out.defaultThinkingLevel = level;
  }
  if (typeof input.thinking_protocol === "string") {
    const protocol = input.thinking_protocol.trim().toLowerCase();
    if ((THINKING_PROTOCOLS as readonly string[]).includes(protocol)) {
      out.thinkingProtocol = protocol as ThinkingProtocol;
    }
  }
  if (typeof input.supports_reasoning_effort === "boolean") out.supportsReasoningEffort = input.supports_reasoning_effort;
  if (typeof input.supports_images === "boolean") out.supportsImages = input.supports_images;
  if (typeof input.supports_documents === "boolean") out.supportsDocuments = input.supports_documents;
  if (typeof input.chat_eligible === "boolean") out.chatEligible = input.chat_eligible;
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseStarAiDesktopConfig(raw: unknown): StarAiDesktopConfig {
  const input = record(raw);
  const config: StarAiDesktopConfig = {};

  const rawServices = record(input.service_overrides);
  const serviceOverrides: Partial<Record<StarAiService, StarAiModelCapabilityOverride>> = {};
  for (const [key, value] of Object.entries(rawServices)) {
    const service = key.trim().toLowerCase();
    if (!isStarAiService(service)) continue;
    const parsed = parseCapabilityOverride(value);
    if (parsed) serviceOverrides[service] = parsed;
  }
  if (Object.keys(serviceOverrides).length > 0) config.serviceOverrides = serviceOverrides;

  const rawGroups = record(input.group_overrides);
  const groupOverrides: Record<string, StarAiGroupOverride> = {};
  for (const [key, value] of Object.entries(rawGroups)) {
    const group = safeIdentifier(key);
    if (!group) continue;
    const entry = record(value);
    const serviceCandidate = typeof entry.service === "string" ? entry.service.trim().toLowerCase() : "";
    const service = isStarAiService(serviceCandidate) ? serviceCandidate : undefined;
    const cap = parseCapabilityOverride(entry);
    if (service || cap) {
      groupOverrides[group] = { ...(service ? { service } : {}), ...(cap ?? {}) };
    }
  }
  if (Object.keys(groupOverrides).length > 0) config.groupOverrides = groupOverrides;

  const rawModels = record(input.model_overrides);
  const modelOverrides: Record<string, StarAiModelCapabilityOverride> = {};
  for (const [key, value] of Object.entries(rawModels)) {
    const model = safeIdentifier(key);
    if (!model) continue;
    const parsed = parseCapabilityOverride(value);
    if (parsed) modelOverrides[model] = parsed;
  }
  if (Object.keys(modelOverrides).length > 0) config.modelOverrides = modelOverrides;

  const rawGroupModels = record(input.group_model_overrides);
  const groupModelOverrides: Record<string, Record<string, StarAiModelCapabilityOverride>> = {};
  for (const [groupKey, groupVal] of Object.entries(rawGroupModels)) {
    const group = safeIdentifier(groupKey);
    if (!group) continue;
    const inner: Record<string, StarAiModelCapabilityOverride> = {};
    for (const [modelKey, modelVal] of Object.entries(record(groupVal))) {
      const model = safeIdentifier(modelKey);
      if (!model) continue;
      const parsed = parseCapabilityOverride(modelVal);
      if (parsed) inner[model] = parsed;
    }
    if (Object.keys(inner).length > 0) groupModelOverrides[group] = inner;
  }
  if (Object.keys(groupModelOverrides).length > 0) config.groupModelOverrides = groupModelOverrides;

  if (Array.isArray(input.recommended_models)) {
    const seen = new Set<string>();
    const recommended: StarAiRecommendedModel[] = [];
    for (const item of input.recommended_models) {
      const entry = record(item);
      const model = safeIdentifier(entry.model);
      if (!model) continue;
      const group = entry.group !== undefined && entry.group !== "" ? safeIdentifier(entry.group) : undefined;
      if (entry.group !== undefined && entry.group !== "" && !group) continue;
      const dedupe = `${group ?? ""}\0${model.toLowerCase()}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      recommended.push(group ? { group, model } : { model });
    }
    if (recommended.length > 0) config.recommendedModels = recommended;
  }

  const rawDefault = record(input.default_selection);
  const defaultGroup = safeIdentifier(rawDefault.group);
  const defaultModel = safeIdentifier(rawDefault.model);
  if (defaultGroup || defaultModel) {
    config.defaultSelection = { ...(defaultGroup ? { group: defaultGroup } : {}), ...(defaultModel ? { model: defaultModel } : {}) };
  }

  const rawStudio = record(input.studio_defaults);
  const imageModel = safeIdentifier(rawStudio.image_model);
  const videoModel = safeIdentifier(rawStudio.video_model);
  if (imageModel || videoModel) {
    config.studioDefaults = { ...(imageModel ? { imageModel } : {}), ...(videoModel ? { videoModel } : {}) };
  }

  return config;
}

function mergeCapabilityOverrides(
  ...layers: Array<StarAiModelCapabilityOverride | undefined>
): StarAiModelCapabilityOverride | undefined {
  const merged: StarAiModelCapabilityOverride = {};
  for (const layer of layers) {
    if (!layer) continue;
    if (layer.contextWindow !== undefined) merged.contextWindow = layer.contextWindow;
    if (layer.maxTokens !== undefined) merged.maxTokens = layer.maxTokens;
    if (layer.thinkingLevels !== undefined) merged.thinkingLevels = [...layer.thinkingLevels];
    if (layer.defaultThinkingLevel !== undefined) merged.defaultThinkingLevel = layer.defaultThinkingLevel;
    if (layer.thinkingProtocol !== undefined) merged.thinkingProtocol = layer.thinkingProtocol;
    if (layer.supportsReasoningEffort !== undefined) merged.supportsReasoningEffort = layer.supportsReasoningEffort;
    if (layer.supportsImages !== undefined) merged.supportsImages = layer.supportsImages;
    if (layer.supportsDocuments !== undefined) merged.supportsDocuments = layer.supportsDocuments;
    if (layer.chatEligible !== undefined) merged.chatEligible = layer.chatEligible;
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function lookupCaseInsensitive<T>(map: Record<string, T> | undefined, key: string): T | undefined {
  if (!map) return undefined;
  if (Object.prototype.hasOwnProperty.call(map, key)) return map[key];
  const lower = key.toLowerCase();
  for (const [candidate, value] of Object.entries(map)) {
    if (candidate.toLowerCase() === lower) return value;
  }
  return undefined;
}

export type StarAiDirectorySnapshot = {
  groups: StarAiGroup[];
  defaultSelection?: StarAiDefaultSelection;
  studioDefaults?: StarAiStudioDefaults;
  videoModels?: StudioVideoModel[];
};

async function observeChatResponse(
  observe: StarAiRequestObserver, route: StarAiChatRoute, body: RecordValue, serializedBody: string, response: Response,
) {
  await observe(route, () => ({
    body, requestBytes: Buffer.byteLength(serializedBody), status: response.status,
    contentType: response.headers.get("Content-Type"), requestId: response.headers.get("X-Oneapi-Request-Id"),
  }));
}

export class StarAiSession {
  private current: AccountSession | null = null;
  private pending: Promise<AccountSession | null> | null = null;
  private currencyCache: { config: StarAiCurrencyConfig; expiresAt: number } | null = null;
  private groupServices = new Map<string, StarAiService>();
  private revision = 0;
  private readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  private readonly hasCookie: () => Promise<boolean>;
  private readonly getInstallationId: () => Promise<string>;
  private readonly observeRequest?: StarAiRequestObserver;
  private readonly clientVersion?: string;
  private unscopedSessionId = randomUUID();

  constructor(
    fetch: (url: string, init: RequestInit) => Promise<Response>,
    hasCookie: () => Promise<boolean>,
    getInstallationId?: () => Promise<string>,
    observeRequest?: StarAiRequestObserver,
    clientVersion?: string,
  ) {
    this.fetch = fetch;
    this.hasCookie = hasCookie;
    const installationId = randomUUID();
    this.getInstallationId = getInstallationId ?? (() => Promise.resolve(installationId));
    this.observeRequest = observeRequest;
    this.clientVersion = clientVersion;
  }

  forget() {
    this.revision++;
    this.current = null;
    this.pending = null;
    this.currencyCache = null;
    this.groupServices.clear();
    this.unscopedSessionId = randomUUID();
  }

  private request(path: string, init: RequestInit = {}, token?: string, options: RequestOptions = {}) {
    const headers = new Headers(init.headers);
    if (options.includeStarAiHeaders !== false) {
      headers.set("Origin", STARAI_ORIGIN);
      if (!headers.has("Accept")) headers.set("Accept", "application/json");
      if (!headers.has("User-Agent")) headers.set("User-Agent", STARAI_CLIENT_NAME);
      headers.set("X-StarAI-Client", STARAI_CLIENT_ID);
    }
    if (this.clientVersion) headers.set("X-StarAI-Version", this.clientVersion);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return this.fetch(STARAI_ORIGIN + path, {
      ...init, headers, redirect: "error", cache: "no-store", credentials: "include",
      signal: init.signal ?? AbortSignal.timeout(15_000),
    });
  }

  private async refresh(epoch: number): Promise<AccountSession | null> {
    if (!await this.hasCookie()) return null;
    const result = await this.request(STARAI_REFRESH, { method: "POST" });
    if (epoch !== this.revision) throw required();
    if (result.status === 401) return null;
    if (!result.ok) throw starAiError("STARAI_UNAVAILABLE", "Unable to refresh the StarAI session.");
    const envelope = record(await result.json());
    const data = record(envelope.data);
    const user = record(data.user);
    const sid = record(data.session).sid;
    if (envelope.success !== true || typeof data.access_token !== "string" || !data.access_token ||
        typeof user.id !== "number" || !Number.isSafeInteger(user.id) || user.id < 1 ||
        typeof sid !== "string" || !sid || typeof data.access_expires_at !== "number") throw invalid();
    if (epoch !== this.revision) throw required();
    const name = [user.display_name, user.username].find((value): value is string => typeof value === "string" && value.trim() !== "");
    return { account: { id: user.id, name: name ?? String(user.id) }, token: data.access_token, sid, expires: data.access_expires_at };
  }

  async session(): Promise<AccountSession | null> {
    if (this.current && this.current.expires > Date.now() / 1000 + 45) return this.current;
    if (!this.pending) {
      const epoch = this.revision;
      this.pending = this.refresh(epoch).then((session) => {
        if (epoch !== this.revision) throw required();
        return this.current = session;
      }).finally(() => { if (epoch === this.revision) this.pending = null; });
    }
    return this.pending;
  }

  private async getEnvelope(path: string, session: AccountSession) {
    const response = await this.request(path, {}, session.token);
    return this.readEnvelope(response, session);
  }

  private async readEnvelope(response: Response, session: AccountSession) {
    if (response.status === 401) {
      if (this.current === session) this.current = null;
      throw required();
    }
    if (!response.ok) throw starAiError("STARAI_UNAVAILABLE", "Unable to load the StarAI catalog.");
    const result = record(await response.json());
    if (result.success !== true) throw invalid();
    return result;
  }

  async models(group: string, session: AccountSession): Promise<string[]> {
    const { data } = await this.getEnvelope("/api/user/models?group=" + encodeURIComponent(group), session);
    if (data === null) return [];
    if (!Array.isArray(data) || !data.every((v): v is string => typeof v === "string" && v.length > 0)) throw invalid();
    return [...new Set(data)].sort();
  }

  private marketplace(directory: RecordValue, visible?: object) {
    if (!Array.isArray(directory.data) || !Array.isArray(directory.vendors)) throw invalid();
    const vendors = new Map<number, string>();
    for (const entry of directory.vendors) {
      const { id, name } = record(entry);
      if (visible && (!Number.isSafeInteger(id) || typeof name !== "string" || !name.trim())) throw invalid();
      if (typeof id === "number" && typeof name === "string" && name.trim()) vendors.set(id, name.trim());
    }
    const groups = new Map<string, Map<string, { vendor?: string; chat: boolean }>>();
    for (const entry of directory.data) {
      const { model_name: id, enable_groups, vendor_id, tags, supported_endpoint_types: endpoints } = record(entry);
      if (visible && (!safeIdentifier(id) || !Array.isArray(enable_groups) || !enable_groups.length ||
          !enable_groups.every(group => typeof group === "string" && Object.hasOwn(visible, group)) ||
          (tags !== undefined && typeof tags !== "string") ||
          (endpoints != null && (!Array.isArray(endpoints) || !endpoints.every(v => typeof v === "string"))))) throw invalid();
      if (typeof id !== "string" || !id || !Array.isArray(enable_groups)) continue;
      const vendor = typeof vendor_id === "number" ? vendors.get(vendor_id) : undefined;
      const media = typeof tags === "string" && tags.split(/[,;|\s]+/).some(tag =>
        /^(?:生图|绘图|图像生成|图生视频|文生视频|视频|image|video|image-generation|video-generation|embedding|rerank|tts)$/i.test(tag));
      const chatEndpoint = !Array.isArray(endpoints) || endpoints.length === 0 ||
        endpoints.some(endpoint => ["openai", "anthropic", "gemini"].includes(endpoint));
      const model = { vendor, chat: !media && chatEndpoint && isStarAiChatModel(id) };
      // The marketplace's group filter uses exact membership, including case and punctuation.
      for (const group of enable_groups) {
        if (typeof group !== "string" || !group) continue;
        let models = groups.get(group);
        if (!models) groups.set(group, models = new Map());
        models.set(id, model);
      }
    }
    return groups;
  }

  private async discover(session: AccountSession, timing?: (phase: string, ms: number) => void) {
    const path = "/api/user/desktop/bootstrap";
    const response = await this.request(path, {}, session.token);
    if (response.status === 404) {
      const error = record(record(await response.json()).error);
      if (error.type !== "invalid_request_error" || error.message !== `Invalid URL (GET ${path})`) throw invalid();
      const [groupsEnvelope, pricing] = await Promise.all([
        this.getEnvelope("/api/user/self/groups", session), this.getEnvelope("/api/pricing", session),
      ]);
      return { groupsEnvelope, market: this.marketplace(pricing), legacy: true };
    }
    const server = response.headers.get("server-timing")?.match(/\bbootstrap;dur=(\d+(?:\.\d+)?)/);
    if (server && Number.isFinite(Number(server[1]))) timing?.("server", Number(server[1]));
    const groupsEnvelope = await this.readEnvelope(response, session);
    const { data, version, account_id, studio_video_models, starai_config } = groupsEnvelope;
    if (version !== 1 || account_id !== session.account.id || !data || record(data) !== data ||
        !Array.isArray(studio_video_models) || (starai_config !== undefined && record(starai_config) !== starai_config) ||
        Object.entries(data).some(([key, value]) => !safeIdentifier(key) || record(value) !== value)) throw invalid();
    const market = this.marketplace({ data: groupsEnvelope.pricing, vendors: groupsEnvelope.vendors }, data);
    return { groupsEnvelope, market, legacy: false };
  }

  async directory(session: AccountSession, timing?: (phase: string, ms: number) => void): Promise<StarAiDirectorySnapshot> {
    const epoch = this.revision;
    const started = performance.now();
    const { groupsEnvelope, market, legacy } = await this.discover(session, timing);
    const { data } = groupsEnvelope;
    if (!data || Array.isArray(data) || typeof data !== "object") throw invalid();
    const desktopConfig = parseStarAiDesktopConfig(groupsEnvelope.starai_config);
    const videoModels = parseStudioVideoModels(groupsEnvelope.studio_video_models);
    if (!legacy && videoModels?.length !== (groupsEnvelope.studio_video_models as unknown[]).length) throw invalid();
    const items = Object.entries(data).map(([id, value]): Omit<StarAiGroup, "models"> => {
      const { desc, ratio } = record(value);
      const description = typeof desc === "string" ? desc.replace(/[\s\p{Cc}]+/gu, " ").trim() : "";
      const effectiveRatio = typeof ratio === "number" && Number.isFinite(ratio) && ratio >= 0 ? ratio
        : ratio === "自动" || ratio === "auto" ? "auto" : undefined;
      const groupOverride = desktopConfig.groupOverrides?.[id];
      const service = groupOverride?.service;
      const resolvedService = resolveStarAiGroupService({ id, service });
      const serviceOverride = desktopConfig.serviceOverrides?.[resolvedService];
      const defaultThinkingLevel: SessionThinkingLevel | undefined =
        groupOverride?.defaultThinkingLevel ?? serviceOverride?.defaultThinkingLevel;
      return {
        id,
        label: id,
        ...(description && { description }),
        ...(effectiveRatio !== undefined && { ratio: effectiveRatio }),
        ...(service ? { service } : {}),
        ...(defaultThinkingLevel ? { defaultThinkingLevel } : {}),
      };
    });
    const nextGroupServices = new Map<string, StarAiService>();
    for (const group of items) {
      if (group.service) nextGroupServices.set(group.id, group.service);
    }

    const groups: StarAiGroup[] = [];
    // Only the site's published groups require an entitlement request. Limit concurrency for large accounts.
    const visibleGroups = items.filter((group) => market.has(group.id));
    for (let i = 0; i < visibleGroups.length; i += 4) {
      const batch = await Promise.all(visibleGroups.slice(i, i + 4).map(async (group) => {
        const published = market.get(group.id)!;
        const authorized = legacy ? await this.models(group.id, session) : [...published.keys()].sort();
        const models = authorized.filter((id) => published.has(id));
        const resolvedService = resolveStarAiGroupService({ id: group.id, service: group.service });
        const serviceOverride = desktopConfig.serviceOverrides?.[resolvedService];
        const groupOverride = desktopConfig.groupOverrides?.[group.id];
        const groupModelMap = desktopConfig.groupModelOverrides?.[group.id];

        const modelOverrides: Record<string, StarAiModelCapabilityOverride> = {};
        const chatModels: string[] = [];
        for (const id of models) {
          const override = mergeCapabilityOverrides(
            serviceOverride,
            groupOverride,
            lookupCaseInsensitive(desktopConfig.modelOverrides, id),
            lookupCaseInsensitive(groupModelMap, id),
          );
          if (override) modelOverrides[id] = override;
          const eligible =
            typeof override?.chatEligible === "boolean"
              ? override.chatEligible
              : published.get(id)?.chat === true;
          if (eligible) chatModels.push(id);
        }

        const recommendedModels: string[] = [];
        const seenRec = new Set<string>();
        for (const item of desktopConfig.recommendedModels ?? []) {
          if (item.group && item.group !== group.id) continue;
          const matched = chatModels.find((id) => id.toLowerCase() === item.model.toLowerCase());
          if (!matched) continue;
          const key = matched.toLowerCase();
          if (seenRec.has(key)) continue;
          seenRec.add(key);
          recommendedModels.push(matched);
        }

        const vendorPairs = models.flatMap((id) => {
          const vendor = published.get(id)?.vendor;
          return vendor ? [[id, vendor]] : [];
        });
        return {
          ...group,
          models,
          chatModels,
          ...(recommendedModels.length ? { recommendedModels } : {}),
          ...(Object.keys(modelOverrides).length ? { modelOverrides } : {}),
          ...(vendorPairs.length && { modelVendors: Object.fromEntries(vendorPairs) }),
        };
      }));
      groups.push(...batch.filter((group) => group.models.length > 0));
    }
    if (epoch !== this.revision) throw required();
    this.groupServices = nextGroupServices;
    timing?.(legacy ? "legacy" : "bootstrap", performance.now() - started);
    return {
      groups,
      ...(desktopConfig.defaultSelection ? { defaultSelection: desktopConfig.defaultSelection } : {}),
      ...(desktopConfig.studioDefaults ? { studioDefaults: desktopConfig.studioDefaults } : {}),
      ...(videoModels !== undefined ? { videoModels } : {}),
    };
  }

  async groups(session: AccountSession): Promise<StarAiGroup[]> {
    return (await this.directory(session)).groups;
  }

  private async currencyConfig(): Promise<StarAiCurrencyConfig> {
    const now = Date.now();
    if (this.currencyCache && this.currencyCache.expiresAt > now) {
      return this.currencyCache.config;
    }
    try {
      const response = await this.request("/api/status", { credentials: "omit" });
      if (!response.ok) return { ...DEFAULT_STARAI_CURRENCY_CONFIG };
      const envelope = record(await response.json());
      if (envelope.success !== true) return { ...DEFAULT_STARAI_CURRENCY_CONFIG };
      const config = normalizeStarAiCurrencyConfig(record(envelope.data));
      this.currencyCache = { config, expiresAt: now + 5 * 60_000 };
      return config;
    } catch {
      return { ...DEFAULT_STARAI_CURRENCY_CONFIG };
    }
  }

  async balance(nowSeconds?: number): Promise<StarAiBalanceSnapshot | null> {
    const session = await this.session();
    if (!session) return null;
    const now = nowSeconds ?? Math.floor(Date.now() / 1000);
    // Match StarAI dashboard rolling 24h query: include a 1h buffer for the current hour bucket.
    const endTimestamp = now + 3600;
    const startTimestamp = endTimestamp - 24 * 3600;
    const usagePath =
      `/api/data/self?start_timestamp=${startTimestamp}&end_timestamp=${endTimestamp}&default_time=hour`;
    const [selfEnvelope, usageEnvelope, currency] = await Promise.all([
      this.getEnvelope("/api/user/self", session),
      this.getEnvelope(usagePath, session),
      this.currencyConfig(),
    ]);
    const userData = record(selfEnvelope.data);
    if (typeof userData.quota !== "number" || !Number.isFinite(userData.quota)) {
      throw invalid();
    }
    const remainQuota = userData.quota;
    const usedQuota =
      typeof userData.used_quota === "number" && Number.isFinite(userData.used_quota)
        ? userData.used_quota
        : 0;
    const requestCount =
      typeof userData.request_count === "number" && Number.isFinite(userData.request_count)
        ? Math.max(0, Math.round(userData.request_count))
        : 0;
    let recent24hQuota = 0;
    if (usageEnvelope.data !== null && usageEnvelope.data !== undefined) {
      if (!Array.isArray(usageEnvelope.data)) throw invalid();
      for (const item of usageEnvelope.data) {
        const quota = record(item).quota;
        if (typeof quota === "number" && Number.isFinite(quota)) {
          recent24hQuota += quota;
        }
      }
    }
    const name =
      [userData.display_name, userData.username].find(
        (value): value is string => typeof value === "string" && value.trim() !== "",
      ) ?? session.account.name;
    return {
      account: { id: session.account.id, name },
      remainQuota,
      usedQuota,
      recent24hQuota,
      requestCount,
      currency,
      fetchedAt: Date.now(),
    };
  }

  async submitChat(route: StarAiChatRoute, body: RecordValue, signal: AbortSignal) {
    const epoch = this.revision;
    const session = await this.session();
    if (!session || session.account.id !== route.accountId) throw required();
    const claudeCode = isStarAiClaudeGroup(route.group, this.groupServices.get(route.group));
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    let requestBody: RecordValue = { ...body, model: route.model, group: route.group };
    let toolNames = new Map<string, string>();
    if (claudeCode) {
      const installationId = await this.getInstallationId();
      if (this.current !== session) throw required();
      signal.throwIfAborted();
      const sessionId = route.sessionId ?? this.unscopedSessionId;
      Object.assign(headers, STARAI_CLAUDE_CODE_HEADERS, {
        "x-claude-code-session-id": sessionId,
      });
      headers.Accept = body.stream === true ? "text/event-stream" : "application/json";
      requestBody = prepareStarAiClaudeRequest(requestBody, installationId, sessionId);
      const prepared = prepareStarAiClaudeTools(requestBody);
      requestBody = prepared.body;
      toolNames = prepared.inbound;
    } else if (body.stream === true) {
      headers.Accept = "text/event-stream";
    }
    const serializedBody = JSON.stringify(requestBody);
    const send = (login: AccountSession) => {
      signal.throwIfAborted();
      if (epoch !== this.revision || this.current !== login) throw required();
      return this.request("/pg/chat/completions", {
        method: "POST", headers, signal, body: serializedBody,
      }, login.token, { includeStarAiHeaders: !claudeCode });
    };
    let result = await send(session);
    if (result.status === 401) {
      // Only the relay's pre-dispatch expiry envelope proves it is safe to replay.
      const failure = await readRelayFailure(result, signal);
      if (this.current === session) this.current = null;
      if (failure === "expired") {
        signal.throwIfAborted();
        if (epoch !== this.revision) throw required();
        // Join any in-flight refresh or reuse a newer session after a late 401.
        const renewed = await this.session();
        if (!renewed || renewed.account.id !== route.accountId || renewed.sid !== session.sid) throw required();
        result = await send(renewed);
        if (result.status === 401 && this.current === renewed) this.current = null;
      }
    }
    if (this.observeRequest) {
      // Diagnostics must neither delay the response stream nor fail its caller.
      void observeChatResponse(this.observeRequest, route, requestBody, serializedBody, result).catch(() => {});
    }
    return restoreStarAiClaudeTools(result, toolNames);
  }

  // Pin all phases of a call to the original login, including file preparation
  // and streamed downloads. Refresh may rotate the access token, never the owner.
  async studioAudio(signingOut: () => boolean = () => false) {
    const epoch = this.revision;
    const owner = await this.session();
    if (!owner) throw required();
    const check = () => {
      if (signingOut() || epoch !== this.revision || this.current?.account.id !== owner.account.id ||
          this.current.sid !== owner.sid) throw required();
    };
    check();
    const request = async (path: string, signal: AbortSignal, body?: FormData) => {
      check();
      const login = await this.session();
      check();
      if (!login) throw required();
      signal.throwIfAborted();
      const result = await this.request(`/pg/studio/${path}`, {
        method: body ? "POST" : "GET", body, signal, headers: { Accept: "*/*" },
      }, login.token);
      try {
        if (result.status === 401) {
          if (this.current === login) this.current = null;
          throw required();
        }
        check();
        return result;
      } catch (error) {
        await result.body?.cancel().catch(() => {});
        throw error;
      }
    };
    const generation = (id: string) => {
      if (!/^[0-9a-f]{40}$/.test(id)) throw invalid();
      return `generations/${id}`;
    };
    return {
      check,
      models: (signal: AbortSignal) => request("audio/models", signal),
      voices: (query: string, offset: number, limit: number, signal: AbortSignal) => {
        const params = new URLSearchParams({ query, offset: String(offset), limit: String(limit) });
        return request(`audio/voices?${params}`, signal);
      },
      preview: (id: string, signal: AbortSignal) => {
        if (!/^[a-zA-Z0-9_-]{1,200}$/.test(id)) throw invalid();
        return request(`audio/voices/${id}`, signal);
      },
      submit: (form: FormData, signal: AbortSignal) => {
        if (form.get("kind") !== "audio" || form.get("confirm") !== "true") throw invalid();
        return request("generations", signal, form);
      },
      get: (id: string, signal: AbortSignal) => request(
        /^audio_[a-f0-9]{48}$/.test(id) ? `audio/requests/${id}` : generation(id), signal,
      ),
      download: (id: string, index: number, signal: AbortSignal) => {
        if (!Number.isSafeInteger(index) || index < 0 || index >= 8) throw invalid();
        return request(`${generation(id)}/content?index=${index}`, signal);
      },
    };
  }

  async submitStudioGeneration(form: FormData, signal: AbortSignal) {
    const session = await this.session();
    if (!session) throw required();
    const result = await this.request("/pg/studio/generations", {
      method: "POST",
      body: form,
      signal,
    }, session.token);
    if (result.status === 401 && this.current === session) this.current = null;
    return result;
  }

  async getStudioGeneration(id: string, signal: AbortSignal) {
    const session = await this.session();
    if (!session) throw required();
    const result = await this.request(`/pg/studio/generations/${encodeURIComponent(id)}`, {
      method: "GET",
      signal,
    }, session.token);
    if (result.status === 401 && this.current === session) this.current = null;
    return result;
  }

  async downloadStudioContent(path: string, signal: AbortSignal) {
    if (!path.startsWith("/pg/studio/generations/")) {
      throw starAiError("STARAI_INVALID_RESPONSE", "Unexpected StarAI media asset path.");
    }
    const session = await this.session();
    if (!session) throw required();
    const result = await this.request(path, {
      method: "GET",
      headers: { Accept: "*/*" },
      signal,
    }, session.token);
    if (result.status === 401 && this.current === session) this.current = null;
    return result;
  }

  async revoke() {
    const sid = this.current?.sid;
    this.forget();
    if (await this.hasCookie()) {
      const response = await this.request("/api/user/auth/logout", {
        method: "POST", headers: sid ? { "X-Auth-Session": sid } : {},
      });
      await response.body?.cancel();
    }
  }
}
