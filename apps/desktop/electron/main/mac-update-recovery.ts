import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The helper runs after Electron exits. If the next launch is still the same
// version, the handoff did not upgrade this installation. Never use this hint
// for admission or as a source of installer paths or versions.
function attemptPath(userData: string) {
  return join(userData, "starai-mac-update-attempt");
}

export function recordMacUpdateAttempt(userData: string, version: string): void {
  const path = attemptPath(userData);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, version, { mode: 0o600 });
  renameSync(temp, path);
}

export function consumeMacUpdateAttempt(userData: string, version: string): boolean {
  const path = attemptPath(userData);
  try {
    const previous = readFileSync(path, "utf8");
    rmSync(path, { force: true });
    return previous === version;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    console.warn("Unable to clear macOS update attempt:", (error as NodeJS.ErrnoException).code);
    // An unreadable handoff must not trigger an unattended restart loop.
    return true;
  }
}
