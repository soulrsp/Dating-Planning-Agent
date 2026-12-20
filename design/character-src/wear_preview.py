"""Preview sheet: every 꾸미기 item drawn on a few frames the way couple.js / style.css place it (v468).

    python wear_preview.py <slot> <out.png>      (run from this folder; slot = head | neck | hand | side)

Mirrors the CSS: the item box is `width` % of the pet box at the anchor point, height from the image's aspect,
capped (neck 19 %, hand 30 %, long hand items 46 %) with object-fit: contain, then translated by the slot's offset (hang items use their
own) and, for head / hand, rotated. Keep OFFSETS in step with style.css when either changes.
"""
import json
import re
import sys

from PIL import Image, ImageDraw

ROOT = "../../images/character"
BOX = 360
FRAMES = ["stage-1.webp", "stage-3.webp", "face-idle.webp", "stage-5.webp", "wave-3-0.webp", "dance-4-3.webp",
          "walk-4-1.webp", "sleep-4-0.webp"]
# slot: (translate x %, translate y %, rotate deg, max height % of box)
OFFSETS = {"head": (-50, -50, -14, None), "hat": (-50, -72, -14, None), "neck": (-50, -40, 0, 19), "hang": (-50, -4, 0, 19),
           "hand": (-50, -86, 10, 30), "long": (-50, -86, 10, 46), "side": (-50, -100, 0, None)}


def items(slot):
    src = open("../../couple.js", encoding="utf-8").read()
    if slot == "head":
        block = src[src.index("const COUPLE_ACCESSORIES"):src.index("];", src.index("const COUPLE_ACCESSORIES"))]
        return [dict(id=m.group(1), slot="head", hat="hat: true" in m.group(0))
                for m in re.finditer(r'\{ id: "(\w+)"[^}]*\}', block)]
    block = src[src.index("const COUPLE_WEAR ="):src.index("];", src.index("const COUPLE_WEAR ="))]
    out = []
    for m in re.finditer(r'\{ id: "(\w+)", slot: "(\w+)"[^}]*\}', block):
        if m.group(2) == slot:
            out.append(dict(id=m.group(1), slot=slot, hang="hang: true" in m.group(0), long="long: true" in m.group(0)))
    return out


def place(canvas, item, anchor, stage_frame_key=None):
    path = f"{ROOT}/{'acc' if item['slot'] == 'head' else 'wear'}/{item['id']}.webp"
    im = Image.open(path).convert("RGBA")
    tx, ty, rot, cap = OFFSETS["hang" if item.get("hang") else "hat" if item.get("hat") else "long" if item.get("long") else item["slot"]]
    bw = anchor[2] / 100 * BOX
    bh = bw * im.height / im.width
    if cap and bh > cap / 100 * BOX:
        bh = cap / 100 * BOX
    scale = min(bw / im.width, bh / im.height)            # object-fit: contain
    drawn = im.resize((max(1, round(im.width * scale)), max(1, round(im.height * scale))), Image.LANCZOS)
    box = Image.new("RGBA", (max(1, round(bw)), max(1, round(bh))), (0, 0, 0, 0))
    box.alpha_composite(drawn, ((box.width - drawn.width) // 2, (box.height - drawn.height) // 2))
    if rot:
        box = box.rotate(-rot, resample=Image.BICUBIC, expand=True)
    x = anchor[0] / 100 * BOX + tx / 100 * bw - (box.width - bw) / 2
    y = anchor[1] / 100 * BOX + ty / 100 * bh - (box.height - bh) / 2
    canvas.alpha_composite(box, (round(x), round(y)))


if __name__ == "__main__":
    slot, out = sys.argv[1], sys.argv[2]
    head = json.load(open(f"{ROOT}/anchors.json"))
    wear = json.load(open(f"{ROOT}/wear-anchors.json"))
    its = items(slot)
    sheet = Image.new("RGB", (BOX * len(FRAMES), BOX * len(its)), "white")
    for r, it in enumerate(its):
        for c, fr in enumerate(FRAMES):
            cv = Image.new("RGBA", (BOX, BOX), (255, 255, 255, 255))
            cv.alpha_composite(Image.open(f"{ROOT}/{fr}").convert("RGBA").resize((BOX, BOX)))
            if slot == "head":
                a = head.get(fr)
                if a and it.get("hat") and len(a) >= 5:
                    a = [a[3], a[4], a[2]]
            elif slot == "side":
                st = re.search(r"-(\d)", fr)
                st = "4" if fr.startswith("face-") else (st.group(1) if st else "4")
                a = (wear.get(f"stage-{st}.webp") or {}).get("s")
            else:
                a = (wear.get(fr) or {}).get("n" if slot == "neck" else "h")
            if a:
                place(cv, it, a)
            ImageDraw.Draw(cv).text((6, 6), f"{it['id']} / {fr}", fill="black")
            sheet.paste(cv.convert("RGB"), (c * BOX, r * BOX))
    sheet.save(out)
    print(f"{slot}: {len(its)} items")
