"""Where a head accessory sits on every character frame -> images/character/anchors.json (v462).

    python anchors.py        (run from this folder)

For each 480² sprite (images/character/*.webp and sib/*.webp) the round body is isolated with a morphological
opening (thin arms, the sprout, leaves and flowers drop off), and the accessory's centre is put on the upper-left
of that body's outline. Values are percentages of the canvas: [x, y, width]. couple.js (couplePlaceAcc) reads it
and follows every frame swap, so a hat stays on the head through dances and walks.
"""
import glob
import json
import os

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = "../../images/character"
ANGLE = np.deg2rad(122)   # from the body centre, measured from +x, counter-clockwise (upper-left)
OUT_R = 0.74              # how far out along that ray (1 = on the outline)
SIZE = 0.40               # accessory width as a share of the body width


def disk(r):
    y, x = np.ogrid[-r:r + 1, -r:r + 1]
    return x * x + y * y <= r * r


def anchor(path):
    a = np.array(Image.open(path).convert("RGBA"))[..., 3] > 40
    if not a.any():
        return None
    ys, xs = np.nonzero(a)
    w = xs.max() - xs.min() + 1
    body = ndimage.binary_opening(a, structure=disk(max(3, int(w * 0.11))))
    lab, n = ndimage.label(body)
    if n == 0:
        return None
    sizes = ndimage.sum(body, lab, range(1, n + 1))
    body = lab == 1 + int(np.argmax(sizes))
    by, bx = np.nonzero(body)
    cx, cy = (bx.min() + bx.max()) / 2, (by.min() + by.max()) / 2
    rx, ry = (bx.max() - bx.min()) / 2, (by.max() - by.min()) / 2
    x = cx + OUT_R * rx * np.cos(ANGLE)
    y = cy - OUT_R * ry * np.sin(ANGLE)
    H, W = a.shape
    return [round(x / W * 100, 1), round(y / H * 100, 1), round(2 * rx * SIZE / W * 100, 1)]


if __name__ == "__main__":
    out = {}
    for path in sorted(glob.glob(f"{ROOT}/*.webp") + glob.glob(f"{ROOT}/sib/*.webp")):
        name = os.path.relpath(path, ROOT).replace("\\", "/")
        if name.startswith("sticker-") or name == "stage-0.webp":
            continue
        v = anchor(path)
        if v:
            out[name] = v
    with open(f"{ROOT}/anchors.json", "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"{len(out)} frames")
