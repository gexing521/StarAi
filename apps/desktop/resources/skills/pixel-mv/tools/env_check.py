"""Check the tools used by the pixel MV renderer."""
import importlib
from pathlib import Path
import shutil
import subprocess
import sys


def main():
    print(f"[OK] Python {sys.version.split()[0]}")
    missing = []
    for module, package in (("numpy", "numpy"), ("PIL", "Pillow")):
        try:
            importlib.import_module(module)
        except ImportError:
            missing.append(package)
        else:
            print(f"[OK] {package}")
    if missing:
        print(f'[MISS] Install: "{sys.executable}" -m pip install {" ".join(missing)}')

    ready = not missing
    for name in ("ffmpeg", "ffprobe"):
        executable = shutil.which(name)
        if not executable:
            print(f"[MISS] Install FFmpeg with {name} and add its bin directory to PATH.")
            ready = False
            continue
        subprocess.run([executable, "-version"], stdout=subprocess.DEVNULL, check=True)
        print(f"[OK] {executable}")
        if name == "ffmpeg":
            encoders = subprocess.check_output([executable, "-hide_banner", "-encoders"])
            if b" libx264 " not in encoders:
                print("[MISS] Install an FFmpeg build with the libx264 encoder.")
                ready = False
            else:
                print("[OK] libx264")
    if not missing:
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
        from lib import font
        try:
            sample = font(24, 1)
        except (OSError, RuntimeError) as error:
            print(f"[MISS] CJK font: {error}")
            ready = False
        else:
            print(f"[OK] CJK font: {sample.path}")
    return 0 if ready else 1


if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.exit(main())
