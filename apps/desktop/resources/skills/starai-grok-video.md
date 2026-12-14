---
name: starai-grok-video
description: Use for explicit Grok Imagine 1.5 video requests (grok-imagine-video-1.5), text-to-video, reference images or Grok missing_resolution errors. Uses the signed-in StarAI account.
---

# Grok Imagine 1.5 video

Use `GenerateVideo` directly when the user selects this skill or asks for Grok video. Do not switch models, generate a keyframe, run API scripts or ask for a key. For troubleshooting or status questions, do not submit a new job.

## Submit once

- Use the exact model `grok-imagine-video-1.5（按次）` including the full-width parentheses. Each generation costs account quota.
- Describe the subject, motion, camera and lighting. Set `seconds` to an integer from 4 to 15 (default 6) and `resolution` to `720p`.
- Omit `aspectRatio` and `audio`. The provider chooses the aspect ratio. If a specific unsupported output is required, clarify before spending quota.
- For text only, omit `images`. For image-to-video, supply 1–7 local paths in `images` in the requested order. Do not discard extra files silently.

```json
{"model":"grok-imagine-video-1.5（按次）","prompt":"A red boat glides through dawn mist. Track gently at water level as warm reflections ripple across the lake.","seconds":6,"resolution":"720p"}
```

## Deliver or diagnose

Wait for the native player and report the returned MP4 path on success. Never resubmit automatically after failure, cancellation or timeout. Check generation history before asking whether to start another paid job.

For a fixed-resolution error, verify `720p` and omit the aspect ratio entirely. If `missing_resolution` persists with `720p`, report the error and time so the operator can check Studio forwarding. For sign-in errors, direct the user to Settings > Models.
