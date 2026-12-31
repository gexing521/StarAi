#!/usr/bin/env python3
"""Publish a verified desktop release to the file-backed HTTPS download origin.

Run on the origin with python3-yaml installed. All package objects are immutable.
One symlink switch makes the new feeds and download page visible together.
"""
import argparse
import base64
import fcntl
import gzip
import hashlib
import html
import json
import os
from pathlib import Path
import re
import shutil
import tempfile

import yaml

FEEDS = {"latest.yml": "win32", "latest-mac.yml": "darwin",
         "latest-linux.yml": "linux", "latest-linux-arm64.yml": "linux"}
STABLE = re.compile(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)")


def checksum(path):
    digest = hashlib.sha512()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return base64.b64encode(digest.digest()).decode("ascii")


def check_blockmap(package, blockmap):
    with gzip.open(blockmap, "rt") as stream:
        data = json.load(stream)
    files = data["files"]
    if data["version"] != "2" or len(files) != 1 or files[0]["offset"] != 0:
        raise ValueError(f"unsupported blockmap: {blockmap.name}")
    sizes, hashes = files[0]["sizes"], files[0]["checksums"]
    if len(hashes) != len(sizes) or min(sizes, default=0) <= 0 or sum(sizes) != package.stat().st_size:
        raise ValueError(f"incomplete blockmap: {blockmap.name}")
    with package.open("rb") as stream:
        for size, expected in zip(sizes, hashes):
            actual = hashlib.blake2b(stream.read(size), digest_size=18).digest()
            if base64.b64encode(actual).decode("ascii") != expected:
                raise ValueError(f"incorrect blockmap: {blockmap.name}")


def inspect_release(source, version, mac_mode):
    objects, metadata, downloads = {}, {}, []
    for feed, platform in FEEDS.items():
        path = source / feed
        if not path.exists():
            continue
        data = yaml.safe_load(path.read_text())
        if str(data["version"]) != version or not data["files"]:
            raise ValueError(f"incorrect feed version or empty files: {feed}")
        rows = {}
        for item in data["files"]:
            name = item["url"]
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]*", name) or not re.search(
                rf"(?<![\d.]){re.escape(version)}(?!\.?\d)", name
            ) or name in rows:
                raise ValueError(f"invalid or duplicate release asset in {feed}: {name}")
            asset = source / name
            if asset.is_symlink() or not asset.is_file() or asset.stat().st_size != item["size"] or checksum(asset) != item["sha512"]:
                raise ValueError(f"size or digest mismatch: {name}")
            rows[name] = item
            objects[name] = asset
            if name.endswith((".exe", ".zip", ".dmg")):
                blockmap = source / (name + ".blockmap")
                check_blockmap(asset, blockmap)
                objects[blockmap.name] = blockmap
            if platform == "win32" and name.endswith(".exe") and "-Setup-" in name:
                arch = "x64"
            elif platform == "darwin" and name.endswith(".dmg"):
                arch = name[:-4].rsplit("-", 1)[-1]
                if arch not in {"arm64", "x64"}:
                    raise ValueError(f"unknown macOS architecture: {name}")
            elif platform == "linux" and name.endswith(".AppImage"):
                arch = "arm64" if "arm64" in feed else "x64"
            else:
                continue
            downloads.append(dict(platform=platform, arch=arch, file=name, size=item["size"]))
        if rows[data["path"]]["sha512"] != data["sha512"]:
            raise ValueError(f"legacy feed digest mismatch: {feed}")
        if platform != "darwin" or mac_mode == "signed":
            metadata[feed] = path
        if platform == "darwin":
            metadata["manual-mac.yml"] = path
    selections = [(item["platform"], item["arch"]) for item in downloads]
    if ("win32", "x64") not in selections or len(selections) != len(set(selections)):
        raise ValueError("a Windows installer and unique download choices are required")
    return objects, metadata, downloads


def render_page(version, downloads):
    labels = {"win32": "Windows 下载", "darwin": "macOS 下载", "linux": "Linux 下载"}
    links = []
    for item in downloads:
        arch = item["arch"]
        if item["platform"] == "darwin":
            arch = "Apple Silicon" if arch == "arm64" else "Intel"
        more_than_one = sum(row["platform"] == item["platform"] for row in downloads) > 1
        suffix = f"<small>{arch}</small>" if more_than_one else ""
        links.append(f'<li><a href="/updates/{html.escape(item["file"], quote=True)}" title="{arch}">'
                     f'{labels[item["platform"]]}{suffix}</a></li>')
    template = Path(__file__).with_name("index.html").read_text()
    return template.replace("VERSION_TEXT", version).replace("DOWNLOAD_LINKS", "".join(links))


def publish(source, root, version, mac_mode, *, consume_import=False):
    if not STABLE.fullmatch(version):
        raise ValueError("expected a stable x.y.z release version")
    objects, feeds, downloads = inspect_release(source, version, mac_mode)
    (root / "objects").mkdir(parents=True, exist_ok=True)
    (root / "versions").mkdir(exist_ok=True)
    with (root / ".publish.lock").open("a+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        current = root / "current"
        if current.exists():
            earlier = json.loads((current / "downloads.json").read_text())
            if tuple(map(int, version.split("."))) < tuple(map(int, earlier["version"].split("."))):
                raise ValueError("refusing to replace a newer active version")
            missing = {(item["platform"], item["arch"]) for item in earlier["downloads"]} - {
                (item["platform"], item["arch"]) for item in downloads}
            if missing:
                raise ValueError(f"release is missing existing downloads: {missing}")
        with tempfile.TemporaryDirectory(prefix=".stage-", dir=root) as tmp:
            staging = Path(tmp)
            for name, src in objects.items():
                dest = root / "objects" / name
                if dest.exists():
                    if checksum(dest) != checksum(src):
                        raise ValueError(f"already published with different contents: {name}")
                    continue
                candidate = staging / name
                if consume_import:
                    # The sync directory is disposable and on the same filesystem.
                    src.rename(candidate)
                else:
                    shutil.copyfile(src, candidate)
                candidate.chmod(0o644)
                candidate.replace(dest)
            snapshot = staging / "metadata"
            snapshot.mkdir(mode=0o755)
            if current.exists() and (current / "latest-mac.yml").exists() and "latest-mac.yml" not in feeds:
                shutil.copyfile(current / "latest-mac.yml", snapshot / "latest-mac.yml")
            for name, src in feeds.items():
                shutil.copyfile(src, snapshot / name)
            (snapshot / "downloads.json").write_text(json.dumps(dict(version=version, downloads=downloads), indent=2) + "\n")
            (snapshot / "index.html").write_text(render_page(version, downloads))
            destination = root / "versions" / version
            if destination.exists():
                if {p.name: p.read_bytes() for p in destination.iterdir()} != {p.name: p.read_bytes() for p in snapshot.iterdir()}:
                    raise ValueError("published version metadata differs; use a new version")
            else:
                snapshot.rename(destination)
            link = staging / "current"
            link.symlink_to(Path("versions") / version)
            link.replace(current)
    print(f"Published {version}: {len(objects)} verified objects, {len(downloads)} downloads")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("root", type=Path)
    parser.add_argument("version")
    parser.add_argument("--mac-mode", choices=["manual", "signed"], required=True)
    args = parser.parse_args()
    publish(args.source, args.root, args.version, args.mac_mode)
