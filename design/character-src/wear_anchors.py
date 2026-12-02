"""Where neck / hand / side items sit on every character frame -> images/character/wear-anchors.json (v468).

    python wear_anchors.py [--sheet out.png]     (run from this folder)

Same idea as anchors.py (head accessories): the round body is isolated with a morphological opening, then
  neck  the front of the mint scarf (the band's middle rows, its tail left out); stages without a scarf use a
        point under the face. Item centre goes there.
  hand  the arm on the viewer's right: what the opening removed on that side of the body, between the sprout
        and the feet; the tip farthest from the body centre. Item grip (its bottom) goes there. Frames where
        both hands are busy (love = hugging a heart, sleep = resting on the belly) get none.
  side  stage sprites only: the ground beside the body on the viewer's right. The side item stays put while the
        character dances or walks (couple.js draws it outside the moving body).
Values are percentages of the canvas: {"n": [x, y, w], "h": [x, y, w] | absent, "s": [x, y, w] (stage files)}.
"""
import glob
import json
import os
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

ROOT = "../../images/character"
NO_HAND = ("love-", "sleep-", "face-sleepy")
NO_NECK = ("love-",)   # the hugged heart covers the chest


def disk(r):
    y, x = np.ogrid[-r:r + 1, -r:r + 1]
    return x * x + y * y <= r * r


def body_of(a):
    ys, xs = np.nonzero(a)
    w = xs.max() - xs.min() + 1
    body = ndimage.binary_opening(a, structure=disk(max(3, int(w * 0.11))))
    lab, n = ndimage.label(body)
    if n == 0:
        return None
    sizes = ndimage.sum(body, lab, range(1, n + 1))
    return lab == 1 + int(np.argmax(sizes))


def scarf_mask(rgb, body):
    r, g, b = [rgb[..., i].astype(np.int16) for i in range(3)]
    # mint (#A8D5B5-ish): green on top, blue clearly above red; the body green has blue far below red.
    m = (g > 150) & (b > r + 5) & (g > b + 10) & (g - r > 25)
    return m & ndimage.binary_dilation(body, structure=disk(4))


def frame_anchors(path, name):
    im = Image.open(path).convert("RGBA")
    arr = np.array(im)
    a = arr[..., 3] > 40
    if not a.any():
        return None
    body = body_of(a)
    if body is None:
        return None
    H, W = a.shape
    by, bx = np.nonzero(body)
    top, bot, left, right = by.min(), by.max(), bx.min(), bx.max()
    cx, cy = (left + right) / 2, (top + bot) / 2
    bw, bh = right - left + 1, bot - top + 1
    out = {}

    # neck
    sc = scarf_mask(arr[..., :3], body)
    fname = name.split("/")[-1]
    if sc.sum() > bw * bh * 0.03:
        sy, sx = np.nonzero(sc)
        lo, hi = np.percentile(sy, 10), np.percentile(sy, 55)   # the band, not the hanging tail
        band = (sy >= lo) & (sy <= hi)
        nx, ny = sx[band].mean(), sy[band].mean() + (hi - lo) * 0.15
    else:
        nx, ny = cx, top + bh * 0.6
    if not fname.startswith(NO_NECK):
        out["n"] = [round(nx / W * 100, 1), round(ny / H * 100, 1), round(bw * 0.34 / W * 100, 1)]

    # hand
    if not name.split("/")[-1].startswith(NO_HAND):
        # the scarf tail and anything that never reaches down past the shoulders (leaves, flower, crown) aren't arms
        rest = a & ~ndimage.binary_dilation(body, structure=disk(2)) & ~ndimage.binary_dilation(sc, structure=disk(3))
        lab, n = ndimage.label(rest)
        best = None
        rgb = arr[..., :3].astype(np.float32)
        skin = rgb[body & ~sc].mean(axis=0)          # arms are body-coloured; leaves, petals, crown aren't
        for i in range(1, n + 1):
            yy, xx = np.nonzero(lab == i)
            if len(yy) < bw * bh * 0.004:
                continue
            mx, my = xx.mean(), yy.mean()
            if mx < cx + bw * 0.22:            # viewer's right side only
                continue
            if yy.max() < top + bh * 0.2 or my > top + bh * 0.72:   # sprout / legs and feet
                continue
            if np.abs(rgb[yy, xx].mean(axis=0) - skin).sum() > 120:
                continue
            d = (xx - cx) ** 2 + ((yy - cy) * 0.8) ** 2
            k = int(np.argmax(d))
            score = len(yy)
            if best is None or score > best[0]:
                best = (score, xx[k], yy[k])
        if best:
            hx, hy = best[1], best[2]
        else:
            # no arm sticking out: the edge of the body at hand height
            hx, hy = right - bw * 0.04, top + bh * 0.66
        out["h"] = [round(hx / W * 100, 1), round(hy / H * 100, 1), round(bw * 0.36 / W * 100, 1)]

    # side (stage sprites)
    base = name.split("/")[-1]
    if base.startswith("stage-") and "blink" not in base:
        ys, xs = np.nonzero(a)
        sw = bw * 0.46
        gx = min(xs.max() + bw * 0.2, W * 0.99 - sw / 2)   # keep the whole item inside the pet box
        out["s"] = [round(gx / W * 100, 1), round((ys.max() + 1) / H * 100, 1), round(sw / W * 100, 1)]
    return out


def debug_sheet(items, path):
    tiles = []
    for name, v in items:
        im = Image.open(f"{ROOT}/{name}").convert("RGBA").resize((240, 240))
        bg = Image.new("RGBA", im.size, "white")
        bg.alpha_composite(im)
        d = ImageDraw.Draw(bg)
        for key, col in (("n", "blue"), ("h", "red"), ("s", "orange")):
            if key in v:
                x, y, w = v[key][0] * 2.4, v[key][1] * 2.4, v[key][2] * 2.4
                d.ellipse((x - 5, y - 5, x + 5, y + 5), fill=col)
                d.line((x - w / 2, y, x + w / 2, y), fill=col, width=2)
        d.text((4, 4), name, fill="black")
        tiles.append(bg)
    cols = 10
    sheet = Image.new("RGB", (240 * cols, 240 * ((len(tiles) + cols - 1) // cols)), "white")
    for i, t in enumerate(tiles):
        sheet.paste(t.convert("RGB"), ((i % cols) * 240, (i // cols) * 240))
    sheet.save(path)


if __name__ == "__main__":
    out, order = {}, []
    for path in sorted(glob.glob(f"{ROOT}/*.webp") + glob.glob(f"{ROOT}/sib/*.webp")):
        name = os.path.relpath(path, ROOT).replace("\\", "/")
        if name.startswith("sticker-") or name in ("stage-0.webp",) or "turn-" in name:
            continue
        v = frame_anchors(path, name)
        if v:
            out[name] = v
            order.append((name, v))
    with open(f"{ROOT}/wear-anchors.json", "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"{len(out)} frames")
    if "--sheet" in sys.argv:
        debug_sheet(order, sys.argv[sys.argv.index("--sheet") + 1])
