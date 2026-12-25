"""Removes the singing voice from a recording.

    python separate.py INPUT OUTPUT.flac [FFMPEG]     prints "PROGRESS 0.42" lines
    python separate.py --check                        downloads the model and reports the device
"""
import subprocess
import sys

import numpy as np
import torch
from demucs.apply import apply_model
from demucs.pretrained import get_model

RATE = 44100


def load_vocal_model():
    # htdemucs_ft is four models, each specialised in one part. Only the vocal one is needed,
    # which gives its quality at a quarter of the work.
    bag = get_model("htdemucs_ft")
    index = bag.sources.index("vocals")
    assert bag.weights[index][index] == 1 and sum(bag.weights[index]) == 1
    return bag.models[index], index


def separate(source, target, ffmpeg="ffmpeg"):
    raw = subprocess.run(
        [ffmpeg, "-v", "error", "-nostdin", "-i", source, "-map", "0:a:0",
         "-af", "aresample=async=1:first_pts=0",  # keep any gap before the sound, so video stays in sync
         "-ac", "2", "-ar", str(RATE), "-f", "f32le", "-"],
        stdout=subprocess.PIPE, check=True).stdout
    mix = torch.from_numpy(np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).T.copy())
    mean, scale = mix.mean(), mix.std() + 1e-8

    def report(info):
        if info["state"] == "end":
            print(f"PROGRESS {min(1.0, info['segment_offset'] / mix.shape[1]):.3f}", flush=True)

    model, index = load_vocal_model()
    device = "cuda" if torch.cuda.is_available() else "cpu"
    with torch.no_grad():
        parts = apply_model(model, ((mix - mean) / scale)[None], shifts=1, split=True, overlap=0.25,
                            device=device, callback=report)[0]
    # Subtracting the voice, rather than adding up the other parts, keeps everything that is not voice.
    music = mix - (parts[index].cpu() * scale + mean)
    peak = music.abs().max().item()
    if peak > 0.99:
        music *= 0.99 / peak
    subprocess.run(
        [ffmpeg, "-v", "error", "-y", "-f", "f32le", "-ar", str(RATE), "-ac", "2", "-i", "-",
         "-c:a", "flac", "-sample_fmt", "s32", target],
        input=music.T.contiguous().numpy().tobytes(), check=True)


if __name__ == "__main__":
    if sys.argv[1:] == ["--check"]:
        load_vocal_model()
        print("Model ready. Runs on:", torch.cuda.get_device_name() if torch.cuda.is_available() else "CPU (slow)")
    else:
        separate(*sys.argv[1:])
