"""Render an MV in parallel, verify its segments, mux the audio and run QC."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile


TOOLS = Path(__file__).resolve().parent
RENDER = TOOLS.parent / "engine" / "render.py"


def render_part(project, parts, index, start, end):
    video = parts / f"p{index:02d}.mp4"
    log_path = parts / f"log{index}.txt"
    with log_path.open("wb") as log:
        result = subprocess.run(
            [sys.executable, "-B", RENDER, project, "range", str(start), str(end), video],
            stdout=log, stderr=subprocess.STDOUT,
        )
    if result.returncode:
        raise RuntimeError(f"Segment {index} failed. See {log_path}")
    count = subprocess.check_output([
        "ffprobe", "-v", "error", "-count_packets", "-select_streams", "v:0",
        "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", video,
    ])
    if int(count) != end - start:
        raise ValueError(f"{video} has {count.strip()!r} packets, expected {end-start}")
    return video


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("audio", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("name")
    parser.add_argument("workers", type=int, nargs="?", default=os.cpu_count() or 1)
    args = parser.parse_args()
    project = args.project.resolve()
    source = args.audio.resolve(strict=True)
    output = args.output.resolve()
    if not args.name or "/" in args.name or "\\" in args.name:
        parser.error("name must be a filename, without directories")
    final_video = output / f"{args.name}_MV.mp4"
    if final_video.resolve() == source:
        parser.error("the output would overwrite the source audio")
    config = json.loads((project / "config.json").read_text(encoding="utf-8"))
    duration = float(config["duration"])
    rate = float(config.get("fps", 30))
    if not (math.isfinite(duration) and duration > 0 and math.isfinite(rate) and rate > 0):
        parser.error("duration and fps must be positive, finite numbers")
    if args.workers < 1:
        parser.error("workers must be positive")
    frame_count = math.ceil(duration * rate)
    step = math.ceil(frame_count / args.workers)
    parts_root = project / "parts"
    parts_root.mkdir(exist_ok=True)
    parts = Path(tempfile.mkdtemp(prefix="render-", dir=parts_root))
    print(f"Rendering {frame_count} frames. Segments and logs: {parts}", flush=True)
    with ThreadPoolExecutor(max_workers=min(args.workers, frame_count)) as pool:
        jobs = [
            pool.submit(render_part, project, parts, i, start, min(start + step, frame_count))
            for i, start in enumerate(range(0, frame_count, step))
        ]
        videos = [job.result() for job in jobs]
    # The demuxer resolves these generated ASCII basenames relative to its list.
    playlist = parts / "list.txt"
    playlist.write_bytes("".join(f"file '{v.name}'\n" for v in videos).encode("ascii"))
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output, prefix=".pixel-mv-") as stage:
        muxed = Path(stage) / "video.mp4"
        subprocess.run([
            "ffmpeg", "-nostdin", "-v", "error", "-f", "concat", "-safe", "1",
            "-i", playlist, "-i", source, "-map", "0:v:0", "-map", "1:a:0",
            "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-ac", "2",
            "-t", str(duration), "-movflags", "+faststart", muxed,
        ], check=True)
        subprocess.run([sys.executable, "-B", TOOLS / "qc.py", muxed, project / "qc"], check=True)
        os.replace(muxed, final_video)
    print(f"Verified {frame_count} rendered frames. Video: {final_video}")


if __name__ == "__main__":
    main()
