"""Recolor 명똑똑 frames pink for the sibling without a model (v468).

Body greens (hue 60-100°, not the pale mint scarf, below the top of the round body so the leaves stay out) are
moved to the sibling's pink in HSV: hue 348°, saturation x0.37, value +0.07 — the numbers measured on stage-4 vs
sib/stage-4. Shading survives because value and relative saturation carry over. Everything else (outline, leaves,
scarf, flower, crown, belly, cheeks) is left as it is, like the sibling's other frames.

    python recolor_sib.py turn-1-1 turn-1-2 ...      (run from this folder)

Qwen-Image-Edit, asked to recolor the turnaround's back views, kept painting a face and a belly on them, so the
turn frames (turn-<stage>-<1..7>) are recolored here instead. Writes ../../images/character/sib/<name>.webp.
"""
import sys

import numpy as np
from PIL import Image

ROOT = "../../images/character"


def body_top(alpha):
    from scipy import ndimage
    ys, xs = np.nonzero(alpha)
    w = xs.max() - xs.min() + 1
    r = max(3, int(w * 0.2))   # big enough to drop the leaves, which are thick on the turned views
    y, x = np.ogrid[-r:r + 1, -r:r + 1]
    body = ndimage.binary_opening(alpha, structure=x * x + y * y <= r * r)
    lab, n = ndimage.label(body)
    sizes = ndimage.sum(body, lab, range(1, n + 1))
    by, _ = np.nonzero(lab == 1 + int(np.argmax(sizes)))
    return by.min()


def recolor(name):
    a = np.array(Image.open(f"{ROOT}/{name}.webp").convert("RGBA"))
    rgb = a[..., :3].astype(np.float32) / 255
    mx, mn = rgb.max(axis=2), rgb.min(axis=2)
    d = mx - mn
    sat = np.where(mx > 0, d / np.maximum(mx, 1e-6), 0)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    hue = np.zeros_like(mx)
    nz = d > 1e-6
    hue = np.where(nz & (mx == g), 60 * ((b - r) / np.maximum(d, 1e-6)) + 120, hue)
    hue = np.where(nz & (mx == r), (60 * ((g - b) / np.maximum(d, 1e-6))) % 360, hue)
    hue = np.where(nz & (mx == b), 60 * ((r - g) / np.maximum(d, 1e-6)) + 240, hue)
    yy = np.arange(a.shape[0])[:, None]
    body = (a[..., 3] > 0) & (hue >= 60) & (hue <= 100) & (sat >= 0.2) & (yy >= body_top(a[..., 3] > 40) - 2)
    S = np.clip(sat * 0.37, 0, 1)
    V = np.clip(mx + 0.07, 0, 1)
    H = 348 / 60
    i = int(H); f = H - i
    p, q_, t = V * (1 - S), V * (1 - S * f), V * (1 - S * (1 - f))
    pink = np.stack([V, p, q_], axis=-1)   # sector 5: (V, p, q)
    out = a.copy()
    out[..., :3][body] = (pink[body] * 255).round().astype(np.uint8)
    out[a[..., 3] == 0] = 0
    Image.fromarray(out, "RGBA").save(f"{ROOT}/sib/{name}.webp", "WEBP", quality=88, method=6)


if __name__ == "__main__":
    for n in sys.argv[1:]:
        recolor(n)
    print(f"{len(sys.argv) - 1} frames recolored")
