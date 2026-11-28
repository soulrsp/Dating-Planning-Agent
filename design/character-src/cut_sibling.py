"""Cut the pink sibling's frames (Qwen-Image-Edit recolors made by E:\\AI\\work\\gen_sibling.py) back onto the
original sprites' geometry, so every sibling frame lines up with the 명똑똑 frame it was painted from (v462).

    python cut_sibling.py <seed> [names...]      (run from this folder; no names = every recolor found)

gen_sibling.py flattens each 480² sprite onto white (square, same position) and scales it to 1024²; the recolor
keeps the pose pixel for pixel (silhouette IoU ≈ 0.95–1.0 against the original, the rest being a pale pink rim
the model likes to draw OUTSIDE the outline). So instead of cutting the background, the recolor is scaled back
to 480² and given the ORIGINAL frame's alpha: no rim, no holes, and an exact fit for frame swaps.
Writes ../../images/character/sib/<name>.webp and keeps a small copy of the source in poses/sib/.
"""
import glob
import os
import re
import sys

import numpy as np
from PIL import Image

OUT = "../../images/character/sib"
SRC = r"E:\AI\outputs\sibling"


def cut_one(name, seed):
    src = glob.glob(rf"{SRC}\{name}_s{seed}_*.png")
    if not src:
        return None
    orig = np.array(Image.open(f"../../images/character/{name}.webp").convert("RGBA"))
    rgb = np.asarray(Image.open(src[0]).convert("RGB").resize(orig.shape[1::-1], Image.LANCZOS))
    out = np.dstack([rgb, orig[..., 3]])
    out[orig[..., 3] == 0] = 0
    os.makedirs(OUT, exist_ok=True)
    Image.fromarray(out, "RGBA").save(f"{OUT}/{name}.webp", "WEBP", quality=88, method=6)
    os.makedirs("poses/sib", exist_ok=True)
    Image.open(src[0]).convert("RGB").resize((384, 384), Image.LANCZOS).save(f"poses/sib/{name}.webp", "WEBP", quality=80)
    return name


if __name__ == "__main__":
    seed = int(sys.argv[1])
    names = sys.argv[2:] or sorted({re.sub(r"_s\d+_\d+_\.png$", "", os.path.basename(p))
                                    for p in glob.glob(rf"{SRC}\*_s{seed}_*.png")})
    done = [n for n in names if cut_one(n, seed)]
    kb = sum(os.path.getsize(f"{OUT}/{n}.webp") for n in done) // 1024
    print(f"{len(done)} sibling frames ({kb} KB)")
