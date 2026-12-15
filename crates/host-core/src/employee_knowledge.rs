//! Canonicalized, read-only local knowledge index, search, and bounded read
//! for AI Employees. Every access resolves the real path and rejects symlinks
//! or traversal outside the explicitly bound `roots`.

use anyhow::{bail, Result};
use serde::Serialize;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

const MAX_INDEX_FILES: usize = 2_000;
const MAX_SEARCH_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_SEARCH_HITS: usize = 30;
const MAX_READ_BYTES: usize = 64 * 1024;
const SKIP_DIRS: [&str; 8] = [
    ".git",
    "node_modules",
    "target",
    "dist",
    "out",
    ".next",
    "__pycache__",
    ".venv",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeIndexEntry {
    pub path: String,
    pub label: String,
    pub size_bytes: u64,
    pub extension: String,
    pub root: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeSearchHit {
    pub path: String,
    pub label: String,
    pub line: usize,
    pub excerpt: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeReadResult {
    pub path: String,
    pub label: String,
    pub content: String,
    pub truncated: bool,
    pub start_line: usize,
    pub end_line: usize,
}

fn canonical_roots(roots: &[String]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for raw in roots {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(canonical) = Path::new(trimmed).canonicalize() {
            if !out.contains(&canonical) {
                out.push(canonical);
            }
        }
    }
    out
}

fn is_within_roots(candidate: &Path, roots: &[PathBuf]) -> bool {
    roots.iter().any(|root| {
        if root.is_file() {
            candidate == root
        } else {
            candidate.starts_with(root)
        }
    })
}

fn is_skipped_dir(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| SKIP_DIRS.contains(&name))
}

fn display_label(path: &Path, root: &Path) -> String {
    if path == root {
        return path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_string();
    }
    path.strip_prefix(root)
        .ok()
        .map(|rel| rel.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

pub fn index_knowledge(roots: &[String]) -> Vec<KnowledgeIndexEntry> {
    let resolved = canonical_roots(roots);
    let mut entries = Vec::new();
    for root in &resolved {
        if entries.len() >= MAX_INDEX_FILES {
            break;
        }
        if root.is_file() {
            if let Ok(meta) = fs::metadata(root) {
                entries.push(KnowledgeIndexEntry {
                    path: root.to_string_lossy().to_string(),
                    label: display_label(root, root),
                    size_bytes: meta.len(),
                    extension: root
                        .extension()
                        .and_then(|e| e.to_str())
                        .unwrap_or("")
                        .to_ascii_lowercase(),
                    root: root.to_string_lossy().to_string(),
                });
            }
            continue;
        }
        for entry in WalkDir::new(root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| e.depth() == 0 || !e.file_type().is_dir() || !is_skipped_dir(e.path()))
            .flatten()
        {
            if entries.len() >= MAX_INDEX_FILES {
                break;
            }
            if !entry.file_type().is_file() {
                continue;
            }
            let Ok(canonical) = entry.path().canonicalize() else {
                continue;
            };
            if !canonical.starts_with(root) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            entries.push(KnowledgeIndexEntry {
                path: canonical.to_string_lossy().to_string(),
                label: display_label(&canonical, root),
                size_bytes: meta.len(),
                extension: canonical
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase(),
                root: root.to_string_lossy().to_string(),
            });
        }
    }
    entries
}

pub fn search_knowledge(
    roots: &[String],
    query: &str,
    limit: Option<usize>,
) -> Vec<KnowledgeSearchHit> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Vec::new();
    }
    let max_hits = limit.unwrap_or(MAX_SEARCH_HITS).clamp(1, MAX_SEARCH_HITS);
    let entries = index_knowledge(roots);
    let mut hits = Vec::new();

    for entry in entries {
        if hits.len() >= max_hits {
            break;
        }
        if entry.size_bytes > MAX_SEARCH_FILE_BYTES {
            continue;
        }
        let Ok(bytes) = fs::read(&entry.path) else {
            continue;
        };
        if bytes.iter().take(1024).any(|b| *b == 0) {
            continue;
        }
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };
        for (idx, line) in text.lines().enumerate() {
            if line.to_lowercase().contains(&needle) {
                hits.push(KnowledgeSearchHit {
                    path: entry.path.clone(),
                    label: entry.label.clone(),
                    line: idx + 1,
                    excerpt: line.trim().chars().take(240).collect(),
                });
                if hits.len() >= max_hits {
                    break;
                }
            }
        }
    }
    hits
}

pub fn read_knowledge_file(
    roots: &[String],
    target_path: &str,
    start_line: Option<usize>,
    max_lines: Option<usize>,
) -> Result<KnowledgeReadResult> {
    let resolved_roots = canonical_roots(roots);
    if resolved_roots.is_empty() {
        bail!("KNOWLEDGE_DENIED: no valid knowledge roots configured");
    }
    let canonical = Path::new(target_path.trim())
        .canonicalize()
        .map_err(|_| anyhow::anyhow!("KNOWLEDGE_NOT_FOUND: file is unavailable"))?;
    if !canonical.is_file() || !is_within_roots(&canonical, &resolved_roots) {
        bail!("KNOWLEDGE_DENIED: path escapes bound employee knowledge roots");
    }
    let mut file = File::open(&canonical)?;
    let mut buf = Vec::with_capacity(MAX_READ_BYTES.min(8192));
    let mut limited = file.by_ref().take((MAX_READ_BYTES + 1) as u64);
    limited.read_to_end(&mut buf)?;
    let mut truncated = buf.len() > MAX_READ_BYTES;
    if truncated {
        buf.truncate(MAX_READ_BYTES);
    }
    if buf.iter().take(1024).any(|b| *b == 0) {
        bail!("KNOWLEDGE_BINARY: binary document must be read via document parser");
    }
    let text = String::from_utf8_lossy(&buf);
    let all_lines: Vec<&str> = text.lines().collect();
    let start = start_line.unwrap_or(1).max(1);
    let count = max_lines.unwrap_or(200).clamp(1, 500);
    let slice_start = (start - 1).min(all_lines.len());
    let slice_end = (slice_start + count).min(all_lines.len());
    if slice_end < all_lines.len() {
        truncated = true;
    }
    let content = all_lines[slice_start..slice_end].join("\n");
    let root_match = resolved_roots
        .iter()
        .find(|r| canonical == **r || canonical.starts_with(r))
        .unwrap_or(&canonical);
    Ok(KnowledgeReadResult {
        path: canonical.to_string_lossy().to_string(),
        label: display_label(&canonical, root_match),
        content,
        truncated,
        start_line: if slice_start < slice_end { start } else { 0 },
        end_line: slice_end,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn knowledge_search_and_read_reject_escaping_symlinks() {
        let dir = tempdir().unwrap();
        let allowed = dir.path().join("allowed");
        let outside = dir.path().join("outside");
        fs::create_dir_all(&allowed).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(allowed.join("guide.md"), "# Guide\nAlpha beta\nGamma delta\n").unwrap();
        let secret = outside.join("secret.txt");
        fs::write(&secret, "top-secret-password").unwrap();

        #[cfg(unix)]
        std::os::unix::fs::symlink(&secret, allowed.join("leak.txt")).unwrap();

        let roots = vec![allowed.to_string_lossy().to_string()];
        let indexed = index_knowledge(&roots);
        assert_eq!(indexed.len(), 1);
        assert_eq!(indexed[0].label, "guide.md");

        let hits = search_knowledge(&roots, "alpha", Some(10));
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].line, 2);

        let leak_hits = search_knowledge(&roots, "top-secret", Some(10));
        assert!(leak_hits.is_empty());

        let read_ok =
            read_knowledge_file(&roots, &allowed.join("guide.md").to_string_lossy(), Some(2), Some(2))
                .unwrap();
        assert_eq!(read_ok.content, "Alpha beta\nGamma delta");

        assert!(read_knowledge_file(&roots, &secret.to_string_lossy(), None, None).is_err());
        #[cfg(unix)]
        assert!(
            read_knowledge_file(&roots, &allowed.join("leak.txt").to_string_lossy(), None, None)
                .is_err()
        );
    }
}
