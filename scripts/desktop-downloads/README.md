# StarAI desktop download origin

The homepage links directly to `https://download.starlinkaisite.com/windows-x64` and `https://download.starlinkaisite.com/macos-arm64`. Each URL redirects to the corresponding versioned installer in the active `current` snapshot. Keep the Nginx redirect filenames in sync with the NSIS and DMG artifact names in `apps/desktop/package.json`. The full download list remains at `https://starlinkaisite.com/download`. Installers and range requests are served by Nginx from immutable package objects on the personal server.

## Download page checks

`index.html` is the snapshot template, not a standalone list of package URLs. `render_page` supplies the release version and native anchors. Keep the architecture titles and extensions in sync with the platform picker. A browser must show only available platforms, retain both choices on dual-chip Macs, and focus the matching installation and safety steps on download. Without JavaScript all links and instructions remain available.

Run `python3 -m unittest discover -s scripts/desktop-downloads` from the repository root. With Chrome installed and `playwright-core` on the Node module search path, run `node scripts/desktop-downloads/test_page.cjs`. This uses local fixtures, including installer responses, and tests keyboard selection, narrow layouts, platform switching, download focus and the capability controls without contacting the origin.

The four capability buttons switch examples manually. The ring animates independently when visible. Test that it pauses and resumes with the motion button and starts still when the browser requests reduced motion.

## Publish

The first release can be imported from an isolated directory containing the electron-builder output for the same version and commit. Include the Windows NSIS installer, its blockmap and latest.yml. Include the Mac DMG, ZIP, both blockmaps and latest-mac.yml for Mac downloads. Keep Linux update manifests with their referenced files when publishing Linux. The importer validates file sizes, SHA-512 hashes, and differential blockmaps before switching the active feeds and page. Each released version is immutable; rebuilds need a higher version.

On the Ubuntu origin with python3-yaml installed, run:

```sh
sudo -u starai-download python3 /opt/starai-download/publish.py /path/to/incoming /srv/starai-download 0.0.1 --mac-mode manual
```

Future stable tags from main run the release workflow. The origin timer checks the public GitHub release every 15 minutes, verifies the release asset digests and imports the new version. It does not need a GitHub token or a deployment key. An import failure keeps the previous release available. Check `journalctl -u starai-download-sync.service` and disk space when an import fails.

Mac manual builds check manual-mac.yml. Only a Developer ID build from the signed CI lane may advance latest-mac.yml. Previously released objects remain available for differential updates. Do not automatically remove earlier versions. To roll back discovery and downloads, atomically replace the current symlink with a link to a previously verified versions/<version> snapshot and pause the sync timer before investigating. Clients that have already installed a newer version require a subsequent higher version.

The original test builds of 0.0.1 used GitHub discovery. Users of those builds install the website package once to adopt this origin, even though the first version number is unchanged.

## Download statistics

The relay reads `/internal/desktop-download-stats.json` from its fixed egress address. The minute timer publishes a series of Beijing calendar dates, split by Windows and macOS. A count requires a single GET with a body size equal to the installer in a published manifest. Metadata, partial transfers, HEAD requests and recognized probes are excluded. Downloads completed through several separate ranges cannot be identified. Repeat transfers and full app updates count separately.

Install `download_stats.py` in `/usr/local/lib/starai-download-stats/`, and the matching service and timer in `/etc/systemd/system/`. Install the vhost, run `nginx -t`, reload Nginx and wait for the old workers to drain before importing pre-existing combined logs. For the first deployment, run the service once to create its state directory, then run:

```sh
systemd-run --wait --pipe --collect -p User=starai-download -p SupplementaryGroups=adm \
  /usr/bin/python3 /usr/local/lib/starai-download-stats/download_stats.py --backfill-since 2026-11-29
systemctl enable --now starai-download-stats.timer
```

The dedicated transfer log contains a random request ID, timestamp, asset path, byte count and a probe flag. Nginx rotates it using the system logrotate configuration. Back up `/var/lib/starai-download-stats/` to retain counts beyond raw-log retention. The collector deduplicates rotations and retries and atomically replaces the JSON only after successful ingestion.
