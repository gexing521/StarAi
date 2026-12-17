import { useEffect, useMemo, useState } from "react";
import {
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  employeeAvatarUrl,
  normalizeEmployeeAvatarImage,
  starterPortrait,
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
  avatarImage?: string;
};

export function EmployeeAvatar({
  tone,
  glyph,
  image,
  employeeId,
  size = "md",
  title,
  className,
}: {
  tone: EmployeeAvatarTone;
  glyph: string;
  image?: string;
  employeeId?: string;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  title?: string;
  className?: string;
}) {
  const primary = employeeAvatarUrl(image);
  const fallback = employeeId ? employeeAvatarUrl(starterPortrait(employeeId)) : undefined;
  const [failed, setFailed] = useState<{ primary?: string; fallback?: string }>();
  const src = primary && failed?.primary !== primary ? primary
    : fallback && failed?.fallback !== fallback && fallback !== primary ? fallback : undefined;
  const showImage = Boolean(src);

  return (
    <span
      className={cx(
        "emp-avatar",
        `emp-avatar--${size}`,
        `emp-tone-${tone}`,
        showImage && "emp-avatar--image",
        className,
      )}
      title={title}
      aria-hidden={!title}
    >
      {showImage ? (
        <img
          src={src}
          alt={title ?? ""}
          className="emp-avatar-img"
          draggable={false}
          onError={() => setFailed({ primary, fallback: src === fallback ? fallback : undefined })}
        />
      ) : (
        glyph
      )}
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
          image={m.avatarImage}
          employeeId={m.id}
          size={size}
          title={m.displayName}
        />
      ))}
      {extra > 0 ? <span className="emp-avatar-cluster-more">+{extra}</span> : null}
    </span>
  );
}

export function GroupAvatar({ title, image, size = "sm" }: {
  title: string;
  image?: string;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
}) {
  return (
    <EmployeeAvatar
      className="group-avatar"
      image={normalizeEmployeeAvatarImage(image)}
      glyph={defaultEmployeeAvatarGlyph(title, "group")}
      tone={defaultEmployeeAvatarTone(title || "group")}
      size={size}
    />
  );
}

export function SessionIdentityBadge({ session }: { session: SessionSummary }) {
  const isSpecial = session.sessionKind === "employee";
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
        <EmployeeAvatar employeeId={session.employeeId} tone={tone} glyph={glyph} image={emp?.avatarImage} size="xs" />
      </span>
    );
  }

  if (session.sessionKind === "group" && session.groupConfig?.memberIds?.length) {
    return (
      <span className="sidebar-session-identity" data-session-kind="group">
        <GroupAvatar title={session.title} image={session.groupConfig.avatarImage} size="xs" />
      </span>
    );
  }

  return null;
}
