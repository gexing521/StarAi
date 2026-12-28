<p align="center">
  <img src="apps/desktop/build/icon.png" alt="StarAI" width="88" />
</p>

<h1 align="center">StarAI Desktop</h1>

<p align="center">
  <strong>Local-First AI Workspace · Multi-Agent Team Relay · Multimodal Creative Studio · Hybrid Computer Use</strong>
</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="https://starlinkaisite.com/download"><strong>Download StarAI</strong></a> ·
  <a href="https://github.com/gexing521/StarAi/releases/latest">Release Notes</a> ·
  <a href="https://github.com/gexing521/StarAi/issues">Report an Issue</a>
</p>

---

**StarAI Desktop** is an all-in-one, local-first AI desktop client built for software engineering, document workflows, multi-agent team collaboration, multimodal media creation, and desktop automation. Open any local folder—or connect to a remote Linux workspace over SSH—and work seamlessly with autonomous coding agents, specialized AI employee teams, 4K image/video/audio generation tools, and hybrid visual computer control in one native application.

## Capability Overview

| Domain | Highlights |
| --- | --- |
| **Workspace & Coding Agent** | Agent / Goal / Plan modes, long-horizon execution with interruption recovery, `@path` mentions, Git worktree isolation, line-level diff review, and SSH remote workspaces |
| **Star Agent & Star Team** | Custom AI employees with independent memory & skills, built-in product/engineering/creative team presets, goal-driven team planning, unlimited relay collaboration, and leader QA review |
| **Multimodal AI Studio** | Built-in 4K text/reference image generation & editing, multi-aspect AI video generation (up to 60-min tasks), voiceover dubbing, music synthesis, and two-way Live Voice calls |
| **Computer Use & Web** | Accessibility + native OS OCR + Set-of-Mark (`[1]`, `[2]`) visual badges + Zoom + human-like cursor control with instant takeover; built-in key-free web search, web reader, and controlled browser |
| **Multi-Model Gateway** | One login for Claude, GPT, Gemini, Grok, and flagship Chinese models with **256K–1M** context windows & adaptive thinking effort, plus BYOK OpenAI/Anthropic endpoints and local Ollama/vLLM |
| **File Preview & Performance** | Side-panel offline preview for code, Markdown, PDF, DOCX, XLSX, PPTX, CSV/TSV, paged large files, and streaming local audio/video; virtualized viewport scrolling for long media-rich chats |
| **Memory, Automations & MCP** | Auditable Markdown memory & project daily notes, scheduled tasks targeting chats or groups, slash-command Skills, MCP Server marketplace, and UI plugin extensions |

---

## Core Capabilities

### 1. Local-First Coding & Project Workspace Agent

- **Agent, Goal, and Plan Modes**: Align on architecture and step-by-step plans in **Plan** mode before touching files, or delegate end-to-end implementation, verification, and troubleshooting in **Agent** / **Goal** modes without artificial turn or tool-call caps.
- **Resilient Execution & Edit Recovery**: Interrupted turns resume cleanly from their last checkpoint (while honoring explicit manual stops). Rejected or conflicting file edits automatically self-heal within the active turn, and streaming checkpoints preserve partial replies across restarts.
- **Rich `@` References & Quote Replies**: Reference files, directories, or subagents directly with compact `@path` chips; right-click any message, text selection, or image to quote and ask targeted follow-up questions without overwriting your draft.
- **Built-in Multi-Format Side-Panel Preview**: Inspect project outputs without leaving the conversation—offline rendering for source code, Markdown (with inline large images, Mermaid diagrams, and KaTeX math), **PDF**, **DOCX**, **XLSX**, **PPTX**, and **CSV/TSV**, plus paged reading for multi-megabyte files and range-streamed local audio/video playback.
- **Git Worktrees & SSH Remote Workspaces**: Isolate experimental agent changes in dedicated Git worktrees with reversible hunk-level diffs, or pair with a headless `pi-host` over SSH to run workspace reads, edits, and terminal commands directly on remote servers.

### 2. Star Agent & Star Team (Multi-Agent Collaboration)

- **Dedicated AI Employees (`Star Agent`)**: Create persistent AI employees with custom personas, tool permission presets, skills, preferred models, maximum supported thinking effort, and isolated memories—or start immediately with built-in presets across Product, Architecture, Engineering, UX Design, and Short-Drama / Pixel-MV production.
- **Project-Scoped Team Planning (`Star Team`)**: Describe a goal and attach reference files; StarAI proposes a tailored team roster and division of labor inside your selected project for confirmation before work begins. You can also upgrade any 1:1 conversation into a group chat with full history preserved.
- **Autonomous Relay & Quality Gate**: Team members hand off tasks automatically, maintain independent per-model context windows with smart compaction, expose expandable thinking summaries, and validate real output artifacts. Team leaders perform read-only QA reviews before final delivery, while you retain full control over Token budgets, pause/resume review, and interactive Q&A cards.

### 3. Integrated Multimodal Creative Studio (Image · Video · Audio · Music)

Sign in to your StarAI account to unlock full multimodal generation out of the box—no separate third-party media API keys required, with upfront cost confirmation before paid tasks run:

- **4K Image Generation & Refinement**: Generate illustrations, UI assets, posters, and character sheets from text or multiple reference images; include `4K` in your prompt on supported models for native ultra-high-resolution output while preserving original image formats on download and quote.
- **AI Video Synthesis**: Turn still frames, multi-image references, or scripts into cinematic clips across landscape (`16:9`), portrait (`9:16`), and square (`1:1`) aspect ratios (including built-in Grok Imagine video workflows), with background tracking for long renders up to 60 minutes.
- **Voiceover, Music & Live Voice**: Preview voice timbres inline, synthesize narration dubbing and original background music, add soundtracks to generated videos, or talk hands-free with low-latency bidirectional **Live Voice** calls.

### 4. Hybrid Computer Use & Built-in Web Research

- **Hybrid Visual Desktop Control (`Computer Use`)**: Operates macOS and Windows desktop applications by combining the native OS Accessibility tree, offline OS OCR text detection, numbered **Set-of-Mark (SoM)** visual overlays, `0..1000` normalized coordinates with region **Zoom** cropping, Open Skydive navigation previews, visual-diff stall detection, and smooth human-like cursor trajectories. Take over the mouse or keyboard at any moment—StarAI pauses immediately and re-observes the live screen when you resume.
- **Zero-Config Web Search & Browser Automation**: Search live information and read clean web page text in any chat without configuring external search API keys, operate interactive web apps via the built-in browser panel, and render rich interactive HTML/SVG visualizations inline (**Generative UI**).

### 5. Unified Multi-Model Hub & Ultra-Long Context

- **Curated StarAI Model Channels**: Access Claude, GPT, Gemini, Grok, and leading Chinese foundation models organized by service tier and billing group, with live server-pushed context limits, flame-badged recommended models, **256K to 1M token** context windows, automatic credential renewal, and continuous auto-retry across transient network or upstream errors.
- **Bring Your Own Key & Local LAN Models**: Connect custom OpenAI-compatible or Anthropic-compatible endpoints, client-certificate enterprise gateways, or local inference servers such as **Ollama**, **vLLM**, and **LM Studio** on your machine or LAN.

### 6. Persistent Memory, Scheduled Automations & Plugin / MCP Ecosystem

- **Human-Readable Markdown Memory**: Stores global preferences (with user confirmation safeguards) and project-scoped daily notes and scratchpads as plain Markdown files you can inspect and edit anytime.
- **Scheduled Automations**: Schedule recurring inspections, reports, or maintenance prompts delivered to individual sessions or **Star Team** group chats—queuing politely behind active turns and surfacing unread completion badges in the sidebar.
- **Skills, Plugins & MCP Marketplace**: Invoke reusable workflows via `/` slash commands, distill successful group collaborations into new Skills, install community servers from the **MCP Marketplace**, or extend the UI and agent runtime with sandboxed plugins.

### 7. Native Performance & Frictionless In-App Updates

- **Rust + Electron Hybrid Architecture**: Powered by a native Rust core sidecar (`pi-desktop-host-core`) for fast session indexing, SQLite/JSONL persistence, and safe process supervision, paired with bidirectional offscreen viewport recycling so thousand-message multimodal chats stay responsive.
- **In-app differential updates**: Windows (NSIS), installed macOS apps (Apple Silicon and Intel), and Linux (AppImage) support background `.blockmap` downloads and restart to update. On macOS, choose **Restart to update** if administrator approval is required. If an update fails, retry or open the official download page.

If you're using an ad-hoc signed macOS build of 0.0.30 or earlier, install the first upgrade manually. Keeping the same signing identity across releases helps preserve permissions. When that identity changes, macOS may ask you to grant Accessibility, Screen Recording or Microphone access again.

---

## Download & Install

Get the latest installer from the **[official StarAI download page](https://starlinkaisite.com/download)**, or pick the matching package under **Assets** on **[GitHub Releases](https://github.com/gexing521/StarAi/releases/latest)**:

| Platform | Package to Choose | Notes |
| --- | --- | --- |
| **Windows (x64)** | `StarAI-Setup-…exe` / `StarAI-Portable-…exe` | `Setup` supports full in-app background auto-updates; `Portable` runs without installation |
| **macOS** | `StarAI-…-arm64.dmg` (Apple Silicon) / `StarAI-…-x64.dmg` (Intel) | Open the `.dmg`, drag **StarAI** to `Applications`; subsequent releases update directly in-app |
| **Linux** | `StarAI-…-linux-x86_64.AppImage` / `arm64.AppImage` / `.deb` / `.rpm` | `AppImage` supports in-app updates; `.deb` and `.rpm` integrate with system package managers |

---

## Quick Start

1. **Connect Models**: Launch StarAI and sign in to your **StarAI** account (enabling chat models, web search, and multimodal Studio tools in one step), or add custom providers under **Settings → Models**.
2. **Work on a Local or Remote Project**: Open a project folder and try an exploratory prompt:
   > *"Read this repository's architecture and README, explain how data flows from the UI to the backend, and list how to run tests—don't modify any files yet."*
3. **Launch a Multi-Agent Team (`Star Team`)**: Switch to **Star Team**, describe a feature or creative production goal with attached specs/assets, review the proposed team plan in your project, and let the agents collaborate to deliver verified artifacts.
4. **Create Media in Chat**: Attach a reference image or script and ask:
   > *"Generate a 4K cyberpunk key visual from this sketch, then turn it into a 5-second 16:9 video with a slow camera push-in and ambient synth music."*

---

## Privacy & Security Boundaries

- **Local-First Ownership**: Your workspace files, SQLite/Markdown histories, and project memories stay in the local directories you configure (relocatable anytime in **Settings → Storage**).
- **Encrypted Credentials**: Provider keys, OAuth tokens, and remote host secrets are protected through the operating system keychain (`safeStorage`) in the main process and are never exposed to renderer views.
- **Explicit Consent Gates**: Destructive commands, external links, paid multimodal generations, global memory writes, and **Computer Use** desktop sessions respect explicit permission boundaries and instant user stop/takeover controls. When using cloud models, prompts and task-relevant context are sent only to the selected model provider.

---

## Build from Source

Prerequisites: **Node.js >= 22.19**, **pnpm >= 10**, and **Rust (stable toolchain)**.

```bash
# Install workspace dependencies
pnpm install

# Start the desktop client in development mode (builds workspace deps + Rust host-core)
pnpm dev

# Run workspace typechecks, unit tests, and Rust host-core tests
pnpm typecheck
pnpm test

# Package a production installer for the current OS
pnpm dist
```

---

## Feedback, Release Status & License

- **Issues & Bug Reports**: Open an issue on [GitHub Issues](https://github.com/gexing521/StarAi/issues) with your StarAI version, OS/architecture, and reproduction steps.
- **Release Line**: Current active release series is **0.0.x** (see in-app **Settings → Info → Release Notes** or [GitHub Releases](https://github.com/gexing521/StarAi/releases/latest)).
- **Credits & License**: StarAI Desktop is built upon [PI-Desktop](https://github.com/vastsa/PI-Desktop) and distributed under the [GNU Lesser General Public License v3.0](LICENSE).
