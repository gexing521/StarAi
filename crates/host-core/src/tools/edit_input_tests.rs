use super::{
    execute_tool, execute_tool_with_path_access, hashline, HashlineContext, HashlineStore,
    ToolExecutionOptions,
};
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
        json!({"path": "source.txt", "old_string": "test", "new_string": "oops", "replace_all": "yes"}),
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

#[tokio::test]
async fn edit_replace_all_lowers_disjoint_hunks_and_respects_grep_provenance() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("rename.ts");
    let source = [
        "export const legacyName = 1;",
        "const untouchedA = 10;",
        "const untouchedB = 20;",
        "const untouchedC = 30;",
        "export function useLegacy() { return legacyName + legacyName; }",
        "",
    ]
    .join("\n");
    std::fs::write(&path, &source).unwrap();

    let store = HashlineStore::new();
    let opts = || ToolExecutionOptions {
        timeout_ms: Some(5000),
        bash_options: None,
        allow_external_paths: false,
        hashline: Some(HashlineContext {
            session_id: "session-grep-rename",
            store: &store,
        }),
        visualization_root: None,
        write_scope: None,
    };

    // Grep records seen_lines ONLY for matched lines (1 and 5), leaving lines 2..=4 unseen.
    let grep_res = execute_tool_with_path_access(
        Some(dir.path()),
        None,
        "Grep",
        &json!({ "pattern": "legacyName", "path": "rename.ts" }),
        opts(),
    )
    .await;
    assert!(grep_res.ok, "{:?}", grep_res.content);

    // Without replace_all, multiple matches report line numbers and suggest replace_all: true.
    let ambiguous = execute_tool_with_path_access(
        Some(dir.path()),
        None,
        "Edit",
        &json!({
            "path": "rename.ts",
            "old_string": "legacyName",
            "new_string": "modernName"
        }),
        opts(),
    )
    .await;
    assert!(!ambiguous.ok);
    assert_eq!(
        ambiguous.error_code.as_deref(),
        Some("EDIT_LEGACY_MATCH_FAILED")
    );
    let err_msg = ambiguous.content.to_string();
    assert!(
        err_msg.contains("lines 1, 5"),
        "unexpected message: {err_msg}"
    );
    assert!(
        err_msg.contains("replace_all: true"),
        "unexpected message: {err_msg}"
    );

    // With replace_all: true, disjoint hunks touch only lines 1 and 5, so Grep provenance passes!
    let replaced = execute_tool_with_path_access(
        Some(dir.path()),
        None,
        "Edit",
        &json!({
            "path": "rename.ts",
            "old_string": "legacyName",
            "new_string": "modernName",
            "replace_all": true
        }),
        opts(),
    )
    .await;
    assert!(
        replaced.ok,
        "replace_all after Grep should succeed: {:?}",
        replaced.content
    );
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        [
            "export const modernName = 1;",
            "const untouchedA = 10;",
            "const untouchedB = 20;",
            "const untouchedC = 30;",
            "export function useLegacy() { return modernName + modernName; }",
            "",
        ]
        .join("\n")
    );
}

#[tokio::test]
async fn edit_old_string_tolerates_crlf_trailing_spaces_indent_offset_and_read_prefixes() {
    let dir = tempfile::tempdir().unwrap();

    // 1. CRLF in old_string/new_string + trailing whitespace mismatch on lines.
    let trailing_ws_file = dir.path().join("ws.ts");
    std::fs::write(
        &trailing_ws_file,
        "function demo() {   \n  const a = 1;\t\n  return a;\n}\n",
    )
    .unwrap();
    let res_ws = execute_tool(
        Some(dir.path()),
        None,
        "Edit",
        &json!({
            "path": "ws.ts",
            "old_string": "function demo() {\r\n  const a = 1;",
            "new_string": "function demo() {\r\n  const a = 2;"
        }),
        5000,
    )
    .await;
    assert!(res_ws.ok, "{:?}", res_ws.content);
    assert_eq!(
        std::fs::read_to_string(&trailing_ws_file).unwrap(),
        "function demo() {\n  const a = 2;\n  return a;\n}\n"
    );

    // 2. Uniform block indentation shift (file at 6 spaces, model supplies 2 spaces)
    // automatically re-indents new_string while preserving inner relative indentation.
    let indent_file = dir.path().join("indent.ts");
    std::fs::write(
        &indent_file,
        [
            "class Service {",
            "  run() {",
            "      if (ready) {",
            "        executeTask();",
            "      }",
            "  }",
            "}",
            "",
        ]
        .join("\n"),
    )
    .unwrap();
    let res_indent = execute_tool(
        Some(dir.path()),
        None,
        "Edit",
        &json!({
            "path": "indent.ts",
            "old_string": "  if (ready) {\n    executeTask();\n  }",
            "new_string": "  if (ready) {\n    beforeTask();\n    executeTask();\n  }"
        }),
        5000,
    )
    .await;
    assert!(res_indent.ok, "{:?}", res_indent.content);
    assert_eq!(
        std::fs::read_to_string(&indent_file).unwrap(),
        [
            "class Service {",
            "  run() {",
            "      if (ready) {",
            "        beforeTask();",
            "        executeTask();",
            "      }",
            "  }",
            "}",
            "",
        ]
        .join("\n")
    );

    // Duplicate indented blocks must still fail closed rather than guessing.
    let dup_indent_file = dir.path().join("dup_indent.ts");
    std::fs::write(
        &dup_indent_file,
        "    if (ready) {\n      work();\n    }\n      if (ready) {\n        work();\n      }\n",
    )
    .unwrap();
    let res_dup = execute_tool(
        Some(dir.path()),
        None,
        "Edit",
        &json!({
            "path": "dup_indent.ts",
            "old_string": "  if (ready) {\n    work();\n  }",
            "new_string": "  if (ready) {\n    done();\n  }"
        }),
        5000,
    )
    .await;
    assert!(!res_dup.ok);
    assert_eq!(
        res_dup.error_code.as_deref(),
        Some("EDIT_LEGACY_MATCH_FAILED")
    );

    // 3. Pasted Read output (`[path#TAG]` + consecutive `N:` prefixes) in old_string/new_string.
    let numbered_file = dir.path().join("numbered.ts");
    std::fs::write(
        &numbered_file,
        "const header = true;\nconst count = 1;\nexport { count };\n",
    )
    .unwrap();
    let live_tag =
        hashline::tag_of_lf_text("const header = true;\nconst count = 1;\nexport { count };\n");
    let res_numbered = execute_tool(
        Some(dir.path()),
        None,
        "Edit",
        &json!({
            "path": "numbered.ts",
            "old_string": format!("[numbered.ts#{live_tag}]\n2:const count = 1;\n3:export {{ count }};"),
            "new_string": "2:const count = 42;\n3:export { count };"
        }),
        5000,
    )
    .await;
    assert!(res_numbered.ok, "{:?}", res_numbered.content);
    assert_eq!(
        std::fs::read_to_string(&numbered_file).unwrap(),
        "const header = true;\nconst count = 42;\nexport { count };\n"
    );
}
