import { useEffect, useMemo } from "react";
import {
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  type EmployeeAvatarTone,
  type EmployeeProfile,
  type SessionSummary,
} from "@pi-desktop/shared";
import { useEmployeesStore } from "../../stores/employees-store";
import { cx } from "../ui";

export type AvatarMemberLike = {
  id: string;
  displayName: string;
  avatarTone?: EmployeeAvatarTone;
  avatarGlyph?: string;
};

export function EmployeeAvatar({
  tone,
  glyph,
  size = "md",
  title,
  className,
}: {
  tone: EmployeeAvatarTone;
  glyph: string;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  title?: string;
  className?: string;
}) {
  return (
    <span
      className={cx("emp-avatar", `emp-avatar--${size}`, `emp-tone-${tone}`, className)}
      title={title}
      aria-hidden={!title}
    >
      {glyph}
    </span>
  );
}

export function EmployeeAvatarCluster({
  members,
  size = "sm",
  max = 3,
  className,
}: {
  members: readonly AvatarMemberLike[];
  size?: "xs" | "sm" | "md";
  max?: number;
  className?: string;
}) {
  const visible = members.slice(0, max);
  const extra = Math.max(0, members.length - visible.length);

  return (
    <span
      className={cx(
        "emp-avatar-cluster",
        size === "xs" && "emp-avatar-cluster--xs",
        className,
      )}
    >
      {visible.map((m) => (
        <EmployeeAvatar
          key={m.id}
          tone={m.avatarTone ?? defaultEmployeeAvatarTone(m.id)}
          glyph={m.avatarGlyph ?? defaultEmployeeAvatarGlyph(m.displayName, m.id)}
          size={size}
          title={m.displayName}
        />
      ))}
      {extra > 0 ? <span className="emp-avatar-cluster-more">+{extra}</span> : null}
    </span>
  );
}

export function SessionIdentityBadge({ session }: { session: SessionSummary }) {
  const isSpecial = session.sessionKind === "group" || session.sessionKind === "employee";
  const employees = useEmployeesStore((s) => s.employees);
  const loaded = useEmployeesStore((s) => s.loaded);

  useEffect(() => {
    if (isSpecial && !loaded) {
      void useEmployeesStore.getState().ensureLoaded();
    }
  }, [isSpecial, loaded]);

  const byId = useMemo(() => {
    const map = new Map<string, EmployeeProfile>();
    for (const emp of employees) map.set(emp.id, emp);
    return map;
  }, [employees]);

  if (session.sessionKind === "employee" && session.employeeId) {
    const emp = byId.get(session.employeeId);
    const tone = emp?.avatarTone ?? defaultEmployeeAvatarTone(session.employeeId);
    const glyph =
      emp?.avatarGlyph ?? defaultEmployeeAvatarGlyph(session.title, session.employeeId);
    return (
      <span className="sidebar-session-identity" data-session-kind="employee">
        <EmployeeAvatar tone={tone} glyph={glyph} size="xs" />
      </span>
    );
  }

  if (session.sessionKind === "group" && session.groupConfig?.memberIds?.length) {
    const members: AvatarMemberLike[] = session.groupConfig.memberIds.map((id) => {
      const emp = byId.get(id);
      return emp
        ? {
            id: emp.id,
            displayName: emp.displayName,
            avatarTone: emp.avatarTone,
            avatarGlyph: emp.avatarGlyph,
          }
        : {
            id,
            displayName: id,
            avatarTone: defaultEmployeeAvatarTone(id),
            avatarGlyph: defaultEmployeeAvatarGlyph(id, id),
          };
    });
    return (
      <span className="sidebar-session-identity" data-session-kind="group">
        <EmployeeAvatarCluster members={members} size="xs" max={3} />
      </span>
    );
  }

  return null;
}
