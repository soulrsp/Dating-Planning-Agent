r"""Cut the 꾸미기 head accessories (Qwen-Image stickers from E:\AI\work\gen_acc.py) to transparent WebP (v462).

    python cut_acc.py        (run from this folder; the chosen seed per item is in PICK)
Writes ../../images/character/acc/<id>.webp, at most 200px on the long side.
"""
import os

import numpy as np
from PIL import Image

import cut

PICK = {"ribbon": 1, "santa": 1, "party": 2, "beret": 1, "star": 2, "heart": 2, "cherry": 1, "strawhat": 2,
        "flower": 2, "crown": 1, "cap": 1, "propeller": 2}
OUT = "../../images/character/acc"

if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    total = 0
    for key, seed in PICK.items():
        a = np.asarray(Image.open(rf"E:\AI\outputs\acc\{key}_s{seed}_00001_.png").convert("RGB")).astype(np.int16)
        rgba = cut.keep_main(cut.to_rgba(a, cut.background_mask(a)), False)
        ys, xs = np.nonzero(rgba[..., 3] > 0)
        im = Image.fromarray(rgba[ys.min():ys.max() + 1, xs.min():xs.max() + 1], "RGBA")
        im.thumbnail((200, 200), Image.LANCZOS)
        im.save(f"{OUT}/{key}.webp", "WEBP", quality=88, method=6)
        total += os.path.getsize(f"{OUT}/{key}.webp")
    print(f"{len(PICK)} accessories ({total // 1024} KB)")
