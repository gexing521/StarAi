function parseSemverParts(raw: string): { core: number[]; pre: Array<number | string> } | null {
  const cleaned = raw.trim().replace(/^v/i, "").split("+")[0] ?? "";
  if (!cleaned) return null;
  const dash = cleaned.indexOf("-");
  const corePart = dash >= 0 ? cleaned.slice(0, dash) : cleaned;
  const prePart = dash >= 0 ? cleaned.slice(dash + 1) : "";
  const core = corePart.split(".").map((part) => Number.parseInt(part, 10));
  if (core.length === 0 || core.some((n) => !Number.isFinite(n))) return null;
  const pre = prePart
    ? prePart.split(".").map((part) => (/^\d+$/.test(part) ? Number.parseInt(part, 10) : part))
    : [];
  return { core, pre };
}

/** Compare two semver strings; returns >0 when `left` is newer than `right`. */
export function compareReleaseVersions(left: string, right: string): number {
  const a = parseSemverParts(left);
  const b = parseSemverParts(right);
  if (!a || !b) return left.localeCompare(right);
  const len = Math.max(a.core.length, b.core.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (a.core[i] ?? 0) - (b.core[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  const preLen = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < preLen; i += 1) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return x.localeCompare(y);
  }
  return 0;
}
