import { ErrorCodes, type VoiceOrigin } from "@pi-desktop/shared";

/** Non-serializable origin for calls routed through the internal control gateway. */
const automationRequests = new WeakSet<object>();
export function markAutomationRequest(request: unknown): void {
  if (request && typeof request === "object") automationRequests.add(request);
}
export function isAutomationRequest(request: object): boolean {
  return automationRequests.has(request);
}

export function parseVoiceOrigin(value: unknown): VoiceOrigin | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw Object.assign(new Error("voiceOrigin is invalid"), { errorCode: ErrorCodes.INVALID_ARGUMENT });
  }
  const origin = value as Record<string, unknown>;
  const keys = Object.keys(origin);
  if (
    keys.length !== 2 ||
    !keys.includes("callId") ||
    !keys.includes("operationId") ||
    typeof origin.callId !== "string" || !origin.callId.trim() || origin.callId.length > 128 ||
    typeof origin.operationId !== "string" || !origin.operationId.trim() || origin.operationId.length > 128
  ) {
    throw Object.assign(new Error("voiceOrigin is invalid"), { errorCode: ErrorCodes.INVALID_ARGUMENT });
  }
  return { callId: origin.callId, operationId: origin.operationId };
}
