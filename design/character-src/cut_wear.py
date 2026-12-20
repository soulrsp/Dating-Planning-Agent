r"""Cut the 꾸미기 neck / hand / side items (Qwen-Image stickers from E:\AI\work\gen_wear.py) to transparent WebP (v468).

    python cut_wear.py [ids]  (run from this folder; the chosen seed per item is in PICK; ids = only these)
Writes ../../images/character/wear/<id>.webp, at most 220px on the long side. Head items stay in cut_acc.py.
"""
import glob
import os
import sys

import numpy as np
from PIL import Image

import cut

PICK = {k: 1 for k in ("bowtie clover bell pendant corsage starbadge medal lollipop coffee icecream bouquet letter "
                       "cotton lightstick gift teddy plant balloon cake snowman starballoon necktie whistle watergun sword airplane "
                       "gamepad blocks car robot dino soccer rocket racket golfclub tennisball golfball golfbag trophy").split()}
PICK["necktie"] = 3
OUT = "../../images/character/wear"
NO_RIM = {"necktie"}
ROT180 = {"golfclub"}  # drawn head-down (asked grip-down it grew a second head); held, the grip goes in the hand
FLIP = {"watergun"}    # drawn facing the body; held in the right hand it should point away   # drawn as a sticker with a white border every time


def strip_rim(rgba):
    """Drop pale, colourless pixels reachable from the outside without crossing the item's dark outline."""
    from scipy import ndimage
    rgb = rgba[..., :3].astype(np.int16)
    pale = (rgb.min(axis=2) > 175) & (rgb.max(axis=2) - rgb.min(axis=2) < 28)
    open_ = pale | (rgba[..., 3] == 0)
    lab, _ = ndimage.label(open_)
    edge = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    out = rgba.copy()
    out[np.isin(lab, list(edge)) & pale] = 0
    return out


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    total = 0
    only = set(sys.argv[1].split(",")) if len(sys.argv) > 1 else None   # e.g. racket,golfclub
    for key, seed in PICK.items():
        if only and key not in only:
            continue
        src = sorted(glob.glob(rf"E:\AI\outputs\wear\{key}_s{seed}_*.png"))
        if not src:
            print("missing", key)
            continue
        a = np.asarray(Image.open(src[-1]).convert("RGB")).astype(np.int16)
        rgba = cut.keep_main(cut.to_rgba(a, cut.background_mask(a)), False)
        if key in NO_RIM:
            rgba = strip_rim(rgba)
        if key in ROT180:
            rgba = rgba[::-1, ::-1].copy()
        if key in FLIP:
            rgba = rgba[:, ::-1].copy()
        ys, xs = np.nonzero(rgba[..., 3] > 0)
        im = Image.fromarray(rgba[ys.min():ys.max() + 1, xs.min():xs.max() + 1], "RGBA")
        im.thumbnail((220, 220), Image.LANCZOS)
        im.save(f"{OUT}/{key}.webp", "WEBP", quality=88, method=6)
        total += os.path.getsize(f"{OUT}/{key}.webp")
    print(f"{len(PICK)} wearables ({total // 1024} KB)")
