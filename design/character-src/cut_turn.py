"""Cut the 360° turnaround views (E:\\AI\\work\\gen_turn.py) into sprites that line up with the stage sprite (v468).

    python cut_turn.py <stage> <seed per view, 7 of them, for 45,90,...,315>     (run from this folder)
    e.g. python cut_turn.py 4 1,1,1,1,1,1,1

Unlike cut_pose.py (one scale for a whole set, so a crouch stays shorter), every view here is scaled to the stage
sprite's own height: the model draws some angles a little bigger or smaller, and a turning character should not
grow and shrink. Each view stands on the stage sprite's baseline, centred, with the same colour clean-up as the
other poses. Writes ../../images/character/turn-<stage>-<1..7>.webp (frame 0 is stage-<stage>.webp itself) and
keeps a small copy of each source in poses/turn-<stage>-<k>.webp.
"""
import glob
import os
import sys

import numpy as np
from PIL import Image

import cut
from cut_dance import body_hsv, fix_colors

OUT = "../../images/character"
ANGLES = [45, 90, 135, 180, 225, 270, 315]


def cut_turn(stage, seeds):
    stage_img = np.array(Image.open(f"{OUT}/stage-{stage}.webp").convert("RGBA"))
    sy, sx = np.nonzero(stage_img[..., 3] > 0)
    stage_h, stage_base = sy.max() - sy.min() + 1, sy.max()
    stage_cx = (sx.min() + sx.max()) / 2
    target = body_hsv(stage_img)
    os.makedirs("poses", exist_ok=True)
    total = 0
    for k, (ang, seed) in enumerate(zip(ANGLES, seeds), 1):
        src = glob.glob(rf"E:\AI\outputs\turn\stage{stage}\a{ang}_s{seed}_*.png")[0]
        a = np.asarray(Image.open(src).convert("RGB")).astype(np.int16)
        rgba = cut.keep_main(cut.to_rgba(a, cut.background_mask(a)), False)
        ys, xs = np.nonzero(rgba[..., 3] > 0)
        p = fix_colors(rgba[ys.min():ys.max() + 1, xs.min():xs.max() + 1], stage, target)
        img = Image.fromarray(p, "RGBA")
        scale = stage_h / img.height
        img = img.resize((max(1, round(img.width * scale)), stage_h), Image.LANCZOS)
        if img.width > cut.CANVAS:
            img.thumbnail((cut.CANVAS, cut.CANVAS), Image.LANCZOS)
        canvas = Image.new("RGBA", (cut.CANVAS, cut.CANVAS), (0, 0, 0, 0))
        x = int(round(stage_cx - img.width / 2))
        x = max(0, min(cut.CANVAS - img.width, x))
        canvas.paste(img, (x, stage_base + 1 - img.height), img)
        fn = f"turn-{stage}-{k}.webp"
        canvas.save(f"{OUT}/{fn}", "WEBP", quality=88, method=6)
        Image.open(src).convert("RGB").resize((512, 512), Image.LANCZOS).save(f"poses/{fn}", "WEBP", quality=85)
        total += os.path.getsize(f"{OUT}/{fn}")
    print(f"turn stage {stage}: 7 views ({total // 1024} KB)")


if __name__ == "__main__":
    st = int(sys.argv[1])
    seeds = [int(s) for s in sys.argv[2].split(",")]
    assert len(seeds) == 7
    cut_turn(st, seeds)
