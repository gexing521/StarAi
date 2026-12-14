import { randomUUID } from "node:crypto";
import type { StarAiRequestObserver } from "./star-ai-request-capture.ts";
import { readRelayFailure, type StarAiChatRoute } from "./star-ai-transport.ts";
import {
  DEFAULT_STARAI_CURRENCY_CONFIG,
  isStarAiChatModel,
  normalizeStarAiCurrencyConfig,
  type StarAiBalanceSnapshot,
  type StarAiCurrencyConfig,
  type StarAiGroup,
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
  private revision = 0;
  private readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  private readonly hasCookie: () => Promise<boolean>;
  private readonly getInstallationId: () => Promise<string>;
  private readonly observeRequest?: StarAiRequestObserver;
  private unscopedSessionId = randomUUID();

  constructor(
    fetch: (url: string, init: RequestInit) => Promise<Response>,
    hasCookie: () => Promise<boolean>,
    getInstallationId?: () => Promise<string>,
    observeRequest?: StarAiRequestObserver,
  ) {
    this.fetch = fetch;
    this.hasCookie = hasCookie;
    const installationId = randomUUID();
    this.getInstallationId = getInstallationId ?? (() => Promise.resolve(installationId));
    this.observeRequest = observeRequest;
  }

  forget() {
    this.revision++;
    this.current = null;
    this.pending = null;
    this.currencyCache = null;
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

  private async marketplace(session: AccountSession) {
    const directory = await this.getEnvelope("/api/pricing", session);
    if (!Array.isArray(directory.data) || !Array.isArray(directory.vendors)) throw invalid();
    const vendors = new Map<number, string>();
    for (const entry of directory.vendors) {
      const { id, name } = record(entry);
      if (typeof id === "number" && typeof name === "string" && name.trim()) vendors.set(id, name.trim());
    }
    const groups = new Map<string, Map<string, { vendor?: string; chat: boolean }>>();
    for (const entry of directory.data) {
      const { model_name: id, enable_groups, vendor_id, tags, supported_endpoint_types: endpoints } = record(entry);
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

  async groups(session: AccountSession): Promise<StarAiGroup[]> {
    const [{ data }, market] = await Promise.all([
      this.getEnvelope("/api/user/self/groups", session), this.marketplace(session),
    ]);
    if (!data || Array.isArray(data) || typeof data !== "object") throw invalid();
    const items = Object.entries(data).map(([id, value]): Omit<StarAiGroup, "models"> => {
      const { desc, ratio } = record(value);
      const description = typeof desc === "string" ? desc.replace(/[\s\p{Cc}]+/gu, " ").trim() : "";
      const effectiveRatio = typeof ratio === "number" && Number.isFinite(ratio) && ratio >= 0 ? ratio
        : ratio === "自动" || ratio === "auto" ? "auto" : undefined;
      return { id, label: id, ...(description && { description }), ...(effectiveRatio !== undefined && { ratio: effectiveRatio }) };
    });
    const groups: StarAiGroup[] = [];
    // Only the site's published groups require an entitlement request. Limit concurrency for large accounts.
    const visibleGroups = items.filter((group) => market.has(group.id));
    for (let i = 0; i < visibleGroups.length; i += 4) {
      const batch = await Promise.all(visibleGroups.slice(i, i + 4).map(async (group) => {
        const published = market.get(group.id)!;
        const authorized = await this.models(group.id, session);
        const models = authorized.filter((id) => published.has(id));
        const chatModels = models.filter((id) => published.get(id)?.chat);
        const vendorPairs = models.flatMap((id) => {
          const vendor = published.get(id)?.vendor;
          return vendor ? [[id, vendor]] : [];
        });
        return { ...group, models, chatModels, ...(vendorPairs.length && { modelVendors: Object.fromEntries(vendorPairs) }) };
      }));
      groups.push(...batch.filter((group) => group.models.length > 0));
    }
    return groups;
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
    const claudeCode = isStarAiClaudeGroup(route.group);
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
