"""Where a head accessory sits on every character frame -> images/character/anchors.json (v462).

    python anchors.py        (run from this folder)

For each 480² sprite (images/character/*.webp and sib/*.webp) the round body is isolated with a morphological
opening (thin arms, the sprout, leaves and flowers drop off), and the accessory's centre is put on the upper-left
of that body's outline (pins), and, as values 4-5, a point on the outline itself where a hat's brim sits. Values are percentages of the canvas: [x, y, width]. couple.js (couplePlaceAcc) reads it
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
HAT_R = 0.97              # hats (v468): their brim sits on the outline itself, not inside the head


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
    # Hats (v468) need the head itself: the 0.11 opening keeps the adult's big leaves, which put its "outline" far
    # above the head. A 0.2 opening drops them; done on a quarter-size mask (a full-size one takes minutes).
    small = a[::4, ::4]
    hb = ndimage.binary_opening(small, structure=disk(max(2, int(w / 4 * 0.2))))
    hl, hn = ndimage.label(hb)
    if hn:
        hb = hl == 1 + int(np.argmax(ndimage.sum(hb, hl, range(1, hn + 1))))
        hy_, hx_ = np.nonzero(hb)
        hcx, hcy = (hx_.min() + hx_.max() + 1) * 2, (hy_.min() + hy_.max() + 1) * 2
        hrx, hry = (hx_.max() - hx_.min() + 1) * 2, (hy_.max() - hy_.min() + 1) * 2
    else:
        hcx, hcy, hrx, hry = cx, cy, rx, ry
    hx = hcx + HAT_R * hrx * np.cos(ANGLE)
    hy = hcy - HAT_R * hry * np.sin(ANGLE)
    # [x, y, w] for pins (read by every version since v462) + [hat x, hat y] appended in v468
    return [round(x / W * 100, 1), round(y / H * 100, 1), round(2 * rx * SIZE / W * 100, 1),
            round(hx / W * 100, 1), round(hy / H * 100, 1)]


if __name__ == "__main__":
    out = {}
    for path in sorted(glob.glob(f"{ROOT}/*.webp") + glob.glob(f"{ROOT}/sib/*.webp")):
        name = os.path.relpath(path, ROOT).replace("\\", "/")
        if name.startswith(("sticker-", "turn-")) or name == "stage-0.webp" or "/turn-" in name:
            continue
        v = anchor(path)
        if v:
            out[name] = v
    with open(f"{ROOT}/anchors.json", "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"{len(out)} frames")
