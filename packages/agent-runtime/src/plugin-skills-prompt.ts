import type { PluginSkillDef } from "./plugin-skills.js";

export type { PluginSkillDef };

export const SKILL_TOOL_NAME = "Skill";
export const SKILL_SECTION_PREFIX = "skill:";

const SKILLS_HEADER = [
  "# Skills",
  "",
  `Load a skill with the \`${SKILL_TOOL_NAME}\` tool using its exact id. Honor explicit requests. For other work, select only the most specific relevant skill when its workflow adds value. Avoid overlapping playbooks and routine setup for small edits. Reuse instructions already loaded for this task. A catalog entry is a hint. Load the body only when needed.`,
].join("\n");

const FULL_CATALOG_LIMIT = 20;
const RELEVANT_LIMIT = 6;

// Rank descriptions only. Access, explicit /skill invocations and the Skill
// tool's complete list of IDs remain independent of this optimization.
function terms(text: string): Set<string> {
  const words = new Set<string>();
  const segmented = text.toLowerCase().replace(/\p{Script=Han}+/gu, " $& ");
  for (const [word] of segmented.matchAll(/[\p{L}\p{N}]{2,}/gu)) {
    if (/^\p{Script=Han}/u.test(word)) {
      for (let i = 1; i < word.length; i++) words.add(word.slice(i - 1, i + 1));
    } else if (word.length >= 3 && !/^(the|and|for|use|this|with|from|that|when|you|can|are|how)$/.test(word)) {
      words.add(word);
    }
  }
  return words;
}

/** Return the previous selection by identity when only the wording changed.
 * Idle runtimes keep just the IDs, never a copy of the user request. */
export function selectSkillDescriptions(
  skills: readonly PluginSkillDef[], query: string, previous: readonly string[] = [],
): readonly string[] {
  if (skills.length <= FULL_CATALOG_LIMIT || !query) return previous.length ? [] : previous;
  const text = query.slice(0, 8192);
  const words = terms(text.replace(/\/skill:[\w./-]+/g, " "));
  const mentions = new Set(Array.from(text.matchAll(/[\w./-]+/g), m => m[0]));
  const score = (value: string) => {
    let hits = 0;
    for (const term of terms(value)) if (words.has(term)) hits++;
    return hits;
  };
  const ranked = skills.map(skill => ({
    id: skill.id,
    score: mentions.has(skill.id) ? Infinity :
      3 * score(skill.id.slice(skill.id.lastIndexOf("/") + 1) + " " + skill.name) + score(skill.description ?? ""),
  })).filter(row => row.score > 0).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const ids = ranked.slice(0, RELEVANT_LIMIT).map(row => row.id).sort();
  return ids.length === previous.length && ids.every((id, i) => id === previous[i]) ? previous : ids;
}

/** Stable entry identities let Pi append only changed or revoked sections. */
export function pluginSkillsPromptSections(skills: readonly PluginSkillDef[], selected: readonly string[] = []): Record<string, string> {
  if (!skills.length) return {};
  const sorted = [...skills].sort((a, b) => a.id.localeCompare(b.id));
  return Object.fromEntries([
    ["skills", SKILLS_HEADER],
    ...sorted.map(skill => {
      const description = skills.length <= FULL_CATALOG_LIMIT || selected.includes(skill.id) ? skill.description?.trim() : undefined;
      const name = skill.name === skill.id ? "" : " — " + skill.name;
      return [SKILL_SECTION_PREFIX + skill.id, `- \`${skill.id}\`${name}${description ? ": " + description : ""}`];
    }),
  ]);
}

export function pluginSkillsPrompt(skills: readonly PluginSkillDef[], selected: readonly string[] = []): string | undefined {
  if (!skills.length) return undefined;
  const [header, ...entries] = Object.values(pluginSkillsPromptSections(skills, selected));
  return header + "\n\n" + entries.join("\n");
}
