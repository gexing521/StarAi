use super::{execute_tool, hashline};
use serde_json::json;

#[tokio::test]
async fn edit_empty_ops_use_unique_replacement_and_preserve_supplied_tag() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("source.txt");
    let source = "import unused\nimport type\nmain\n";
    std::fs::write(&path, source).unwrap();
    let live = hashline::tag_of_lf_text(source);
    let stale = hashline::tag_of_lf_text("older");
    let args = |tag: &str, old: &str, new: &str| {
        json!({
            "path": "source.txt", "tag": tag, "ops": "", "old_string": old, "new_string": new,
        })
    };
    for (input, code) in [
        (args(&stale, "import unused\n", ""), "EDIT_TAG_MISMATCH"),
        (args(&live, "import", "x"), "EDIT_LEGACY_MATCH_FAILED"),
        (args(&live, "", "x"), "EDIT_PARSE_FAILED"),
        (args(&live, "missing", "x"), "EDIT_LEGACY_MATCH_FAILED"),
    ] {
        let result = execute_tool(Some(dir.path()), None, "Edit", &input, 5000).await;
        assert_eq!(
            result.error_code.as_deref(),
            Some(code),
            "{:?}",
            result.content
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), source);
    }
    let result = execute_tool(
        Some(dir.path()),
        None,
        "Edit",
        &args(&live, "import unused\n", ""),
        5000,
    )
    .await;
    assert!(result.ok, "{:?}", result.content);
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "import type\nmain\n"
    );
    let result = execute_tool(
        Some(dir.path()),
        None,
        "Edit",
        &args("", "type", "data"),
        5000,
    )
    .await;
    assert!(result.ok, "{:?}", result.content);
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "import data\nmain\n"
    );
}

#[tokio::test]
async fn edit_never_guesses_a_replacement_for_nonempty_ops_or_an_incomplete_pair() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("source.txt");
    std::fs::write(&path, "test\n").unwrap();
    let tag = hashline::tag_of_lf_text("test\n");
    for input in [
        json!({"path": "source.txt", "tag": tag, "ops": "", "old_string": "test"}),
        json!({"path": "source.txt", "tag": 42, "ops": "", "old_string": "test", "new_string": "oops"}),
        json!({"path": "source.txt", "tag": tag, "ops": [], "old_string": "test", "new_string": "oops"}),
        json!({"path": "source.txt", "tag": tag, "ops": "BAD", "old_string": "test", "new_string": "oops"}),
        json!({"path": "source.txt", "ops": "PUT 1:\n+oops", "old_string": "test", "new_string": "oops"}),
    ] {
        let result = execute_tool(Some(dir.path()), None, "Edit", &input, 5000).await;
        assert!(!result.ok);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "test\n");
    }
    assert!(hashline::edit_input(
        &json!({"old_string": "aa", "new_string": "x", "ops": "   "}),
        "ambiguous.txt",
        b"aaa"
    )
    .is_err());
}
