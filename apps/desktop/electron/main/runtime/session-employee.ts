import { employeeProfileFromSubagentRecord, type UserSubagentRecord } from "@pi-desktop/shared";
import { automaticEmployeeRole } from "../../../common/employee-routing";
import type { HostProcess } from "../host-process";
import type { GroupOrchestratorDeps } from "../services/group-orchestrator";

export function groupEmployeeOverrides({ employee, overridePin, overrideThinking }:
  Parameters<GroupOrchestratorDeps["resolveEmployeeLaunch"]>[0]) {
  return {
    mode: "agent" as const,
    ...(overridePin ?? {}),
    thinkingLevel: overrideThinking,
    employeeRole: automaticEmployeeRole(employee),
  };
}

export async function loadSessionEmployee(
  host: Pick<HostProcess, "call">,
  session: { sessionKind?: string; employeeId?: string },
) {
  if (session?.sessionKind !== "employee" || typeof session.employeeId !== "string") return null;
  const id = session.employeeId.trim();
  if (!id) return null;
  try {
    const result = await host.call<{ subagent?: UserSubagentRecord | null; body?: string }>("agents.read", { id });
    if (result?.subagent) {
      return { profile: employeeProfileFromSubagentRecord(result.subagent), body: result.body ?? "" };
    }
  } catch {
    // Preserve the existing direct-session fallback if the employee is no longer readable.
  }
  return null;
}
