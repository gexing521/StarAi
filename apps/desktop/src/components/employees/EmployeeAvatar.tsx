import { useState } from "react";
import {
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  employeeAvatarUrl,
  normalizeEmployeeAvatarImage,
  starterPortrait,
  type EmployeeAvatarTone,
  type SessionSummary,
} from "@pi-desktop/shared";
import { cx } from "../ui";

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
  if (session.sessionKind === "employee" && session.employeeId) {
    const tone = defaultEmployeeAvatarTone(session.employeeId);
    const glyph =
      defaultEmployeeAvatarGlyph(session.title, session.employeeId);
    return (
      <span className="sidebar-session-identity" data-session-kind="employee">
        <EmployeeAvatar employeeId={session.employeeId} tone={tone} glyph={glyph} size="xs" />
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
