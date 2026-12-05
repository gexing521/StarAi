import { describe, expect, it } from "vitest";
import {
  defaultThinkingLevelForProvider,
  highestSupportedThinkingLevel,
  initialThinkingLevelForBinding,
  initialThinkingLevelForUnmatchedModel,
  canonicalThinkingLevel,
  isSessionThinkingLevel,
  nearestSupportedThinkingLevel,
  publishedThinkingLevels,
  sessionThinkingMenuLevels,
  bindingDefaultThinkingMenuLevels,
  resolveBindingDefaultThinkingLevel,
} from "./thinking-levels.js";

describe("highestSupportedThinkingLevel", () => {
  it("returns the highest canonical level regardless of provider ordering", () => {
    expect(highestSupportedThinkingLevel(["high", "off", "low"])).toBe("high");
    expect(highestSupportedThinkingLevel(["max", "off", "xhigh"])).toBe("max");
  });

  it("falls back to off when no supported level is published", () => {
    expect(highestSupportedThinkingLevel(undefined)).toBe("off");
    expect(highestSupportedThinkingLevel([])).toBe("off");
  });
});

describe("nearestSupportedThinkingLevel", () => {
  it("keeps a requested level that is enabled", () => {
    expect(nearestSupportedThinkingLevel("low", ["low", "high", "max"])).toBe("low");
  });

  it("walks up first, then down, then off", () => {
    expect(nearestSupportedThinkingLevel("medium", ["low", "high", "max"])).toBe("high");
    expect(nearestSupportedThinkingLevel("max", ["off", "low"])).toBe("low");
    expect(nearestSupportedThinkingLevel("low", [])).toBe("off");
  });
});

describe("initialThinkingLevelForBinding", () => {
  it("uses the stored default when it is still enabled", () => {
    expect(
      initialThinkingLevelForBinding({
        thinkingLevels: ["low", "high", "max"],
        defaultThinkingLevel: "low",
      }),
    ).toBe("low");
  });

  it("clamps a stale stored default onto the enabled ladder", () => {
    expect(
      initialThinkingLevelForBinding({
        thinkingLevels: ["high", "max"],
        defaultThinkingLevel: "low",
      }),
    ).toBe("high");
  });

  it("defaults to high (or nearest supported level) when no default is stored", () => {
    expect(
      initialThinkingLevelForBinding({
        thinkingLevels: ["low", "high", "max"],
        defaultThinkingLevel: null,
      }),
    ).toBe("high");
    expect(initialThinkingLevelForBinding(undefined, ["low", "high"])).toBe("high");
    expect(initialThinkingLevelForBinding(undefined, ["low", "medium"])).toBe("medium");
  });

  it("uses the nearest active effort for a legacy off default and handles empty bindings", () => {
    expect(
      initialThinkingLevelForBinding({
        thinkingLevels: ["off", "low"],
        defaultThinkingLevel: "off",
      }),
    ).toBe("low");
    expect(
      initialThinkingLevelForBinding({
        thinkingLevels: [],
        defaultThinkingLevel: null,
      }),
    ).toBe("off");
  });
});

describe("initialThinkingLevelForUnmatchedModel", () => {
  it("defaults unmatched models to high without overriding an explicit default", () => {
    expect(
      initialThinkingLevelForUnmatchedModel({
        thinkingLevels: ["low", "high", "max"],
        defaultThinkingLevel: null,
      }),
    ).toBe("high");
    expect(initialThinkingLevelForUnmatchedModel(undefined, ["low", "high"])).toBe("high");
    expect(
      initialThinkingLevelForUnmatchedModel({
        thinkingLevels: ["low", "high"],
        defaultThinkingLevel: "low",
      }),
    ).toBe("low");
    for (const defaultThinkingLevel of [null, "off", "high", "omit"] as const) {
      expect(initialThinkingLevelForUnmatchedModel({
        thinkingLevels: [], defaultThinkingLevel,
      }, ["off"])).toBe("high");
    }
    expect(initialThinkingLevelForUnmatchedModel({
      thinkingLevels: ["off"], defaultThinkingLevel: "high",
    })).toBe("off");
  });
});

describe("publishedThinkingLevels", () => {
  it("returns the published levels in canonical order", () => {
    expect(publishedThinkingLevels({
      reasoning: true,
      supportedThinkingLevels: ["high", "off", "low"],
    })).toEqual(["off", "low", "high"]);
  });

  it("derives levels from a published level map when no list exists", () => {
    expect(publishedThinkingLevels({
      reasoning: true,
      thinkingLevelMap: { max: "max", off: "none", minimal: null },
    })).toEqual(["off", "max"]);
  });

  it("treats an explicitly non-reasoning model as having no enableable level", () => {
    // A capability projection spells this as ["off"]; ADR 0114 wants an empty
    // list so the settings dialog offers no chip at all.
    expect(publishedThinkingLevels({
      reasoning: false,
      supportedThinkingLevels: ["off"],
    })).toEqual([]);
  });

  it("falls back to low/medium/high only for a reasoning model with no level data", () => {
    expect(publishedThinkingLevels({ reasoning: true })).toEqual([
      "low",
      "medium",
      "high",
    ]);
    expect(publishedThinkingLevels({ reasoning: false })).toEqual([]);
    expect(publishedThinkingLevels(undefined)).toEqual([]);
  });
});

describe("session thinking omit", () => {
  it("accepts omit as a session selector without treating it as a capability", () => {
    expect(isSessionThinkingLevel("omit")).toBe(true);
    expect(isSessionThinkingLevel("high")).toBe(true);
    expect(isSessionThinkingLevel("turbo")).toBe(false);
    expect(sessionThinkingMenuLevels(["off", "low", "high"])).toEqual(["low", "high"]);
    expect(sessionThinkingMenuLevels([])).toEqual([]);
    expect(canonicalThinkingLevel("omit")).toBe("off");
    expect(canonicalThinkingLevel("high")).toBe("high");
  });

  it("offers active efforts and defaults legacy and unset selections to high", () => {
    expect(bindingDefaultThinkingMenuLevels(["low", "high"])).toEqual(["low", "high"]);
    expect(bindingDefaultThinkingMenuLevels(["high"])).toEqual(["high"]);
    expect(bindingDefaultThinkingMenuLevels(["off"])).toEqual([]);
    expect(bindingDefaultThinkingMenuLevels([])).toEqual([]);
    expect(resolveBindingDefaultThinkingLevel("omit", ["low", "high"])).toBe("high");
    expect(resolveBindingDefaultThinkingLevel("omit", ["off"])).toBe("off");
    expect(resolveBindingDefaultThinkingLevel(null, ["low", "high"])).toBe("high");
    expect(
      initialThinkingLevelForBinding({
        thinkingLevels: ["low", "high"],
        defaultThinkingLevel: "omit",
      }),
    ).toBe("high");
    expect(
      initialThinkingLevelForBinding({
        thinkingLevels: ["off"],
        defaultThinkingLevel: "omit",
      }),
    ).toBe("off");
  });

  it("defaults StarAI Claude to medium, domestic to max, and other providers to high", () => {
    expect(
      defaultThinkingLevelForProvider({
        id: "starai-managed-abc",
        name: "claude-official",
        starAiGroup: { id: "claude-official" },
      }),
    ).toBe("medium");
    expect(
      defaultThinkingLevelForProvider({
        id: "starai-managed-def",
        name: "anthropic",
      }),
    ).toBe("medium");
    expect(
      defaultThinkingLevelForProvider({
        id: "starai-managed-gpt",
        name: "gpt",
        starAiGroup: { id: "gpt" },
      }),
    ).toBe("high");
    expect(
      defaultThinkingLevelForProvider({
        id: "starai-managed-gemini",
        name: "gemini",
      }),
    ).toBe("high");
    expect(
      defaultThinkingLevelForProvider({
        id: "custom-provider",
        name: "claude",
      }),
    ).toBe("high");
    for (const group of ["国产模型", "deepseek", "glm", "kimi", "qwen", "doubao", "minimax", "通义", "智谱", "豆包", "文心", "混元", "hunyuan", "ernie"]) {
      expect(defaultThinkingLevelForProvider({ id: "starai-managed-test", starAiGroup: { id: group } })).toBe("max");
      expect(defaultThinkingLevelForProvider({ id: "starai-managed-test", name: group })).toBe("max");
      expect(defaultThinkingLevelForProvider({ id: "custom-provider", name: group })).toBe("high");
    }
    expect(initialThinkingLevelForBinding(undefined, ["low", "high", "max"], "max")).toBe("max");
    expect(initialThinkingLevelForBinding(undefined, ["low", "high"], "max")).toBe("high");
    expect(initialThinkingLevelForBinding({ defaultThinkingLevel: "low" }, ["low", "high", "max"], "max")).toBe("low");
    expect(defaultThinkingLevelForProvider(undefined)).toBe("high");

    expect(
      initialThinkingLevelForBinding(
        undefined,
        ["low", "medium", "high", "max"],
        "medium",
      ),
    ).toBe("medium");
    expect(
      initialThinkingLevelForUnmatchedModel(undefined, undefined, "medium"),
    ).toBe("medium");
  });
});
