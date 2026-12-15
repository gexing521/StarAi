/**
 * Claude Code client headers for StarAI Claude groups.
 *
 * A StarAI Claude group is sent with the captured Claude Code SDK CLI identity.
 * The relay owns authentication, while this
 * profile mirrors the client-visible headers that the upstream Claude endpoint
 * receives.
 *
 * Desktop chats use their persistent session ID. `Authorization`,
 * `Content-Type`, and transport-managed headers
 * are owned by the request layer and are not templated here.
 */

import { resolveStarAiGroupService, type StarAiService } from "@pi-desktop/shared";

export const STARAI_CLAUDE_CODE_VERSION = "2.1.332";

export const STARAI_CLAUDE_CODE_HEADERS: Readonly<Record<string, string>> = {
  Accept: "application/json",
  "anthropic-beta": "interleaved-thinking-2025-05-14,claude-code-20250219,effort-2025-11-24",
  "anthropic-dangerous-direct-browser-access": "true",
  "anthropic-version": "2023-06-01",
  "user-agent": `claude-cli/${STARAI_CLAUDE_CODE_VERSION} (external, sdk-cli)`,
  "x-app": "cli",
  "x-stainless-arch": "arm64",
  "x-stainless-lang": "js",
  "x-stainless-os": "MacOS",
  "x-stainless-package-version": "0.128.0",
  "x-stainless-retry-count": "0",
  "x-stainless-runtime": "node",
  "x-stainless-runtime-version": "v26.12.1",
  "x-stainless-timeout": "600",
};

/** Claude groups follow the site's own group classification; `auto` stays generic. */
export function isStarAiClaudeGroup(group: string, service?: StarAiService): boolean {
  return resolveStarAiGroupService({ id: group, service }) === "claude";
}
