"""Report the video/audio specifications and volume, then assemble a contact sheet."""
import argparse
from fractions import Fraction
import json
import math
from pathlib import Path
import subprocess
import tempfile

from PIL import Image, ImageDraw


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video", type=Path)
    parser.add_argument("qc", type=Path)
    parser.add_argument("times", type=float, nargs="*")
    args = parser.parse_args()
    video = args.video.resolve(strict=True)
    entries = "stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels,duration:format=duration"
    probe = json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", entries, "-of", "json", video,
    ]))
    print(json.dumps(probe, indent=2))
    video_stream = next(s for s in probe["streams"] if s["codec_type"] == "video")
    duration = float(video_stream.get("duration", probe["format"]["duration"]))
    frame_time = 1 / float(Fraction(video_stream["r_frame_rate"]))
    volume = subprocess.run([
        "ffmpeg", "-nostdin", "-hide_banner", "-i", video, "-map", "0:a:0",
        "-af", "volumedetect", "-f", "null", "-",
    ], check=True, stderr=subprocess.PIPE).stderr.decode("utf-8", errors="replace")
    print("\n".join(line for line in volume.splitlines() if "mean_volume:" in line or "max_volume:" in line))
    if args.times:
        times = args.times
        if any(not 0 <= t < duration for t in times):
            parser.error("sample times must be within the video")
    else:
        times = [0.3, 1.5, 2.8] + [round(duration * k / 13, 1) for k in range(1, 13)] + [duration - 0.5]
        last_frame = max(0, duration - frame_time)
        times = [max(0, min(t, last_frame)) for t in times]

    final = args.qc / "final"
    final.mkdir(parents=True, exist_ok=True)
    sheet = Image.new("RGB", (4 * 640, math.ceil(len(times) / 4) * 360))
    with tempfile.TemporaryDirectory(prefix="qc-", dir=args.qc) as stage:
        frames = []
        for index, t in enumerate(times):
            timestamp = f"{t:.6f}".rstrip("0").rstrip(".")
            frame = Path(stage) / f"{index:02d}_{timestamp}.png"
            subprocess.run([
                "ffmpeg", "-nostdin", "-v", "error", "-ss", timestamp, "-i", video,
                "-frames:v", "1", "-vf", "scale=640:360", frame,
            ], check=True)
            with Image.open(frame) as im:
                im = im.convert("RGB")
                ImageDraw.Draw(im).text((6, 6), f"{timestamp}s", fill=(255, 255, 0))
                sheet.paste(im, (index % 4 * 640, index // 4 * 360))
            frames.append(frame)
        staged_sheet = Path(stage) / "final_sheet.png"
        sheet.save(staged_sheet)
        names = {frame.name for frame in frames}
        for old in final.glob("[0-9]*_*.png"):
            if old.name not in names:
                old.unlink(missing_ok=True)
        for frame in frames:
            frame.replace(final / frame.name)
        staged_sheet.replace(args.qc / "final_sheet.png")
    print(f"Contact sheet: {args.qc / 'final_sheet.png'}")


if __name__ == "__main__":
    main()
