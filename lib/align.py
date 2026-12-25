"""Finds when each line of a song's lyrics is sung.

    python align.py SONG MUSIC [FFMPEG]     MUSIC is SONG without the voice (see separate.py)
    python align.py --check                 downloads the model and reports the device

Reads the lines as a JSON list from standard input. Prints {"starts", "ends", "scores"}, one value per
line: when it is sung, in seconds, and how clearly it was heard (0..1). A line without words gets nulls.
"""
import json
import os
import re
import subprocess
import sys
import unicodedata

import numpy as np
import torch
import torchaudio.functional as F
from torchaudio.pipelines import MMS_FA

MODELS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "vocal-tool", "models", "align")
RATE = MMS_FA.sample_rate
FRAME = 320  # samples per step of the model
WINDOW, CONTEXT = 30 * RATE, 2 * RATE  # the song is heard in pieces, each with a little of its neighbours


def load_model(download=False):
    if not download and not os.path.exists(os.path.join(MODELS, "model.pt")):
        sys.exit("MODEL MISSING")
    return MMS_FA.get_model(dl_kwargs={"model_dir": MODELS})


def read(ffmpeg, file):
    raw = subprocess.run(
        [ffmpeg, "-v", "error", "-nostdin", "-i", file, "-map", "0:a:0",
         "-af", "aresample=async=1:first_pts=0",  # keep any gap before the sound, so times match the video
         "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"], stdout=subprocess.PIPE, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32)


def letters(line):
    """The model only knows a to z: "Đã trái tim" is "datraitim"."""
    return re.sub(r"[^a-z]", "", unicodedata.normalize("NFD", line.lower().replace("đ", "d")))


def listen(model, voice, device):
    parts = []
    for start in range(0, len(voice), WINDOW):
        end = min(len(voice), start + WINDOW)
        if end - start < 2 * FRAME:
            break
        a, b = max(0, start - CONTEXT), min(len(voice), end + CONTEXT)
        heard = model(torch.from_numpy(voice[a:b].copy())[None].to(device))[0][0].cpu()
        parts.append(heard[(start - a) // FRAME:(end - a) // FRAME])
    return torch.cat(parts)


def align(song, music, lines, ffmpeg="ffmpeg"):
    spelled = [letters(line) for line in lines]
    starts, ends, scores = ([None] * len(lines) for _ in range(3))
    if any(spelled):
        whole, rest = read(ffmpeg, song), read(ffmpeg, music)
        n = min(len(whole), len(rest))
        device = "cuda" if torch.cuda.is_available() else "cpu"
        ids = MMS_FA.get_dict()
        with torch.inference_mode():
            heard = listen(load_model().to(device), whole[:n] - rest[:n], device)
            # The star before each line stands for anything sung that is not in the lyrics.
            tokens = [t for word in spelled if word for t in (ids["*"], *(ids[c] for c in word))]
            path, score = F.forced_align(heard[None], torch.tensor([tokens]), blank=0)
            spans = F.merge_tokens(path[0], score[0].exp())
        at = 0
        for i, word in enumerate(spelled):
            if not word:
                continue
            own = spans[at + 1:at + 1 + len(word)]
            at += 1 + len(word)
            starts[i] = round(own[0].start * FRAME / RATE, 2)
            ends[i] = round(own[-1].end * FRAME / RATE, 2)
            scores[i] = round(sum(s.score * len(s) for s in own) / sum(len(s) for s in own), 3)
    return {"starts": starts, "ends": ends, "scores": scores}


if __name__ == "__main__":
    if sys.argv[1:] == ["--check"]:
        load_model(download=True)
        print("Model ready. Runs on:", torch.cuda.get_device_name() if torch.cuda.is_available() else "CPU (slow)")
    else:
        print(json.dumps(align(sys.argv[1], sys.argv[2], json.loads(sys.stdin.buffer.read()), *sys.argv[3:])))
