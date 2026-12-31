import type { ChangelogEntry } from "./changelog.js";

export const enEntries: ChangelogEntry[] = [
  {
    version: "0.0.31",
    highlights: [
      "On the new infinite canvas, the Agent can lay out image and video generation steps from left to right. Tasks keep running when you leave the canvas.",
      "Projects now share one asset library, so you can reuse assets across projects.",
      "When generating videos, choose from the models available to your account.",
      "Removed Digital Employees and restored the option to delegate coding tasks.",
      "Improved recovery after failed updates on macOS. To upgrade from 0.0.30 to 0.0.31, you must download the installer from the official download page and install it manually once.",
    ],
  },
  {
    version: "0.0.30",
    highlights: [
      "Describe a goal and attach files. Review the team’s plan before work starts in the project you selected.",
      "Right-click a file in chat to preview it in the side panel. Browse large files in pages and stream local audio and video.",
      "Ask for a 4K image in your prompt to use 4K on supported models.",
      "Fixed links to folders and paths with spaces on Windows and macOS. Images pasted in older chats are easier to open.",
    ],
  },
  {
    version: "0.0.29",
    highlights: [
      "Smoother scrolling in long conversations with images and videos: offscreen Markdown chunk recycling, downscaled inline previews, and viewport-gated audio/video playback that remembers your pause position and frame.",
      "Adjacent and directory @path references now render as interactive chips, and quoting or downloading images preserves their original format.",
      "Renamed collaboration entries to Star Agent and Star Team, removed the group image count cap, and improved confirmation cards.",
      "Embedded Open Skydive navigation and planning previews in Computer Use, and explicit in-app update checks now resume previously dismissed releases.",
    ],
  },
  {
    version: "0.0.27",
    highlights: [
      "Turn a direct chat into a group without losing its history. Answer questions on cards and review files and activity in the group panel.",
      "Schedule recurring tasks in a group. They wait for the current turn to finish and pause automatically after repeated failures.",
      "Use slash commands to run skills in a group. Review suggested changes before saving a workflow as a skill.",
      "Computer Use follows the chat model. Take over at any time and the assistant will check the screen again when you resume.",
      "Refreshing the model list no longer interrupts a chat that uses tools when its model remains available.",
      "If a project file has moved, its old link can offer files with the same name for you to choose from.",
    ],
  },
  {
    version: "0.0.25",
    highlights: [
      "Seven preset employees now use Gemini 4 Neon in the stable high-cache group instead of MiniMax M4. Models you selected manually stay the same.",
      "Group handoffs now try to correct invalid assignments and explain pauses. Select Continue to review the last delivery again.",
      "Team leads can review work in read-only mode before revisions. When you request a finished video, StarAI checks the output file to avoid accepting a preview instead.",
    ],
  },
  {
    version: "0.0.24",
    highlights: [
      "Right-click a message, selected text or image to quote it in a follow-up. Remove individual quotes above the input without losing your draft.",
      "Seven presets now use MiniMax M4 on the discount plan instead of Opus 5.5. Preset and new teammates default to the highest reasoning level their model supports.",
      "Expand model-provided thinking summaries in group chats. A live stream with heartbeats no longer times out after three minutes without text.",
      "The composer shows @paths as compact file or folder labels. Hover for the full path or click to edit.",
      "Handoff now defaults to unlimited rounds and turns. Open group info to see counts, switch to Standard or set a token budget. Work pauses for confirmation or repeated reports without progress.",
      "Fixed a handoff issue that asked you to reply when a teammate needed to decide. Select Continue to recheck a paused delivery without repeating the work.",
    ],
  },
  {
    version: "0.0.22",
    highlights: [
      "In group chats, each teammate now keeps the conversation history that fits their model. Older messages are condensed only when needed.",
      "Long tasks can continue beyond 16 tool rounds or 32 calls. You can still stop work at any time.",
      "If a reply is cut off, StarAI can try again without running incomplete tool calls. Teammates can see whose reply is missing.",
    ],
  },
  {
    version: "0.0.21",
    highlights: [
      "Create AI teammates with their own knowledge and memory, or start with a team for pixel art music videos or short dramas.",
      "Mention teammates, share images and track assignments in group chats. Resume work after a pause.",
      "Preview voices, generate narration and music, or add sound to videos in chat. StarAI asks you to confirm the cost before paid generation.",
      "Combine different reference media for video generation and wait up to 60 minutes for longer jobs.",
    ],
  },
  {
    version: "0.0.20",
    highlights: [
      "StarAI now receives updated model context limits, default Studio image and video models, and recommended models directly from the relay. Gemini groups default to a 1M context window, and recommended models appear pinned in the model dropdown with a flame badge.",
      "Long conversations now stay smooth when scrolling up or down, recycling off-screen content while keeping readable text in place instead of flashing blank.",
      "Plain filenames mentioned in chat are verified against the active session workspace before becoming clickable links, leaving missing or ambiguous names as plain text.",
    ],
  },
  {
    version: "0.0.18",
    highlights: [
      "Preview local documents right from chat, even without an open project. DOCX, XLSX, PPTX, PDF, CSV, TSV and Markdown work offline.",
      "Flip through PDFs and slides or switch worksheets. Word and PowerPoint use simplified layouts. Open files in your default app for the original layout.",
    ],
  },
  {
    version: "0.0.16",
    highlights: [
      "Use the built-in Grok Imagine 1.5 skill with your StarAI account to request 720p video in landscape (16:9), portrait (9:16), or square (1:1).",
      "If your sign-in expires before a message is processed, StarAI renews it and retries once. Sign-in errors now explain how to reconnect.",
    ],
  },
  {
    version: "0.0.15",
    highlights: [
      "Fixed failures when AI proposes or looks up global preferences. New preferences still need your confirmation in Memory settings.",
    ],
  },
  {
    version: "0.0.14",
    highlights: [
      "If your selected StarAI model disappears after a connection issue, StarAI refreshes the model list before sending your message without switching groups.",
      "New profiles let AI save memories in Agent mode by default. Your existing settings stay the same.",
      "On macOS, the close button in the generated image viewer no longer overlaps the window controls.",
    ],
  },
  {
    version: "0.0.13",
    highlights: [
      "You can now send images to all StarAI chat models by default, including newly added models. Image understanding depends on the model.",
    ],
  },
  {
    version: "0.0.12",
    highlights: [
      "Network and temporary provider errors are now retried until the reply succeeds or you press Stop. Turn this off in settings to return to at most 10 retries.",
      "Memories are stored as Markdown files, and the memory tool adds per-project daily notes and a scratchpad. Existing memories load unchanged.",
      "The AI can save memories only in Agent mode.",
    ],
  },
  {
    version: "0.0.11",
    highlights: [
      "Package versions and commands in chat stay plain text. A web link labeled with a filename now opens the web page, not a file search.",
      "File links open the intended file and line, including files on Windows network shares and files with @ or # in their names.",
      "Only complete conversation links open or attach a chat. A conversation link embedded in a web address no longer selects a chat.",
    ],
  },
  {
    version: "0.0.10",
    highlights: [
      "At startup, StarAI prompts you to update only if your installed version is below the minimum supported version.",
      "StarAI prefers the gpt顶级渠道 channel for GPT, even when its name has a suffix such as -Pro.",
      "Agent runs can pick up where they left off after an interruption. Runs you stop yourself stay stopped.",
      "Your reading position stays fixed as new thinking text streams in.",
    ],
  },
  {
    version: "0.0.9",
    date: "2026-12-10",
    highlights: [
      "At startup, StarAI prompts you to update only if your installed version is below the minimum supported version.",
      "StarAI prefers the gpt顶级渠道 channel for GPT, even when its name has a suffix such as -Pro.",
      "Agent runs can pick up where they left off after an interruption. Runs you stop yourself stay stopped.",
      "Your reading position stays fixed as new thinking text streams in.",
    ],
  },
  {
    version: "0.0.8",
    highlights: [
      "Fixed recurring context loss when reopening or resuming long sessions after interruptions: orphaned internal system rows no longer drift to the end of history, compaction checkpoints now anchor strictly to durable non-system messages, and previously affected sessions auto-heal on reload.",
      "Raised StarAI Claude groups' default reasoning effort to high, cleaned residual StarAI persona text from Claude channel system prompts so the official Claude Code identity stands alone, and added automatic 2000 px downscaling with coordinate-scale notes and content-hash caching when Anthropic/Claude requests exceed 20 images.",
    ],
  },
  {
    version: "0.0.7",
    highlights: [
      "New chats default to Agent mode with an upgraded autonomous end-to-end execution prompt, the default context window rises to 256K with renamed StarAI provider compatibility, and Claude channels use the official Claude Code CLI identity prompt.",
      "Upgraded Computer Use with visual diffing, zoom crops, micro-batching, OS-native OCR Set-of-Marks, and isolated Windows mouse input; refreshed internal icons in StarAI aurora duotone with polished Windows window chrome, humanized error guidance, and persistent sidebar ordering.",
      "Fixed streaming auto-scroll pulling readers back down when scrolling up, preserved Windows backslashes in Markdown file links and images, removed the redundant mode status bar above the composer, and fixed Goal continuation loops.",
    ],
  },
  {
    version: "0.0.6",
    highlights: [
      "StarAI domestic model groups now use a 1M context window and default to max reasoning, clamped to supported levels. Other groups retain their previous context limits and reasoning defaults.",
      "Goal runs can try up to three alternative approaches after a blocker while respecting the remaining budget. Follow-up messages can replace a blocked run, and blocked status no longer occupies the composer.",
      "Scheduled task unread indicators now appear consistently in the sidebar and task list, and clear when you view the run.",
    ],
  },
  {
    version: "0.0.5",
    highlights: [
      "New chats default to Goal mode and stay in Goal mode after finishing, stopping, or removing a run, surfacing final summaries outside collapsed steps while keeping the status bar quiet until intervention is needed; scratch and non-project directory links now open, reveal, and copy directly in the OS file manager.",
      "Upgraded Computer Use desktop control with app launching, Set-of-Marks element overlays, HiDPI coordinate mapping, Windows elevation guidance, human-like curved mouse movement on Windows and macOS, plus macOS Chrome/Electron web accessibility and clearer capture diagnostics.",
    ],
  },
  {
    version: "0.0.4",
    highlights: [
      "Drop files anywhere on the chat surface, auto-render inline images in large Markdown previews, and search project files in File Manager with a 20 MiB preview limit.",
      "Bundled the OpenCode theme and refined sidebar styling and reasoning-level slider motion; StarAI Claude groups default to medium reasoning, and new tasks open in the active session's project.",
    ],
  },
  {
    version: "0.0.3",
    highlights: [
      "Search the web and read public webpages for free in any chat. No search API key is required.",
    ],
  },
  {
    version: "0.0.2",
    highlights: [
      "New chats inherit the latest conversation’s group and model. Switch projects from the composer.",
      "Local memory is on by default. AI writes still require permission, and saved preferences are respected.",
    ],
  },
  {
    version: "0.0.1",
    date: "2026-11-26",
    highlights: [
      "Sign in with StarAI to choose models by service and billing group. New chats default to full automation.",
    ],
  },
];
