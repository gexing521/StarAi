"use strict";

// Adapted from pi-memory's localDateStr, isValidDailyDate and line-preserving
// scratchpad helpers. This module never resolves a journal key as a file path.
function localDateStr(date = new Date()) {
  const pad2 = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function isValidDailyDate(value) {
  if (typeof value !== "string" || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(0);
  parsed.setUTCFullYear(year, month - 1, day);
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

function isJournalKey(value) {
  return value === "scratchpad" || (typeof value === "string" && value.startsWith("daily/") && isValidDailyDate(value.slice(6)));
}

// Keep free-form panel notes, comments and section headings verbatim. Items
// are numbered from one in document order, including completed items.
const checkbox = /^- \[([ xX])\] (.+?)\r?$/;
function scratchpadItems(content) {
  const items = [];
  for (const line of content.split("\n")) {
    const match = line.match(checkbox);
    if (match) items.push({ item: items.length + 1, done: match[1] !== " ", text: match[2] });
  }
  return items;
}

function scratchpadAdd(content, text) {
  return `${content || "# Scratchpad\n"}\n- [ ] ${text}`;
}

function scratchpadToggle(content, item, done) {
  let index = 0;
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(checkbox);
    if (!match || ++index !== item) continue;
    if ((match[1] !== " ") === done) return content;
    lines[i] = lines[i].replace(/^- \[[ xX]\]/, done ? "- [x]" : "- [ ]");
    return lines.join("\n");
  }
  return null;
}

function scratchpadClearDone(content) {
  const kept = content.split("\n").filter((line) => {
    const match = line.match(checkbox);
    return !match || match[1] === " ";
  });
  // The store requires non-empty, trimmed content; keep an editable empty pad.
  return kept.join("\n").trim() || "# Scratchpad";
}

module.exports = { localDateStr, isValidDailyDate, isJournalKey, scratchpadItems, scratchpadAdd, scratchpadToggle, scratchpadClearDone };
