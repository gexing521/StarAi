//! Download-only seed for the desktop marketplace. A cached archive is not an
//! installed plugin: nothing here extracts it, grants permissions or registers it.
use super::*;

const ID: &str = "local.pi-markdown";
const VERSION: &str = "0.6.0";
const SIZE: u64 = 7_185_487;
const SHA: &str = "07e5cd6398d6cad2a7dfa11777105ddcdb9b7ab11925009a80528e2078e28996";

fn cache_file(data_dir: &Path) -> PathBuf {
    data_dir
        .join("plugins/cache/prefetch")
        .join(format!("{ID}-{VERSION}.piplug"))
}

fn verified_bytes(path: &Path, size: u64, sha: &str) -> Option<Vec<u8>> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() != size || size > MAX_PACKAGE_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(size as usize);
    fs::File::open(path)
        .ok()?
        .take(size + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() as u64 == size && sha256_hex(&bytes).eq_ignore_ascii_case(sha)).then_some(bytes)
}

/// Called only after the normal install path has selected its catalog or
/// resolve digest. An unrelated, replaced or corrupt archive is an ordinary miss.
pub(super) fn for_install(
    data_dir: &Path,
    id: &str,
    version: &str,
    size: u64,
    sha: &str,
) -> Option<Vec<u8>> {
    if id != ID || version != VERSION {
        return None;
    }
    verified_bytes(
        &cache_file(data_dir),
        if size == 0 { SIZE } else { size },
        sha,
    )
}

pub(crate) fn start(manager: &PluginManager) {
    // CLI hosts and dev/test catalogs must not contact the public marketplace.
    if std::env::var_os("PI_DESKTOP_ELECTRON_PID").is_none()
        || !manager.uses_download_resolve()
        || manager.get(ID).is_some()
    {
        return;
    }
    let path = cache_file(&manager.data_dir);
    let catalog_url = manager.market_source_url();
    // Detached like the host's other best-effort startup maintenance. No RPC
    // state lock, registry writes or shared catalog writes during network I/O.
    if let Err(error) = std::thread::Builder::new().name("markdown-prefetch".into()).spawn(move || {
        if let Err(error) = prefetch(&path, &catalog_url, SIZE, SHA, download_url_guarded) {
            tracing::warn!(%error, "Markdown package prefetch deferred until next desktop launch");
        }
    }) {
        tracing::warn!(%error, "could not start Markdown package prefetch");
    }
}

fn prefetch(
    path: &Path,
    catalog_url: &str,
    size: u64,
    sha: &str,
    mut fetch: impl FnMut(&str, Option<&str>) -> Result<Vec<u8>>,
) -> Result<()> {
    if verified_bytes(path, size, sha).is_some() {
        return Ok(());
    }
    let catalog: MarketCatalogFile = serde_json::from_slice(&fetch(catalog_url, None)?)?;
    let version = catalog
        .plugins
        .iter()
        .find(|p| p.id == ID)
        .and_then(|p| p.versions.iter().find(|v| v.version == VERSION))
        .ok_or_else(|| anyhow!("Markdown release not published"))?;
    if version.yanked
        || !host_supports_version(version)
        || !version.shasum.eq_ignore_ascii_case(sha)
        || version.size_bytes != size
        || version.url.trim().is_empty()
    {
        bail!("Markdown release no longer matches the selected marketplace package");
    }
    let url = PluginManager::resolve_package_url(
        catalog_url,
        catalog.artifact_base_url.as_deref(),
        &version.url,
    );
    package_host_allowed(&url, catalog_url)?;
    let bytes = fetch(&url, Some(catalog_url))?;
    if bytes.len() as u64 != size || !sha256_hex(&bytes).eq_ignore_ascii_case(sha) {
        bail!("PLUGIN_INTEGRITY: unexpected Markdown package");
    }
    let dir = path.parent().context("missing prefetch directory")?;
    fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(&bytes)?;
    tmp.persist(path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const URL: &str = OFFICIAL_CHANNEL_CATALOG_URL;
    const BYTES: &[u8] = b"inert package";

    fn catalog() -> MarketCatalogFile {
        let mut catalog = built_in_catalog_at(Path::new("unused"));
        let entry = &mut catalog.plugins[0];
        entry.id = ID.into();
        let v = &mut entry.versions[0];
        v.version = VERSION.into();
        v.shasum = sha256_hex(BYTES);
        v.url = "packages/notes.piplug".into();
        v.size_bytes = BYTES.len() as u64;
        v.min_pi_desktop = None;
        catalog
    }

    #[test]
    fn prefetch_only_then_restart_and_reuse_for_explicit_install() {
        let data = tempfile::tempdir().unwrap();
        let path = cache_file(data.path());
        let size = BYTES.len() as u64;
        let sha = sha256_hex(BYTES);
        let fetch = |url: &str, guard: Option<&str>| {
            if url == URL {
                return Ok(serde_json::to_vec(&catalog()).unwrap());
            }
            assert_eq!(url, "https://plugins.aiuo.net/packages/notes.piplug");
            assert_eq!(guard, Some(URL));
            Ok(BYTES.to_vec())
        };
        prefetch(&path, URL, size, &sha, fetch).unwrap();
        prefetch(&path, URL, size, &sha, |_, _| {
            panic!("cache hit must be offline")
        })
        .unwrap();
        assert!(!data.path().join("plugins/registry.json").exists());
        assert!(!data.path().join("plugins/installed").exists());
        assert_eq!(
            for_install(data.path(), ID, VERSION, size, &sha).as_deref(),
            Some(BYTES)
        );
        assert!(for_install(data.path(), ID, VERSION, size, "changed").is_none());
        assert!(for_install(data.path(), ID, "0.7.0", size, &sha).is_none());
        fs::write(&path, vec![0; BYTES.len()]).unwrap();
        assert!(for_install(data.path(), ID, VERSION, size, &sha).is_none());
        prefetch(&path, URL, size, &sha, fetch).unwrap();
        assert_eq!(fs::read(path).unwrap(), BYTES);
    }

    #[test]
    fn rejected_metadata_or_bad_bytes_never_publish_a_cache_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = cache_file(dir.path());
        for case in [
            "withdrawn",
            "untrusted",
            "checksum",
            "offline",
            "changed release",
        ] {
            let mut catalog = catalog();
            let v = &mut catalog.plugins[0].versions[0];
            match case {
                "withdrawn" => v.yanked = true,
                "untrusted" => v.url = "file:///unapproved.piplug".into(),
                "changed release" => v.shasum = "other".into(),
                _ => (),
            }
            let result = prefetch(
                &path,
                URL,
                BYTES.len() as u64,
                &sha256_hex(BYTES),
                |url, _| {
                    if case == "offline" {
                        bail!("offline");
                    }
                    if url == URL {
                        return Ok(serde_json::to_vec(&catalog)?);
                    }
                    assert_eq!(case, "checksum");
                    Ok(vec![0; BYTES.len()])
                },
            );
            assert!(result.is_err(), "{case}");
            assert!(!path.exists());
        }
    }
}
