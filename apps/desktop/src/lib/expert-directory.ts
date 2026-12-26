import { findEmployeeStarterPreset, isRetiredStarter, type EmployeeProfile } from "@pi-desktop/shared";

export const EXPERT_CATEGORIES: readonly string[] = [
  "product", "engineering", "design", "research", "writing", "direction", "visual", "production", "operations", "general",
];

const specialties = new Map([
  ["linche-designer", "design"],
  ["luoyin-mv", "direction"], ["shenyan-director", "direction"],
  ["tangli-pixel", "visual"], ["moran-art", "visual"], ["guchuan-board", "visual"],
  ["jianglv-sound", "production"], ["qifan-motion", "production"],
  ["yinxing-video", "production"], ["luzhou-editor", "production"],
]);

/** Project old starter metadata into specialties. Never change the file or the tool grants. */
export function expertCategory(profile: Pick<EmployeeProfile, "id" | "category" | "role">) {
  const raw = profile.category?.trim().toLowerCase();
  if (!raw || raw === "custom" || raw === "builtin") return "general";
  const category = raw === "content" ? "writing" : raw;
  const starter = findEmployeeStarterPreset(profile.id);
  if (starter && (profile.role === starter.role || profile.role === starter.roleEn) &&
      category === (starter.category === "content" ? "writing" : starter.category)) {
    return specialties.get(profile.id) ?? category;
  }
  return category;
}

/** A folded profile is still searchable, selectable and editable. Never merge distinct ids. */
export function compactExperts(profiles: readonly EmployeeProfile[], selected: readonly string[]) {
  const groups = new Map<string, EmployeeProfile>();
  for (const profile of profiles) {
    if (isRetiredStarter(profile)) continue;
    const role = profile.role?.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
    const key = role ? JSON.stringify([expertCategory(profile), role]) : profile.id;
    const first = groups.get(key);
    if (!first || (first.enabled === false && profile.enabled !== false)) groups.set(key, profile);
  }
  const visible = new Set([...groups.values()].map(p => p.id).concat(selected));
  return profiles.filter(p => visible.has(p.id));
}
