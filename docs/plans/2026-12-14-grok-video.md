# Native Grok video correction implementation plan

**Goal:** Keep Grok on the signed-in StarAI GenerateVideo path and send both required fields. Do not change the relay, introduce API keys, use scripts, or retry billable requests.

**Architecture:** Use the existing Electron video service, Studio form, local image loader and saved MP4 result. Package the built-in resource unchanged as `starai-grok-video/SKILL.md`. A skill archive cannot replace the executable or change Studio validation.

**Tech stack:** TypeScript, Node test runner, Markdown.

1. Update `apps/desktop/test/grok-video-skill.test.mjs` to run the actual skill example through the service, inspect submitted multipart fields, and cover a rejecting Studio, short alias and local reference. Run `node --test apps/desktop/test/grok-video-skill.test.mjs` and verify the old client fails.
2. Align `apps/desktop/electron/main/services/video-generation-service.ts`, both video resources in `apps/desktop/resources/skills`, `packages/agent-runtime/src/video-generation/tool.ts` and the delivery scenario. Preserve MiniMax and prohibit automatic retries.
3. Typecheck, run the media and skill tests, and try one authorized native call. Distinguish local validation from actual generation. Verify the ZIP against the packaged resource and withhold distribution if the endpoint rejects the request.
