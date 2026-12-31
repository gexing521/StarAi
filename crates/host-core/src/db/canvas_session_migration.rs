use super::{create_migration_backup, Connection, Context, Path, Result};

/// Preserve the board marker, transcript, timestamps and session scratch.
/// No ordinary project should supply tools or instructions to a board.
pub(super) fn migrate(conn: &Connection, path: &Path) -> Result<()> {
    let backup = create_migration_backup(conn, path, 36)?;
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE sessions SET project_id = NULL
         WHERE project_id IS NOT NULL AND session_kind = 'direct' AND mode = 'agent'
           AND id IN (SELECT key FROM kv WHERE ns = 'canvas.session.v1')",
        [],
    )?;
    tx.pragma_update(None, "user_version", 37i64)?;
    tx.commit().with_context(|| {
        format!(
            "commit canvas session migration; backup {} remains",
            backup.display()
        )
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::db::{migration_backup_path, Database};
    use crate::sessions;
    use serde_json::json;

    #[test]
    fn only_board_chats_leave_their_project_on_upgrade() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pi.sqlite");
        let db = Database::open(&path).unwrap();
        let project = db
            .ensure_project(dir.path().to_str().unwrap(), false)
            .unwrap();
        for id in ["board", "ordinary"] {
            db.conn().execute(
                "INSERT INTO sessions (id, title, project_id, mode, session_kind, created_at, updated_at)
                 VALUES (?1, 'Story', ?2, 'agent', 'direct', 100, 200)",
                rusqlite::params![id, project],
            ).unwrap();
        }
        db.kv_set("canvas.session.v1", "board", &json!("board_1"))
            .unwrap();
        db.conn().pragma_update(None, "user_version", 36).unwrap();
        let before = sessions::session_summary(&db, "board").unwrap().unwrap();
        assert!(before.project_path.is_some());
        drop(db);
        for _ in 0..2 {
            let db = Database::open(&path).unwrap();
            let board = sessions::session_summary(&db, "board").unwrap().unwrap();
            assert_eq!(board.project_path, None);
            assert_eq!(board.canvas_id.as_deref(), Some("board_1"));
            assert_eq!(board.updated_at, before.updated_at);
            let ordinary = sessions::session_summary(&db, "ordinary").unwrap().unwrap();
            assert_eq!(ordinary.project_path, before.project_path);
            assert!(migration_backup_path(&path, 36).is_file());
        }
    }
}
