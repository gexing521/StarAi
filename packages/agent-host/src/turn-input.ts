import type { StartTurnParams } from "./agent-host.js";

/** Small stable hash so a reused idempotency key with other input is detected. */
export function hashInput(input: StartTurnParams["input"]): string {
  const encoded = JSON.stringify({
    text: input.text,
    attachments: input.attachments ?? [],
    ...(input.startGoal ? { startGoal: true } : {}),
    ...(input.sessionMessageId ? { sessionMessageId: input.sessionMessageId } : {}),
    ...(input.studio ? { studio: input.studio } : {}),
  });
  let hash = 5381;
  for (let index = 0; index < encoded.length; index += 1) {
    hash = ((hash << 5) + hash + encoded.charCodeAt(index)) | 0;
  }
  return `${encoded.length}:${(hash >>> 0).toString(16)}`;
}
