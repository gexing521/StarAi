import base64
import gzip
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import yaml

from publish import publish, checksum
from sync import sync


class OriginTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "origin"

    def release(self, version):
        source = Path(self.tmp.name) / version
        source.mkdir()
        for feed, names in {"latest.yml": [f"StarAI-Setup-{version}.exe"],
                            "latest-mac.yml": [f"StarAI-{version}-arm64-mac.zip", f"StarAI-{version}-arm64.dmg"]}.items():
            rows = []
            for name in names:
                asset = source / name
                data = name.encode()
                asset.write_bytes(data)
                rows.append(dict(url=name, size=len(data), sha512=checksum(asset)))
                digest = base64.b64encode(hashlib.blake2b(data, digest_size=18).digest()).decode()
                mapping = dict(version="2", files=[dict(offset=0, sizes=[len(data)], checksums=[digest])])
                (source / (name + ".blockmap")).write_bytes(gzip.compress(json.dumps(mapping).encode()))
            (source / feed).write_text(yaml.safe_dump(dict(version=version, files=rows,
                                                        path=names[0], sha512=rows[0]["sha512"])))
        return source

    def test_update_channels_and_downloads(self):
        first = self.release("0.0.1")
        publish(first, self.root, "0.0.1", "manual")
        current = self.root / "current"
        self.assertFalse((current / "latest-mac.yml").exists())
        self.assertIn(">macOS 下载</a>", (current / "index.html").read_text())
        publish(first, self.root, "0.0.1", "manual")
        publish(self.release("0.0.2"), self.root, "0.0.2", "signed")
        publish(self.release("0.0.3"), self.root, "0.0.3", "manual")
        self.assertEqual(yaml.safe_load((current / "latest-mac.yml").read_text())["version"], "0.0.2")
        self.assertEqual(yaml.safe_load((current / "manual-mac.yml").read_text())["version"], "0.0.3")
        self.assertTrue((self.root / "objects" / "StarAI-Setup-0.0.1.exe.blockmap").exists())
        with self.assertRaises(ValueError):
            publish(first, self.root, "0.0.1", "manual")

    def test_resume_reuses_only_matching_objects(self):
        source = self.release("0.0.1")
        (source / "desktop-origin.json").write_text(json.dumps(dict(version="0.0.1", macMode="manual")))
        assets = {p.name: p.read_bytes() for p in source.iterdir()}
        release = dict(tag_name="v0.0.1", draft=False, prerelease=False, assets=[
            dict(name=k, size=len(v), digest="sha256:" + hashlib.sha256(v).hexdigest()) for k, v in assets.items()])
        existing = self.root / "objects" / "StarAI-Setup-0.0.1.exe"
        existing.parent.mkdir(parents=True)
        def request(url):
            name = url.split("/")[-1]
            self.assertNotEqual(name, existing.name)
            return io.BytesIO(json.dumps(release).encode() if name == "latest" else assets[name])
        with patch("sync.request", request):
            existing.write_bytes(b"bad")
            with self.assertRaisesRegex(ValueError, "existing object"):
                sync(self.root)
            self.assertFalse((self.root / "current").exists())
            existing.write_bytes(assets[existing.name])
            sync(self.root)
            self.assertEqual((self.root / "current").resolve().name, "0.0.1")
            self.assertEqual(existing.read_bytes(), assets[existing.name])

    def test_import_moves_verified_files_but_manual_publish_keeps_sources(self):
        first = self.release("0.0.1")
        publish(first, self.root, "0.0.1", "manual")
        self.assertTrue((first / "StarAI-Setup-0.0.1.exe").exists())
        new = self.release("0.0.2")
        name = "StarAI-Setup-0.0.2.exe"
        inode = (new / name).stat().st_ino
        publish(new, self.root, "0.0.2", "manual", consume_import=True)
        self.assertEqual((self.root / "objects" / name).stat().st_ino, inode)
        self.assertFalse((new / name).exists())
        self.assertEqual((self.root / "current").resolve().name, "0.0.2")

    def test_corrupt_package_or_blockmap_keeps_current(self):
        publish(self.release("0.0.1"), self.root, "0.0.1", "manual")
        new = self.release("0.0.2")
        dmg = new / "StarAI-0.0.2-arm64.dmg"
        original = dmg.read_bytes()
        dmg.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "digest"):
            publish(new, self.root, "0.0.2", "manual")
        dmg.write_bytes(original)
        bm = new / (dmg.name + ".blockmap")
        value = json.loads(gzip.decompress(bm.read_bytes()))
        value["files"][0]["checksums"][0] = "incorrect"
        bm.write_bytes(gzip.compress(json.dumps(value).encode()))
        with self.assertRaisesRegex(ValueError, "blockmap"):
            publish(new, self.root, "0.0.2", "manual")
        self.assertEqual((self.root / "current").resolve().name, "0.0.1")


if __name__ == "__main__":
    unittest.main()
