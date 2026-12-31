//! Legacy frontmatter codec for cross-version configuration sync. Profile
//! documents remain on disk but are not available to Agent or settings.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

const AVATAR_TONES: [&str; 7] = [
    "cyan", "indigo", "violet", "emerald", "amber", "rose", "teal",
];
const PERMISSION_PRESETS: [&str; 3] = ["readonly", "edit", "auto"];
const MAX_LABEL_CHARS: usize = 80;
const MAX_KNOWLEDGE_SOURCES: usize = 32;
const MAX_SKILLS: usize = 32;
const MAX_MCP_SERVERS: usize = 16;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EmployeeKnowledgeSource {
    pub path: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub always_on: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EmployeeMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar_tone: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar_glyph: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar_image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_preset: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub knowledge_sources: Vec<EmployeeKnowledgeSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skills: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mcp_servers: Vec<String>,
}

fn clean_scalar(value: Option<&str>, max_chars: usize) -> Option<String> {
    let trimmed = value?.trim().replace(['\r', '\n'], " ");
    let trimmed = trimmed.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(max_chars).collect())
}

fn normalize_avatar_tone(value: Option<&str>) -> Option<String> {
    let candidate = value?.trim().to_ascii_lowercase();
    AVATAR_TONES
        .iter()
        .find(|tone| **tone == candidate)
        .map(|tone| (*tone).to_string())
}

fn normalize_avatar_image(value: Option<&str>) -> Option<String> {
    let trimmed = value?.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return None;
    }
    let mut chars = trimmed.chars();
    let first = chars.next()?;
    if !first.is_ascii_alphanumeric() {
        return None;
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".webp"))
    {
        return None;
    }
    Some(trimmed.to_string())
}

fn normalize_permission_preset(value: Option<&str>) -> Option<String> {
    let candidate = value?.trim().to_ascii_lowercase();
    PERMISSION_PRESETS
        .iter()
        .find(|preset| **preset == candidate)
        .map(|preset| (*preset).to_string())
}

fn normalize_knowledge_sources(
    sources: &[EmployeeKnowledgeSource],
) -> Vec<EmployeeKnowledgeSource> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for source in sources {
        let path = source.path.trim().replace(['\r', '\n', '\0'], "");
        if path.is_empty() || !seen.insert(path.clone()) {
            continue;
        }
        out.push(EmployeeKnowledgeSource {
            path,
            always_on: source.always_on,
            label: clean_scalar(source.label.as_deref(), MAX_LABEL_CHARS),
        });
        if out.len() >= MAX_KNOWLEDGE_SOURCES {
            break;
        }
    }
    out
}

fn normalize_tokens(values: &[String], max_items: usize) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in values {
        let cleaned = raw.trim().replace(['\r', '\n', '\0'], "");
        if cleaned.is_empty() || !seen.insert(cleaned.clone()) {
            continue;
        }
        out.push(cleaned);
        if out.len() >= max_items {
            break;
        }
    }
    out
}

fn parse_yaml_list(raw: &str, key_normalized: &str) -> Vec<String> {
    let mut lines = raw.lines();
    if lines.next().map(str::trim) != Some("---") {
        return Vec::new();
    }
    let mut values = Vec::new();
    let mut collecting = false;
    for line in lines {
        let trimmed = line.trim();
        if trimmed == "---" {
            break;
        }
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if collecting {
            if let Some(item) = trimmed.strip_prefix("- ") {
                let unquoted = unquote(item);
                if !unquoted.is_empty() {
                    values.push(unquoted);
                }
                continue;
            }
        }
        collecting = false;
        if let Some((key, value)) = trimmed.split_once(':') {
            let norm = key.to_ascii_lowercase().replace(['-', '_', ' '], "");
            if norm == key_normalized {
                values.clear();
                let value = value.trim();
                collecting = value.is_empty();
                if !collecting {
                    values.extend(
                        value
                            .trim_matches(['[', ']'])
                            .split(',')
                            .map(unquote)
                            .filter(|v| !v.is_empty()),
                    );
                }
            }
        }
    }
    values
}

fn unquote(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        return trimmed[1..trimmed.len() - 1].to_string();
    }
    trimmed.to_string()
}

fn yaml_quote(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| format!("\"{value}\""))
}

pub(super) fn parse_from_document(raw: &str, front: &BTreeMap<String, String>) -> EmployeeMeta {
    let always_on: HashSet<String> = parse_yaml_list(raw, "alwaysonknowledge")
        .into_iter()
        .collect();
    let mut raw_sources = Vec::new();
    let mut seen = HashSet::new();
    for path in parse_yaml_list(raw, "alwaysonknowledge")
        .into_iter()
        .chain(parse_yaml_list(raw, "knowledgesources"))
    {
        let trimmed = path.trim().to_string();
        if trimmed.is_empty() || !seen.insert(trimmed.clone()) {
            continue;
        }
        raw_sources.push(EmployeeKnowledgeSource {
            always_on: always_on.contains(&trimmed),
            path: trimmed,
            label: None,
        });
    }
    let memory_enabled = front
        .get("memoryenabled")
        .map(|v| v.trim().to_ascii_lowercase())
        .and_then(|v| match v.as_str() {
            "true" => Some(true),
            "false" => Some(false),
            _ => None,
        });
    EmployeeMeta {
        display_name: clean_scalar(front.get("displayname").map(String::as_str), 40),
        role: clean_scalar(front.get("role").map(String::as_str), 40),
        category: clean_scalar(front.get("category").map(String::as_str), 32),
        avatar_tone: normalize_avatar_tone(front.get("avatartone").map(String::as_str)),
        avatar_glyph: clean_scalar(front.get("avatarglyph").map(String::as_str), 4),
        avatar_image: normalize_avatar_image(front.get("avatarimage").map(String::as_str)),
        permission_preset: normalize_permission_preset(
            front.get("permissionpreset").map(String::as_str),
        ),
        knowledge_sources: normalize_knowledge_sources(&raw_sources),
        memory_enabled,
        skills: normalize_tokens(&parse_yaml_list(raw, "skills"), MAX_SKILLS),
        mcp_servers: normalize_tokens(&parse_yaml_list(raw, "mcpservers"), MAX_MCP_SERVERS),
    }
}

pub(super) fn append_frontmatter(output: &mut String, meta: &EmployeeMeta) {
    if let Some(value) = &meta.display_name {
        output.push_str(&format!("displayName: {}\n", yaml_quote(value)));
    }
    if let Some(value) = &meta.role {
        output.push_str(&format!("role: {}\n", yaml_quote(value)));
    }
    if let Some(value) = &meta.category {
        output.push_str(&format!("category: {}\n", yaml_quote(value)));
    }
    if let Some(value) = &meta.avatar_tone {
        output.push_str(&format!("avatarTone: {value}\n"));
    }
    if let Some(value) = &meta.avatar_glyph {
        output.push_str(&format!("avatarGlyph: {}\n", yaml_quote(value)));
    }
    if let Some(value) = &meta.avatar_image {
        output.push_str(&format!("avatarImage: {}\n", yaml_quote(value)));
    }
    if let Some(value) = &meta.permission_preset {
        output.push_str(&format!("permissionPreset: {value}\n"));
    }
    if let Some(enabled) = meta.memory_enabled {
        output.push_str(&format!("memoryEnabled: {enabled}\n"));
    }
    let always_on: Vec<&str> = meta
        .knowledge_sources
        .iter()
        .filter(|s| s.always_on)
        .map(|s| s.path.as_str())
        .collect();
    if !always_on.is_empty() {
        output.push_str("alwaysOnKnowledge:\n");
        for path in always_on {
            output.push_str(&format!("  - {}\n", yaml_quote(path)));
        }
    }
    if !meta.knowledge_sources.is_empty() {
        output.push_str("knowledgeSources:\n");
        for source in &meta.knowledge_sources {
            output.push_str(&format!("  - {}\n", yaml_quote(&source.path)));
        }
    }
    if !meta.skills.is_empty() {
        output.push_str("skills:\n");
        for skill in &meta.skills {
            output.push_str(&format!("  - {}\n", yaml_quote(skill)));
        }
    }
    if !meta.mcp_servers.is_empty() {
        output.push_str("mcpServers:\n");
        for server in &meta.mcp_servers {
            output.push_str(&format!("  - {}\n", yaml_quote(server)));
        }
    }
}

fn apply_optional_scalar(current: &mut Option<String>, incoming: Option<&str>, max_chars: usize) {
    if let Some(value) = incoming {
        *current = clean_scalar(Some(value), max_chars);
    }
}

impl super::UserSubagentInput {
    pub(super) fn is_retired_profile(&self) -> bool {
        self.if_unchanged_starter.is_some()
            || self.avatar_tone.is_some()
            || self.avatar_image.is_some()
            || self.avatar_glyph.is_some()
            || self.permission_preset.is_some()
            || self.memory_enabled.is_some()
            || self
                .knowledge_sources
                .as_ref()
                .is_some_and(|sources| !sources.is_empty())
    }
}

impl super::UserSubagentRecord {
    /// Keep ordinary custom documents with a display name or role available.
    /// Match the runtime's independent fallback for older hosts and raw files.
    pub(super) fn is_retired_profile(&self) -> bool {
        let meta = &self.employee;
        meta.avatar_tone.is_some()
            || meta.avatar_image.is_some()
            || meta.avatar_glyph.is_some()
            || meta.permission_preset.is_some()
            || meta.memory_enabled.is_some()
            || !meta.knowledge_sources.is_empty()
    }
}

impl EmployeeMeta {
    pub(super) fn apply_metadata(&mut self, input: &super::UserSubagentInput) {
        apply_optional_scalar(&mut self.display_name, input.display_name.as_deref(), 40);
        apply_optional_scalar(&mut self.role, input.role.as_deref(), 40);
        apply_optional_scalar(&mut self.category, input.category.as_deref(), 32);
        apply_optional_scalar(&mut self.avatar_glyph, input.avatar_glyph.as_deref(), 4);
        if let Some(tone) = input.avatar_tone.as_deref() {
            self.avatar_tone = normalize_avatar_tone(Some(tone));
        }
        if let Some(image) = input.avatar_image.as_deref() {
            self.avatar_image = normalize_avatar_image(Some(image));
        }
        if let Some(preset) = input.permission_preset.as_deref() {
            self.permission_preset = normalize_permission_preset(Some(preset));
        }
        if let Some(sources) = &input.knowledge_sources {
            self.knowledge_sources = normalize_knowledge_sources(sources);
        }
        if let Some(enabled) = input.memory_enabled {
            self.memory_enabled = Some(enabled);
        }
        if let Some(skills) = &input.skills {
            self.skills = normalize_tokens(skills, MAX_SKILLS);
        }
        if let Some(servers) = &input.mcp_servers {
            self.mcp_servers = normalize_tokens(servers, MAX_MCP_SERVERS);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_capabilities::parse_front_matter;

    #[test]
    fn employee_meta_roundtrips_through_frontmatter() {
        let meta = EmployeeMeta {
            display_name: Some("苏禾".into()),
            role: Some("产品总监".into()),
            category: Some("product".into()),
            avatar_tone: Some("indigo".into()),
            avatar_glyph: Some("苏".into()),
            avatar_image: Some("suhe-pm-a1b2c3d4.png".into()),
            permission_preset: Some("readonly".into()),
            knowledge_sources: vec![
                EmployeeKnowledgeSource {
                    path: "/docs/prd rules.md".into(),
                    always_on: true,
                    label: None,
                },
                EmployeeKnowledgeSource {
                    path: "/docs/research".into(),
                    always_on: false,
                    label: None,
                },
            ],
            memory_enabled: Some(true),
            skills: vec!["brainstorming".into()],
            mcp_servers: vec!["linear".into()],
        };
        let mut doc = String::from("---\nname: suhe-pm\ndescription: PM\n");
        append_frontmatter(&mut doc, &meta);
        doc.push_str("---\n\nPrompt body\n");
        let (front, _) = parse_front_matter(&doc);
        let parsed = parse_from_document(&doc, &front);
        assert_eq!(parsed, meta);
    }
}
