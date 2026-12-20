import { expect, it } from "vitest";
import {
  COMPUTER_USE_DEFAULTS,
  needsAccessibilityRequest,
  type ComputerCapabilities,
  validateComputerToolArgs,
  validateComputerUseSettings,
} from "./computer-use.js";

it("computerUse settings accept the minimum shape", () => {
  expect(validateComputerUseSettings({ enabled: false })).toEqual({ enabled: false });
});

it("runs are autonomous, unlimited, and include screenshots by default", () => {
  expect(COMPUTER_USE_DEFAULTS.inputPolicy).toBe("autonomous-in-scope");
  expect(COMPUTER_USE_DEFAULTS.capture).toBe("a11y-and-pixels");
  expect(COMPUTER_USE_DEFAULTS.actionBudget).toBe(null);
  expect(COMPUTER_USE_DEFAULTS.maxStepsPerCall).toBe(null);
  // The narrower policy and accessibility-only capture stay expressible.
  expect(
    validateComputerUseSettings({
      enabled: true,
      defaultInputPolicy: "confirm-each",
      defaultCapture: "a11y-only",
      actionBudget: null,
    }),
  ).toEqual({
    enabled: true,
    defaultInputPolicy: "confirm-each",
    defaultCapture: "a11y-only",
    actionBudget: null,
  });
});

it("computerUse settings keep an explicit model binding", () => {
  const value = validateComputerUseSettings({
    enabled: true,
    model: { providerId: "p1", modelId: "ui-model" },
    defaultInputPolicy: "autonomous-in-scope",
    defaultCapture: "a11y-and-pixels",
    denylist: ["com.apple.keychainaccess"],
    actionBudget: 500,
    idleExpiryMs: 60_000,
  });
  expect(value.model).toEqual({ providerId: "p1", modelId: "ui-model" });
  expect(value.defaultInputPolicy).toBe("autonomous-in-scope");
  expect(value.defaultCapture).toBe("a11y-and-pixels");
  expect(value.denylist).toEqual(["com.apple.keychainaccess"]);
  expect(value.actionBudget).toBe(500);
});

it("does not allow a tool call to redirect planning or review to another provider", () => {
  const model = { providerId: "other", modelId: "vision" };
  expect(() => validateComputerToolArgs({ instruction: "save", model })).toThrow();
  expect(() => validateComputerToolArgs({ instruction: "save", verificationModel: model })).toThrow();
  expect(() => validateComputerUseSettings({ enabled: true, verificationModel: model })).toThrow(/invalid/);
});

it("computerUse settings distinguish an absent binding from a cleared one", () => {
  expect(validateComputerUseSettings({ enabled: true }).model).toBe(undefined);
  expect(validateComputerUseSettings({ enabled: true, model: null }).model).toBe(null);
});

it("computerUse settings reject unknown keys and bad values", () => {
  for (const value of [
    { enabled: true, somethingElse: 1 },
    { enabled: "yes" },
    { enabled: true, model: { providerId: "p1" } },
    { enabled: true, model: { providerId: "p1", modelId: "m", extra: 1 } },
    { enabled: true, model: { providerId: " p1", modelId: "m" } },
    { enabled: true, defaultInputPolicy: "whatever" },
    { enabled: true, defaultCapture: "pixels" },
    { enabled: true, denylist: "com.apple" },
    { enabled: true, actionBudget: 0 },
    { enabled: true, actionBudget: -5 },
    { enabled: true, actionBudget: 1.5 },
    { enabled: true, idleExpiryMs: 1_000 },
    [],
    null,
    "enabled",
  ]) {
    expect(() => validateComputerUseSettings(value), `accepted ${JSON.stringify(value)}`).toThrow(/invalid/);
  }
});

it("Computer tool args require an instruction and accept arbitrary positive step bounds", () => {
  expect(validateComputerToolArgs({ instruction: "  open preferences  " })).toEqual({
    instruction: "open preferences",
  });
  expect(
    validateComputerToolArgs({ instruction: "read it", observeOnly: true, maxSteps: 120 }),
  ).toEqual({ instruction: "read it", maxSteps: 120, observeOnly: true });
});

it("Computer tool args refuse addressing, targets, and invalid step counts", () => {
  for (const value of [
    { instruction: "" },
    { instruction: "   " },
    { instruction: "x".repeat(4_001) },
    { instruction: "click it", uid: "node-3" },
    { instruction: "click it", point: { x: 1, y: 2 } },
    { instruction: "click it", targetId: "window-9" },
    { instruction: "click it", maxSteps: 0 },
    { instruction: "click it", maxSteps: -1 },
    { instruction: "click it", maxSteps: 2.5 },
    { instruction: "click it", observeOnly: "yes" },
    "open preferences",
    null,
  ]) {
    expect(() => validateComputerToolArgs(value), `accepted ${JSON.stringify(value)}`).toThrow(/Computer/);
  }
});

it("OS permission requests are offered only for missing macOS Accessibility", () => {
  const capabilities: ComputerCapabilities = {
    platform: "darwin", backend: "macos-ax", fidelity: "full",
    accessibility: "not-requested", capture: "not-requested",
  };
  expect(needsAccessibilityRequest(capabilities)).toBe(true);
  expect(needsAccessibilityRequest({ ...capabilities, accessibility: "denied" })).toBe(true);
  expect(needsAccessibilityRequest({ ...capabilities, accessibility: "granted" })).toBe(false);
  expect(needsAccessibilityRequest({ ...capabilities, accessibility: "unsupported" })).toBe(false);
  expect(needsAccessibilityRequest({ ...capabilities, applicationAccessibility: "granted" })).toBe(false);
  expect(needsAccessibilityRequest({ ...capabilities, accessibility: "granted", applicationAccessibility: "not-requested" })).toBe(true);
  for (const platform of ["linux", "win32", "other"] as const) {
    expect(needsAccessibilityRequest({ ...capabilities, platform, backend: "unsupported" })).toBe(false);
  }
});
