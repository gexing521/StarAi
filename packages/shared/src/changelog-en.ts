import type { ChangelogEntry } from "./changelog.js";

export const enEntries: ChangelogEntry[] = [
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
