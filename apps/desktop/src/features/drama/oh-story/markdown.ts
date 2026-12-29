// Adapted from zenstory-ai/oh-story-dsh@30ed909 (MIT). See LICENSE.
interface MarkdownSection {
  readonly heading: string;
  readonly body: string;
  readonly offset: number;
}

export function levelTwoSections(content: string): MarkdownSection[] {
  const matches = [...content.matchAll(/^##\s+(.+)\s*$/gmu)];
  return matches.map((match, index) => {
    const start = (match.index ?? 0) + match[0].length;
    const end = matches[index + 1]?.index ?? content.length;
    return { heading: match[1] ?? "", body: content.slice(start, end), offset: match.index ?? 0 };
  });
}

export function bulletFields(body: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const match of body.matchAll(/^[^\S\r\n]*[-*][^\S\r\n]+([^：:\r\n]+)[：:](.*)$/gmu)) {
    const rawKey = match[1]?.trim() ?? "";
    let rawValue = match[2]?.trim() ?? "";
    const wrappedColon = (rawKey.startsWith("**") && !rawKey.endsWith("**") && rawValue.startsWith("**"))
      || (rawKey.startsWith("__") && !rawKey.endsWith("__") && rawValue.startsWith("__"));
    if (wrappedColon) rawValue = rawValue.slice(2).trim();
    const key = rawKey.replace(/^(?:\*\*|__)+|(?:\*\*|__)+$/gu, "").trim();
    if (key !== "" && rawValue !== "") fields.set(key, rawValue);
  }
  return fields;
}

export function firstField(fields: ReadonlyMap<string, string>, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = fields.get(name);
    if (value !== undefined && value !== "") return value;
  }
  return undefined;
}

export function quoteUnderHeading(body: string, heading: string): string | undefined {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`^###\\s+${escaped}\\s*$([\\s\\S]*?)(?=^###\\s+|(?![\\s\\S]))`, "imu").exec(body);
  if (match?.[1] === undefined) return undefined;
  const lines = match[1].split(/\r?\n/u)
    .filter((line) => /^\s*>/u.test(line))
    .map((line) => line.replace(/^\s*>\s?/u, "").trimEnd());
  const value = lines.join("\n").trim();
  return value === "" ? undefined : value;
}

export function seconds(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = /([0-9]+(?:\.[0-9]+)?)\s*(?:s|秒)/iu.exec(value);
  if (match?.[1] === undefined) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}
