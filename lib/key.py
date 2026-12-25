"""A second opinion on a song's key, from S-KEY (Deezer).

    python key.py SONG [FFMPEG]     prints {"tonic": 0-11 from C, "mode": "major" | "minor"},
                                    or null when S-KEY isn't installed or hears nothing
    python key.py --check           fails unless S-KEY is ready to use
"""
import contextlib
import json
import os
import subprocess
import sys

HOME = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "vocal-tool", "models", "skey")
MODEL = os.path.join(HOME, "skey", "models", "skey.pt")
PIECE = 30  # seconds heard at a time, so long recordings fit in memory


def load():
    import numpy as np
    import torch
    sys.path.insert(0, HOME)
    from skey.key_detection import load_model_components
    # A model file can hold any program. This accepts numbers only, and needs these two number types.
    numbers = [(np._core.multiarray.scalar, "numpy.core.multiarray.scalar"), np.dtype, type(np.dtype("float64"))]
    with torch.serialization.safe_globals(numbers):
        saved = torch.load(MODEL, map_location="cpu", weights_only=True)
    return (*load_model_components(saved, torch.device("cpu")), saved["audio"]["sr"])


def find_key(song, ffmpeg="ffmpeg"):
    import numpy as np
    import torch
    spectrum, model, crop, rate = load()
    raw = subprocess.run([ffmpeg, "-v", "error", "-nostdin", "-i", song, "-map", "0:a:0", "-ac", "1", "-ar", str(rate), "-f", "f32le", "-"],
                         stdout=subprocess.PIPE, check=True).stdout
    sound = torch.from_numpy(np.frombuffer(raw, dtype=np.float32).copy())
    if len(sound) < rate or sound.abs().max() < 1e-4:
        return None
    sound /= sound.abs().max()
    size, heard = PIECE * rate, []
    with torch.inference_mode():
        for start in range(0, max(1, len(sound) - size // 2), size):  # a short leftover says little
            heard.append(model(crop(spectrum(sound[None, None, start:start + size]), torch.zeros(1))).mean(0))
    best = int(torch.stack(heard).mean(0).argmax())
    # S-KEY counts major keys up from A, then minor keys up from B.
    return {"tonic": (best + 9) % 12, "mode": "major"} if best < 12 else {"tonic": (best - 12 + 11) % 12, "mode": "minor"}


if __name__ == "__main__":
    with contextlib.redirect_stdout(sys.stderr):  # the libraries chat while they load
        if sys.argv[1:] == ["--check"]:
            load()
            answer = "Key model ready."
        else:
            answer = json.dumps(find_key(*sys.argv[1:]) if os.path.exists(MODEL) else None)
    print(answer)
