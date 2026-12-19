import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { Type } from "typebox";

const MAX_OUTPUTS = 16;

export function shellFileParameters(localAgent: boolean, min: number, max: number) {
  return {
    timeout: Type.Optional(Type.Number({
      minimum: min,
      // Accept millisecond-shaped input; the runtime still enforces the seconds ceiling.
      maximum: 100_000_000,
      description: `Optional command timeout in seconds from 1 to ${max}; defaults to 60 seconds.`,
    })),
    ...(localAgent ? {
      outputFiles: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 512 }), {
        maxItems: MAX_OUTPUTS,
        description: "For a foreground command creating deliverables, declare their exact workspace-relative or session scratch paths. Verify the returned outputFiles before linking. Never replay a command just to register a file.",
      })),
    } : {}),
  };
}

function contains(root: string, path: string) {
  const rel = relative(root, path);
  return !!rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Only inspect metadata after the authorized command succeeds. A declared
 * output is a location hint, not a read permission or a proof of authorship. */
export async function shellOutputReceipt(
  content: unknown, declared: unknown, started: number, project?: string, scratch?: string,
): Promise<unknown> {
  if (!Array.isArray(declared) || !declared.length || declared.length > MAX_OUTPUTS ||
      !content || typeof content !== "object" || !("exitCode" in content) || content.exitCode !== 0 ||
      "backgroundTaskId" in content || "job" in content) return content;
  const roots = [project, scratch].filter((root): root is string => !!root && isAbsolute(root));
  const base = roots[0];
  if (!base) return content;
  const targets = new Map<string, string>();
  for (const value of declared) {
    if (typeof value !== "string" || !value || value.length > 512 || /[\p{Cc}]/u.test(value) ||
        /^(?:[\\/]{2}|~)/.test(value) || value.split(/[\\/]/).includes("..") ||
        value.replace(/^[a-z]:[\\/]/i, "").includes(":")) continue;
    const path = resolve(base, value);
    const root = roots.find(dir => contains(dir, path));
    if (root && path.length <= 512) targets.set(path, root);
  }
  const verified = await Promise.all([...targets].map(async ([path, root]) => {
    try {
      const [realRoot, target] = await Promise.all([realpath(root), realpath(path)]);
      if (!contains(realRoot, target)) return;
      const info = await stat(target);
      if (info.isFile() && info.mtimeMs >= started - 1000 && info.mtimeMs <= Date.now() + 1000) return path;
    } catch {
      // Absence and access failures are both unverified. Never expose OS details.
    }
  }));
  const outputFiles = verified.filter((item): item is string => item !== undefined);
  return {
    ...content, outputFiles,
    ...(outputFiles.length !== new Set(declared).size ? {
      outputNotice: "Some declared files could not be verified. Check their actual paths before claiming delivery. Do not repeat the command automatically.",
    } : {}),
  };
}
