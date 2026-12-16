# Group image attachment repair

**Goal:** An image attached to a group message reaches the selected vision-capable employee as image bytes, not just a local path. Preserve text-only routing, permissions, transcript format and current group modes.

1. Reproduce with a temporary PNG, a real group send and a captured model request. Exercise the renderer send, edit and retry paths in isolation. Confirm the existing implementation fails.
2. Forward typed draft and replay attachments through the existing group IPC. Use the single-chat attachment boundary before destructive revision changes. Keep only durable metadata in the transcript. Project eligible images into the current user input in chip order for each employee using the resolved model capabilities; never load a path from text.
3. Verify text-only fallback, invalid sources, multiple images, image-only input, retries after source removal, host persistence and router isolation. Run the desktop group, attachment and composer suites, typecheck, build, lint and diff checks. Update the conversation spec and test scenario. No live providers or user data.
