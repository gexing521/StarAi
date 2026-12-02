import gzip
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from download_stats import ZONE, collect


class DownloadStatsTest(unittest.TestCase):
    def test_backfill_rotation_and_repeat_runs(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ("logs", "state", "versions/0.0.1"):
                (root / name).mkdir(parents=True)
            logs, state = root / "logs", root / "state"
            manifest = {"downloads": [{"file": "w.exe", "size": 80, "platform": "win32"},
                                      {"file": "m.dmg", "size": 60, "platform": "darwin"}]}
            (root / "versions/0.0.1/downloads.json").write_text(json.dumps(manifest))
            day = datetime.now(ZONE).date() - timedelta(days=1)
            late = datetime(day.year, day.month, day.day, 23, 59, tzinfo=ZONE).astimezone(timezone.utc)
            legacy = '127.0.0.1 - - [' + late.strftime('%d/%b/%Y:%H:%M:%S %z') + '] "GET /updates/w.exe HTTP/2.0" 200 80 "-" "Mozilla/5.0"\n'
            with gzip.open(logs / "access.log.2.gz", "wt") as out:
                out.writelines([legacy, legacy.replace(" 80 ", " 10 "), legacy.replace("Mozilla/5.0", "curl/8"),
                                legacy.replace("GET ", "HEAD "), legacy.replace("w.exe", "latest.yml")])
            next_day = (late + timedelta(minutes=2)).isoformat()
            records = [["1", next_day, "/updates/m.dmg", 60, 0], ["2", next_day, "/updates/m.dmg", 1, 0],
                       ["3", next_day, "/updates/m.dmg", 60, 1]]
            active = logs / "starai-installers.log"
            active.write_text("".join(json.dumps(r) + "\n" for r in records))
            collect(state, root / "versions", logs, day)
            active.rename(logs / "starai-installers.log.1")
            active.write_text(json.dumps(["4", next_day, "/updates/w.exe", 80, 0]) + "\n")
            collect(state, root / "versions", logs, day)
            with gzip.open(logs / "starai-installers.log.2.gz", "wb") as out:
                out.write((logs / "starai-installers.log.1").read_bytes())
            (logs / "starai-installers.log.1").unlink()
            (logs / "access.log.2.gz").unlink()
            collect(state, root / "versions", logs)
            summary = json.loads((state / "summary.json").read_text())
            self.assertEqual(summary["coverage_start"], day.isoformat())
            self.assertEqual(summary["days"], [
                {"date": day.isoformat(), "windows": 1, "macos": 0},
                {"date": (day + timedelta(days=1)).isoformat(), "windows": 1, "macos": 1},
            ])


if __name__ == "__main__":
    unittest.main()
