import {
  starterPortrait,
  toolsForEmployeePermissionPreset,
  type EmployeeStarterPreset,
  type UserSubagentInput,
} from "@pi-desktop/shared";

export function starterEmployeeInput(preset: EmployeeStarterPreset, locale: string): UserSubagentInput {
  const english = locale.startsWith("en");
  return {
    id: preset.id,
    name: preset.id,
    displayName: english ? preset.displayNameEn : preset.displayName,
    role: english ? preset.roleEn : preset.role,
    category: preset.category === "content" ? "writing" : preset.category,
    avatarTone: preset.avatarTone,
    avatarGlyph: preset.avatarGlyph,
    avatarImage: starterPortrait(preset.id),
    description: english ? preset.descriptionEn : preset.description,
    body: preset.body,
    permissionPreset: preset.permissionPreset,
    tools: [...toolsForEmployeePermissionPreset(preset.permissionPreset)],
    thinkingLevel: preset.thinkingLevel,
    knowledgeSources: [],
    memoryEnabled: true,
  };
}
