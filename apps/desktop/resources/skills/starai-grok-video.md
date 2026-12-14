---
name: starai-grok-video
description: Use for explicit Grok Imagine 1.5 video requests in StarAI, including text-to-video, local image-to-video and troubleshooting missing_ratio or missing_resolution. Uses the signed-in StarAI account and the native GenerateVideo tool.
---

# Grok Imagine 1.5 video

Use the built-in `GenerateVideo` with the signed-in StarAI account. Do not run scripts, ask for API keys, switch models or generate a keyframe. For diagnostics, previews and status questions, do not start a new generation.

## Submit one requested video

Each generation costs quota. Describe the subject, motion, camera and lighting. Pass the full model name, fixed `720p` resolution and an explicit `aspectRatio` together:

```json
{"model":"grok-imagine-video-1.5（按次）","prompt":"A red boat glides through dawn mist. Track gently at water level as warm reflections ripple across the lake.","seconds":6,"resolution":"720p","aspectRatio":"16:9"}
```

- Use `16:9` for landscape (default), `9:16` for portrait or `1:1` for square. Use 4–15 whole seconds (default 6).
- For text only, omit `images`. For reference images, pass 1–7 local paths in `images` in the requested order. Do not supply audio. Clarify unsupported inputs before spending quota.

## Result and recovery

On success, let StarAI display the native player and report the saved MP4 path. On failure, cancellation or timeout, stop. Preserve any task ID and check history before asking about another paid job. Never retry automatically.

If the tool rejects `aspectRatio` or reports `missing_ratio` or `missing_resolution`, report the incompatibility and the error. Do not remove either field, send blank placeholders or resubmit. For sign-in errors, direct the user to Settings > Models.
