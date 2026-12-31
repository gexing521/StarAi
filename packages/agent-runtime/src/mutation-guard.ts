import {
  BASH_PATCH_FAILURE_KEY, isPatchCommand, MAX_MUTATION_RECOVERY_FAILURES,
  mutationTerminationAdvice, mutationTerminationMessage, RECOVERABLE_MUTATION_ERROR_CODES,
} from "./mutation-recovery.js";

type FailureHistory = { attempts: number; graces: Set<string> };
type MutationResult = { ok: boolean; isError?: boolean; errorCode?: string; denied?: boolean };
export type MutationTermination = {
  kind: "edit" | "patch-command";
  target: string;
  lastErrorCode?: string;
};

export function mutationTerminationError({ kind, target, lastErrorCode }: MutationTermination) {
  return {
    code: "MUTATION_RETRY_BUDGET_EXHAUSTED",
    message: mutationTerminationMessage(kind, target, lastErrorCode),
    retriable: true,
    details: {
      kind,
      ...(lastErrorCode ? { lastErrorCode } : {}),
      recovery: mutationTerminationAdvice(kind, lastErrorCode),
    },
  };
}

type Recovery = { hint: string; termination?: never } | { termination: MutationTermination; hint?: never };
const NO_RETRY = new Set(["PERMISSION_DENIED", "TOOL_DENIED", "TOOL_ABORTED", "TURN_ABORTED"]);

/**
 * Keep correction inside the executing agent's tool loop. Host errors keep
 * their original details. Only the model sees these additional next steps.
 */
export class MutationGuard {
  private readonly failures = new Map<string, FailureHistory>();

  observe(
    tool: string, args: Record<string, unknown> | undefined, canonicalPath: string | undefined,
    result: MutationResult, owner = "parent",
  ): Recovery | undefined {
    if (result.denied || NO_RETRY.has(result.errorCode ?? "")) return;
    const patch = tool === "Bash" && isPatchCommand(args?.command);
    const identity = patch ? BASH_PATCH_FAILURE_KEY : canonicalPath;
    if (!identity) return;
    const key = `${owner}\0${identity}`;
    if (result.ok && !result.isError) {
      this.failures.delete(key);
      return;
    }
    if (!patch && (tool !== "Edit" || typeof args?.path !== "string" || !args.path)) return;
    const kind = patch ? "patch-command" : "edit";
    const code = result.errorCode;
    const history = this.failures.get(key) ?? { attempts: 0, graces: new Set<string>() };
    this.failures.set(key, history);
    if (code && RECOVERABLE_MUTATION_ERROR_CODES.has(code) && !history.graces.has(code)) {
      history.graces.add(code);
    } else {
      history.attempts++;
    }
    if (history.attempts >= MAX_MUTATION_RECOVERY_FAILURES) {
      return { termination: {
        kind, target: typeof args?.path === "string" && !patch ? args.path : "the patch command",
        ...(code ? { lastErrorCode: code } : {}),
      } };
    }

    if (history.attempts >= 3) {
      const strategy = patch
        ? "Check the working tree for partial changes, then use a targeted Edit instead of another shell patch."
        : "Read the current target lines. Verify what is already applied. Make one small, non-overlapping change at a time with a fresh tag. If ops syntax keeps failing, use only path, old_string and new_string with one unique exact match.";
      return { hint: `Change strategy and continue this task in the same turn. ${strategy} Do not repeat the rejected payload or overwrite unrelated changes.` };
    }
    return { hint: mutationTerminationAdvice(kind, code) };
  }

  clear(owner?: string): void {
    if (owner === undefined) return this.failures.clear();
    for (const key of this.failures.keys()) {
      if (key.startsWith(`${owner}\0`)) this.failures.delete(key);
    }
  }
}
