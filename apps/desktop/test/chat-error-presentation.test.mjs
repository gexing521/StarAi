import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const { resolveChatErrorPresentation } = await import("../src/lib/chat-error-presentation.ts");
const { default: zhCN } = await import("../../../packages/i18n/src/locales/zh-CN/index.ts");

function lookup(obj, path) {
  return path.split(".").reduce((acc, part) => (acc && typeof acc === "object" ? acc[part] : undefined), obj);
}

const t = (key) => {
  const value = lookup(zhCN, key);
  return typeof value === "string" ? value : key;
};

test("a stale canvas stops the turn and asks the user to verify the board", () => {
  const result = resolveChatErrorPresentation({ code: "CANVAS_CHANGED" }, t);
  assert.equal(result.summaryKey, "drama.board.changed");
  assert.match(t(result.summaryKey), /画布.*已停止.*确认/);
  assert.equal(result.configurationError, false);
});

test("managed 401 guides sign-in without suggesting API keys, unlike a custom provider", () => {
  const input = { code: "PROVIDER_UNAUTHORIZED", providerStatus: 401 };
  for (const error of [
    { ...input, providerId: "starai-managed-group" },
    { code: input.code, message: "401: StarAI chat request failed (HTTP 401)." },
  ]) {
    const result = resolveChatErrorPresentation(error, t);
    assert.equal(result.summaryKey, "errors.starAiChatUnauthorized");
    assert.match(t(result.summaryKey), /登录/);
    assert.doesNotMatch(t(result.summaryKey), /密钥|API/);
    assert.equal(result.configurationError, false);
  }
  const custom = resolveChatErrorPresentation({ ...input, providerId: "custom" }, t);
  assert.equal(custom.summaryKey, "errors.httpStatus.401");
  assert.equal(custom.configurationError, true);
});

test("HTTP 403 quota failure surfaces balance guidance and explicit annotation", () => {
  const result = resolveChatErrorPresentation(
    {
      code: "PROVIDER_UNAUTHORIZED",
      providerId: "starai-managed-group",
      providerStatus: 403,
      message: "pre_consume_token_quota_failed, token quota is not enough",
    },
    t,
  );
  assert.equal(result.summaryKey, "errors.quotaExhausted");
  assert.equal(result.badgeText, "HTTP 403 · 余额不足");
  assert.equal(result.quotaExhausted, true);
  assert.equal(result.configurationError, false);
  assert.match(t(result.summaryKey), /余额|额度/);
});

test("HTTP 402 surfaces balance guidance and explicit annotation", () => {
  const result = resolveChatErrorPresentation(
    {
      code: "PROVIDER_ERROR",
      providerStatus: 402,
      message: "Payment Required",
    },
    t,
  );
  assert.equal(result.summaryKey, "errors.quotaExhausted");
  assert.equal(result.badgeText, "HTTP 402 · 余额不足");
});

test("StarAI HTTP 403 without quota keyword explains balance or permission denial", () => {
  const result = resolveChatErrorPresentation(
    {
      code: "PROVIDER_UNAUTHORIZED",
      providerId: "starai-managed-group",
      providerStatus: 403,
      message: "403 Forbidden",
    },
    t,
  );
  assert.equal(result.summaryKey, "errors.starAiChatForbidden");
  assert.equal(result.badgeText, "HTTP 403 · 余额不足或无权限");
  assert.equal(result.starAiForbidden, true);
  assert.match(t(result.summaryKey), /余额不足/);
});

test("stream interruption under PROVIDER_ERROR maps to STREAM_FAILED with retry prompt", () => {
  const result = resolveChatErrorPresentation(
    {
      code: "PROVIDER_ERROR",
      providerStatus: 200,
      phase: "stream",
      message: "流读取失败",
    },
    t,
  );
  assert.equal(result.summaryKey, "errors.STREAM_FAILED");
  assert.equal(result.badgeText, "STREAM_FAILED · 连接中断");
  assert.match(t(result.summaryKey), /点击继续重试/);
});

test("HTTP 429 and 5xx show friendly annotations and retry guidance without blaming site", () => {
  const rateLimited = resolveChatErrorPresentation(
    { code: "PROVIDER_RATE_LIMITED", providerStatus: 429, message: "Too Many Requests" },
    t,
  );
  assert.equal(rateLimited.summaryKey, "errors.httpStatus.429");
  assert.equal(rateLimited.badgeText, "HTTP 429 · 请求限流");
  assert.doesNotMatch(t(rateLimited.summaryKey), /站点|完犊子/);
  assert.match(t(rateLimited.summaryKey), /点击继续重试/);

  const badGateway = resolveChatErrorPresentation(
    { code: "PROVIDER_ERROR", providerStatus: 502, message: "Bad Gateway" },
    t,
  );
  assert.equal(badGateway.summaryKey, "errors.httpStatus.502");
  assert.equal(badGateway.badgeText, "HTTP 502 · 上游无响应");
  assert.doesNotMatch(t(badGateway.summaryKey), /站点|完犊子/);
  assert.match(t(badGateway.summaryKey), /点击继续重试/);
});

test("generic zh-CN provider/network/timeout copy never blames site and guides retry", () => {
  for (const key of [
    "errors.PROVIDER_ERROR",
    "errors.PROVIDER_RATE_LIMITED",
    "errors.NETWORK_ERROR",
    "errors.TIMEOUT",
    "errors.STREAM_FAILED",
  ]) {
    const text = t(key);
    assert.doesNotMatch(text, /站点|完犊子|梯子/);
    assert.match(text, /点击继续重试/);
  }
});
