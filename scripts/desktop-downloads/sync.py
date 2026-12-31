#!/usr/bin/env python3
"""Import new stable public GitHub releases into the StarAI download origin."""
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
from urllib.parse import quote
from urllib.request import Request, urlopen

import yaml

from publish import FEEDS, STABLE, publish

REPO = "gexing521/StarAi"


def request(url):
    return urlopen(Request(url, headers={"User-Agent": "StarAI-release-mirror"}), timeout=90)


def sync(root):
    with request(f"https://api.github.com/repos/{REPO}/releases/latest") as response:
        release = json.load(response)
    tag = release["tag_name"]
    version = tag.removeprefix("v")
    if tag != f"v{version}" or not STABLE.fullmatch(version) or release["draft"] or release["prerelease"]:
        raise ValueError("expected a published stable release")
    previous = root / "current" / "downloads.json"
    if previous.is_file():
        current = json.loads(previous.read_text())["version"]
        if tuple(map(int, version.split("."))) <= tuple(map(int, current.split("."))):
            return
    assets = {item["name"]: item for item in release["assets"]}
    if "desktop-origin.json" not in assets:
        raise ValueError("release has no desktop-origin.json")
    with tempfile.TemporaryDirectory(prefix=".import-", dir=root) as tmp:
        work = Path(tmp)
        def fetch(name):
            if Path(name).name != name or name in ("", ".", ".."):
                raise ValueError("invalid release artifact name")
            item = assets[name]
            target = work / name
            if target.exists():
                return target
            digest = hashlib.sha256()
            # A previous interrupted publish may already have verified objects.
            # Reuse them without allocating a second copy or modifying the original.
            existing = root / "objects" / name
            if existing.is_file() and not existing.is_symlink():
                with existing.open("rb") as stream:
                    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                        digest.update(chunk)
                if existing.stat().st_size != item["size"] or "sha256:" + digest.hexdigest() != item["digest"]:
                    raise ValueError(f"existing object does not match the GitHub release: {name}")
                os.link(existing, target)
                return target
            url = f"https://github.com/{REPO}/releases/download/{tag}/{quote(name)}"
            with request(url) as response, target.open("xb") as out:
                for chunk in iter(lambda: response.read(1024 * 1024), b""):
                    out.write(chunk)
                    digest.update(chunk)
            if target.stat().st_size != item["size"] or "sha256:" + digest.hexdigest() != item["digest"]:
                raise ValueError(f"downloaded file does not match the GitHub release: {name}")
            return target

        policy = json.loads(fetch("desktop-origin.json").read_text())
        if policy["version"] != version or policy["macMode"] not in ("manual", "signed"):
            raise ValueError("invalid release origin metadata")
        for name in FEEDS:
            if name not in assets:
                continue
            feed = yaml.safe_load(fetch(name).read_text())
            for row in feed["files"]:
                obj = row["url"]
                fetch(obj)
                if obj.endswith((".exe", ".dmg", ".zip")):
                    fetch(obj + ".blockmap")
        publish(work, root, version, policy["macMode"], consume_import=True)


if __name__ == "__main__":
    from urllib.error import HTTPError
    try:
        sync(Path(sys.argv[1]))
    except HTTPError as exc:
        if exc.code != 404 or exc.url != f"https://api.github.com/repos/{REPO}/releases/latest":
            raise
