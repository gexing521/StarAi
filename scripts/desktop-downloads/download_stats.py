import argparse
from collections import Counter
from datetime import date, datetime, timedelta
import fcntl
import gzip
from itertools import chain
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile
from zoneinfo import ZoneInfo


ZONE = ZoneInfo("Asia/Shanghai")
PLATFORMS = {"win32": "windows", "darwin": "macos"}
LEGACY_ENTRY = re.compile(
    r'^\S+ \S+ \S+ \[([^\]]+)\] "GET (/updates/[^ ?]+)(?:\?[^ ]*)? HTTP/[^"]+" '
    r'(?:200|206) (\d+) "[^"]*" "([^"]*)"'
)
PROBE = re.compile(r"curl/|wget/|headlesschrome|python-requests|python-urllib|python-httpx|bot/|spider|crawler", re.I)


def log_files(directory, basename):
    for path in sorted(directory.glob(basename + "*")):
        if re.fullmatch(re.escape(basename) + r"(?:\.\d+(?:\.gz)?)?", path.name):
            yield path


def read_log(path):
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", encoding="utf-8", errors="replace") as stream:
        yield from (line for line in stream if line.endswith("\n"))


def installers(versions):
    result = {}
    for manifest in versions.glob("*/downloads.json"):
        for item in json.loads(manifest.read_text())["downloads"]:
            if item["platform"] in PLATFORMS:
                result["/updates/" + item["file"]] = (item["size"], PLATFORMS[item["platform"]])
    if not result:
        raise ValueError("No published installers found")
    return result


def backfill(db, logs, packages, since):
    counts = Counter()
    for line in chain.from_iterable(map(read_log, log_files(logs, "access.log"))):
        match = LEGACY_ENTRY.match(line)
        if not match:
            continue
        timestamp, uri, sent, agent = match.groups()
        package = packages.get(uri)
        if not package or int(sent) != package[0] or not agent or agent == "-" or PROBE.search(agent):
            continue
        day = datetime.strptime(timestamp, "%d/%b/%Y:%H:%M:%S %z").astimezone(ZONE).date()
        if day >= since:
            counts[day.isoformat(), package[1]] += 1
    db.executemany(
        """INSERT INTO legacy VALUES (?, ?, ?) ON CONFLICT(day, platform) DO UPDATE
           SET count=max(count, excluded.count)""",
        ((day, platform, n) for (day, platform), n in counts.items()),
    )


def transfers(path, packages):
    for line in read_log(path):
        request_id, timestamp, uri, sent, is_probe = json.loads(line)
        package = packages.get(uri)
        if package and sent == package[0] and not is_probe:
            day = datetime.fromisoformat(timestamp).astimezone(ZONE).date()
            yield request_id, day.isoformat(), package[1]


def collect(state, versions, logs, since=None):
    packages = installers(versions)
    now = datetime.now(ZONE)
    # Serialise ingest and publication, including concurrent manual backfills.
    with (state / "collector.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        db = sqlite3.connect(state / "stats.db")
        try:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS events (request_id TEXT PRIMARY KEY, day TEXT, platform TEXT);
                CREATE TABLE IF NOT EXISTS legacy (day TEXT, platform TEXT, count INTEGER, PRIMARY KEY(day, platform));
                CREATE TABLE IF NOT EXISTS coverage (start TEXT PRIMARY KEY);
                CREATE TABLE IF NOT EXISTS scanned (name TEXT PRIMARY KEY, revision TEXT);
            """)
            with db:
                if since is not None or not db.execute("SELECT 1 FROM coverage LIMIT 1").fetchone():
                    db.execute("INSERT OR IGNORE INTO coverage VALUES (?)", ((since or now.date()).isoformat(),))
                if since is not None:
                    backfill(db, logs, packages, since)
                for path in log_files(logs, "starai-installers.log"):
                    stat = path.stat()
                    revision = f"{stat.st_ino}:{stat.st_size}:{stat.st_mtime_ns}"
                    if db.execute("SELECT revision FROM scanned WHERE name=?", (path.name,)).fetchone() == (revision,):
                        continue
                    db.executemany("INSERT OR IGNORE INTO events VALUES (?, ?, ?)", transfers(path, packages))
                    db.execute("INSERT OR REPLACE INTO scanned VALUES (?, ?)", (path.name, revision))
            first = date.fromisoformat(db.execute("SELECT min(start) FROM coverage").fetchone()[0])
            counts = {(day, platform): n for day, platform, n in db.execute("""
                SELECT day, platform, sum(n) FROM (
                    SELECT day, platform, count(*) AS n FROM events GROUP BY day, platform
                    UNION ALL SELECT day, platform, count FROM legacy
                ) GROUP BY day, platform
            """)}
        finally:
            db.close()
        days = []
        for n in range((now.date() - first).days + 1):
            day = (first + timedelta(days=n)).isoformat()
            days.append({"date": day, **{p: counts.get((day, p), 0) for p in PLATFORMS.values()}})
        data = {"timezone": ZONE.key, "updated_at": int(now.timestamp()), "coverage_start": first.isoformat(), "days": days}
        with tempfile.NamedTemporaryFile(mode="w", dir=state, delete=False) as stream:
            try:
                json.dump(data, stream, separators=(",", ":"))
                stream.write("\n")
                stream.flush()
                os.fchmod(stream.fileno(), 0o644)
                os.fsync(stream.fileno())
                os.replace(stream.name, state / "summary.json")
            finally:
                Path(stream.name).unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Aggregate complete StarAI installer transfers.")
    parser.add_argument("--backfill-since", type=date.fromisoformat, help="Import the origin's historical combined logs.")
    args = parser.parse_args()
    os.umask(0o077)
    collect(Path("/var/lib/starai-download-stats"), Path("/srv/starai-download/versions"),
            Path("/var/log/nginx"), args.backfill_since)
