/**
 * The computer-use channels the renderer may call (ADR 0342, ADR 0344).
 *
 * Deliberately short: read what the platform can do, ask the OS for the
 * permission, read the live grant, and stop it. There is no channel here that
 * mints a grant, enumerates windows, or dispatches input — the renderer must
 * never hold that authority — and every call is pinned to the trusted main
 * window, so a plugin view or the cursor overlay cannot reach even these.
 */
import { spawn } from "node:child_process";
import * as electron from "electron";
import {
  IPC,
  type ComputerCapabilities,
  type ComputerConsentDecision,
  type ComputerGrantView,
} from "@pi-desktop/shared";
import { capturePermissionState } from "../computer-use/capture";
import {
  applicationAccessibility,
  openAccessibilitySettings,
  openAccessibilitySettingsPane,
} from "../computer-use/permission";
import { defaultComputerTakeover, type ComputerTakeoverController } from "../computer-use/takeover";
import type { HostProcess } from "../host-process";
import type { IpcRegistrar } from "./types";

export type ComputerIpcDependencies = {
  registrar: IpcRegistrar;
  getHost: () => Pick<HostProcess, "call"> | null;
  /** Push the grant to the indicator and close the overlay when it ends. */
  publishGrant: (grant: ComputerGrantView | null) => void;
  /** Resolve an in-flight Computer Use consent prompt from the main window. */
  respondConsent?: (requestId: string, decision: ComputerConsentDecision) => boolean;
  /** Notify main whether OS accessibility authorization is pending (false) or granted (true). */
  onPermissionState?: (granted: boolean) => void;
  /** Optional override for tests: relaunch StarAI elevated via Windows UAC. */
  relaunchElevated?: () => Promise<{ relaunched: boolean }>;
  /** Human takeover controller pausing/resuming Computer Use input. */
  takeover?: ComputerTakeoverController;
};

/**
 * Windows-only explicit UAC relaunch initiated by a user button click in
 * Settings. Never triggered automatically by an agent call.
 */
function defaultRelaunchElevated(): Promise<{ relaunched: boolean }> {
  if (process.platform !== "win32") {
    return Promise.resolve({ relaunched: false });
  }
  const execPath = process.execPath.replace(/'/g, "''");
  return new Promise((resolve) => {
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-Command",
        `Start-Process -FilePath '${execPath}' -Verb RunAs`,
      ],
      { windowsHide: true, stdio: "ignore" },
    );
    child.on("error", () => resolve({ relaunched: false }));
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ relaunched: true });
        const app = (electron as { app?: typeof import("electron").app }).app;
        setTimeout(() => app?.quit(), 250);
      } else {
        resolve({ relaunched: false });
      }
    });
  });
}

function hostUnavailable(): never {
  throw Object.assign(new Error("Host unavailable."), { errorCode: "HOST_UNAVAILABLE" });
}

export function registerComputerIpc({
  registrar,
  getHost,
  publishGrant,
  respondConsent,
  onPermissionState,
  relaunchElevated = defaultRelaunchElevated,
  takeover = defaultComputerTakeover,
}: ComputerIpcDependencies): void {
  registrar.handleWithEvent(IPC.invoke.computerCapabilities, async (event) => {
    registrar.assertMainWindowSender(event);
    const host = getHost();
    if (!host) hostUnavailable();
    const capabilities = await host.call<ComputerCapabilities>("computer.capabilities", {});
    // host-core cannot answer for the capture path: that one is Chromium's.
    const view = { ...applicationAccessibility(capabilities), capture: capturePermissionState() };
    if (view.accessibility === "granted") onPermissionState?.(true);
    return view;
  });

  // Request trust for the app visible in System Settings. The Rust child's
  // trust remains a separate, authoritative check before native input.
  registrar.handleWithEvent(IPC.invoke.computerRequestPermission, async (event) => {
    registrar.assertMainWindowSender(event);
    const host = getHost();
    if (!host) hostUnavailable();
    const capabilities = await host.call<ComputerCapabilities>(
      "computer.capabilities",
      {},
    );
    const requested = capabilities.platform === "darwin" && capabilities.backend === "macos-ax"
      ? applicationAccessibility(capabilities, true)
      : await host.call<ComputerCapabilities>("computer.requestPermission", {});
    const view = { ...requested, capture: capturePermissionState() };
    onPermissionState?.(view.accessibility === "granted");
    await openAccessibilitySettings(view);
    return view;
  });

  registrar.handleWithEvent(IPC.invoke.computerRequestBackendPermission, async (event) => {
    registrar.assertMainWindowSender(event);
    const host = getHost();
    if (!host) hostUnavailable();
    const requested = await host.call<ComputerCapabilities>("computer.requestPermission", {});
    const view = { ...applicationAccessibility(requested), capture: capturePermissionState() };
    onPermissionState?.(view.accessibility === "granted");
    if (view.platform === "darwin" && view.backend === "macos-ax" && view.accessibility !== "granted") {
      await openAccessibilitySettingsPane();
    }
    return view;
  });

  registrar.handleWithEvent(IPC.invoke.computerGrantRevoke, async (event, request: unknown) => {
    registrar.assertMainWindowSender(event);
    const host = getHost();
    if (!host) hostUnavailable();
    const input = (request ?? {}) as Record<string, unknown>;
    const result = await host.call<{ revoked: boolean }>("computer.grantRevoke", {
      ...(typeof input.reason === "string" ? { reason: input.reason } : {}),
    });
    takeover.reset();
    publishGrant(null);
    return result;
  });

  registrar.handleWithEvent(IPC.invoke.computerTakeoverSet, async (event, request: unknown) => {
    registrar.assertMainWindowSender(event);
    const input = (request ?? {}) as Record<string, unknown>;
    const paused = takeover.setPaused(input.paused === true);
    return { paused };
  });

  registrar.handleWithEvent(IPC.invoke.computerGrantDescribe, async (event) => {
    registrar.assertMainWindowSender(event);
    const host = getHost();
    if (!host) hostUnavailable();
    const res = await host.call<{ grant: ComputerGrantView | null }>("computer.grantDescribe", {});
    return {
      grant: res.grant ? { ...res.grant, paused: takeover.isPaused() } : null,
    };
  });

  registrar.handleWithEvent(IPC.invoke.computerConsentRespond, async (event, request: unknown) => {
    registrar.assertMainWindowSender(event);
    const input = (request ?? {}) as Record<string, unknown>;
    const requestId = typeof input.requestId === "string" ? input.requestId.trim() : "";
    const decision = input.decision;
    if (!requestId || (decision !== "approved" && decision !== "denied")) {
      throw Object.assign(new Error("Invalid computer consent response."), {
        errorCode: "INVALID_PARAMS",
      });
    }
    const ok = respondConsent ? respondConsent(requestId, decision) : false;
    return { ok };
  });

  registrar.handleWithEvent(IPC.invoke.computerRelaunchElevated, async (event) => {
    registrar.assertMainWindowSender(event);
    return relaunchElevated();
  });
}
