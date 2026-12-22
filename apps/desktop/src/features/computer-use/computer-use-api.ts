import {
  IPC,
  type ComputerCapabilities,
  type ComputerConsentDecision,
  type ComputerConsentRequest,
  type ComputerCursorEvent,
  type ComputerGrantView,
} from "@pi-desktop/shared";

/**
 * The renderer's computer-use surface (ADR 0342, ADR 0344).
 *
 * Read and stop — nothing here mints a grant, enumerates windows, or
 * dispatches input, because the renderer is the one process that must never
 * hold that authority. A refusal keeps its `COMPUTER_*` code so the UI can
 * name it instead of guessing.
 */

export type ComputerUseError = Error & { code: string };

function computerError(code: string, message: string): ComputerUseError {
  return Object.assign(new Error(message), { code });
}

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const bridge = window.piDesktop;
  if (!bridge) throw computerError("HOST_UNAVAILABLE", "Desktop bridge unavailable");
  const result = await bridge.invoke<T>(channel, ...args);
  if (!result.ok) throw computerError(result.error.code, result.error.message);
  return result.data;
}

export const computerUseApi = {
  capabilities: () => invoke<ComputerCapabilities>(IPC.invoke.computerCapabilities),
  requestPermission: () => invoke<ComputerCapabilities>(IPC.invoke.computerRequestPermission),
  requestBackendPermission: () =>
    invoke<ComputerCapabilities>(IPC.invoke.computerRequestBackendPermission),
  grant: () => invoke<{ grant: ComputerGrantView | null }>(IPC.invoke.computerGrantDescribe),
  setTakeoverPaused: (paused: boolean) =>
    invoke<{ paused: boolean }>(IPC.invoke.computerTakeoverSet, { paused }),
  revokeGrant: (reason: string) =>
    invoke<{ revoked: boolean }>(IPC.invoke.computerGrantRevoke, { reason }),
  onGrantChanged: (handler: (grant: ComputerGrantView | null) => void): (() => void) => {
    const bridge = window.piDesktop;
    if (!bridge) return () => undefined;
    return bridge.on(IPC.event.computerGrantChanged, (payload: unknown) => {
      const grant = (payload as { grant?: ComputerGrantView | null } | undefined)?.grant ?? null;
      handler(grant);
    });
  },
  onCursor: (handler: (event: ComputerCursorEvent) => void): (() => void) => {
    const bridge = window.piDesktop;
    if (!bridge) return () => undefined;
    return bridge.on(IPC.event.computerCursor, (payload: unknown) => {
      handler(payload as ComputerCursorEvent);
    });
  },
  respondConsent: (requestId: string, decision: ComputerConsentDecision) =>
    invoke<{ ok: boolean }>(IPC.invoke.computerConsentRespond, { requestId, decision }),
  relaunchElevated: () => invoke<{ relaunched: boolean }>(IPC.invoke.computerRelaunchElevated),
  onConsentRequest: (handler: (request: ComputerConsentRequest) => void): (() => void) => {
    const bridge = window.piDesktop;
    if (!bridge) return () => undefined;
    return bridge.on(IPC.event.computerConsentRequest, (payload: unknown) => {
      handler(payload as ComputerConsentRequest);
    });
  },
  onConsentDismiss: (handler: (requestId: string) => void): (() => void) => {
    const bridge = window.piDesktop;
    if (!bridge) return () => undefined;
    return bridge.on(IPC.event.computerConsentDismiss, (payload: unknown) => {
      const requestId = (payload as { requestId?: unknown } | undefined)?.requestId;
      if (typeof requestId === "string" && requestId) handler(requestId);
    });
  },
};
