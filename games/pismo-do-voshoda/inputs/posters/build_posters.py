"""Build the two 44x52 in-world posters from the supplied reference photos.

This is a derivative, limited-palette pixel-art treatment, not an original
drawing.  The originals stay in inputs/posters/references and are never copied
to public/.  Run with Pillow + numpy:

    python inputs/posters/build_posters.py
"""

from pathlib import Path
from collections import deque

import numpy as np
from PIL import Image, ImageDraw


HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
OUT = ROOT / "public" / "assets" / "posters"
ART_W, ART_H = 42, 36
INK = (27, 29, 35)
PAPER = (244, 232, 207)
ACCENT = (219, 123, 84)

# Each poster has its own small, fixed palette.  Colours are deliberately
# related to the game's dawn palette (ink, paper, brick, ochre, pine).
PALETTE_A = [
    "#171820", "#242632", "#343745", "#4A4C59", "#6A625F",
    "#F3D9B2", "#E5BD91", "#C99B76", "#AA7A61", "#875749",
    "#673C36", "#F2E5CC", "#CBBBA4", "#99897A", "#5E5552",
    "#B9573C", "#E6A55C", "#7E4238", "#3D3036", "#D0B786",
]
PALETTE_B = [
    "#151923", "#222838", "#303A4F", "#46546B", "#66778B",
    "#A9B6C3", "#D8DDE2", "#F5F0E6", "#D3BFA8", "#E8B795",
    "#D59A78", "#B87860", "#8D584A", "#643E3C", "#382A32",
    "#8D755D", "#B49A7D", "#C99757", "#D1A15F", "#8E563A",
    "#587786", "#7C9AA2", "#A9BBB7", "#D4BFA1", "#E6CCA7",
]

GLYPHS = {
    "А": ["010", "101", "111", "101", "101"],
    "В": ["110", "101", "110", "101", "110"],
    "Г": ["111", "100", "100", "100", "100"],
    "Д": ["010", "101", "101", "111", "101"],
    "Ё": ["101", "111", "111", "101", "111"],
    "Ж": ["101", "101", "111", "101", "101"],
    "О": ["111", "101", "101", "101", "111"],
    "Р": ["110", "101", "110", "100", "100"],
    "С": ["011", "100", "100", "100", "011"],
    "Т": ["111", "010", "010", "010", "010"],
    "Х": ["101", "101", "010", "101", "101"],
}


def hex_rgb(value: str) -> tuple[int, int, int]:
    return tuple(int(value[i : i + 2], 16) for i in (1, 3, 5))


def pixelate(image: Image.Image, palette: list[str], strength: float = 1.0) -> Image.Image:
    """Area-downsample, gently sharpen colours, then map to the fixed palette."""
    small = image.convert("RGB").resize((ART_W, ART_H), Image.Resampling.LANCZOS)
    arr = np.asarray(small, dtype=np.float64)
    # Restore a little local contrast lost by area averaging.
    mean = arr.mean(axis=(0, 1), keepdims=True)
    arr = mean + (arr - mean) * strength
    pal = np.array([hex_rgb(c) for c in palette], dtype=np.float64)
    # Human vision is more sensitive to green; weight the error accordingly.
    weights = np.array([0.9, 1.2, 0.7])
    dist = (((arr[:, :, None, :] - pal[None, None, :, :]) ** 2) * weights).sum(axis=-1)
    out = pal[dist.argmin(axis=-1)].clip(0, 255).astype(np.uint8)
    return Image.fromarray(out, "RGB")


def text(draw: ImageDraw.ImageDraw, phrase: str, x: int, y: int, color: tuple[int, int, int]) -> None:
    for ch in phrase:
        glyph = GLYPHS.get(ch)
        if glyph is None:
            x += 4
            continue
        for row, bits in enumerate(glyph):
            for col, bit in enumerate(bits):
                if bit == "1":
                    draw.point((x + col, y + row), fill=color)
        x += 4


def finish(art: Image.Image, title: str, serial: str, accent: tuple[int, int, int]) -> Image.Image:
    poster = Image.new("RGB", (44, 52), INK)
    # Thin inset paper keyline keeps the poster a deliberately printed object.
    poster.paste(art, (1, 10))
    draw = ImageDraw.Draw(poster)
    draw.rectangle((1, 1, 42, 8), fill=(24, 31, 42))
    draw.line((1, 9, 42, 9), fill=accent)
    # Both mottos contain ten glyphs: 2 px side margins on the 44 px sheet.
    text(draw, title, 2, 2, PAPER)
    draw.rectangle((1, 46, 42, 50), fill=(24, 31, 42))
    draw.line((1, 46, 42, 46), fill=accent)
    # A tiny issuer mark and serial: original, non-informational typography.
    draw.rectangle((3, 48, 8, 48), fill=(227, 176, 85))
    draw.point((5, 47), fill=(227, 176, 85))
    draw.point((5, 49), fill=(227, 176, 85))
    for i, ch in enumerate(serial):
        sx = 36 - (len(serial) - 1 - i) * 3
        # Three-pixel digits are enough for a decorative print run number.
        mats = {
            "0": ["111", "101", "101", "101", "111"],
            "1": ["010", "110", "010", "010", "111"],
            "2": ["110", "001", "010", "100", "111"],
            "3": ["110", "001", "010", "001", "110"],
            "4": ["101", "101", "111", "001", "001"],
            "7": ["111", "001", "010", "010", "010"],
        }
        for row, bits in enumerate(mats[ch]):
            for col, bit in enumerate(bits):
                if bit == "1":
                    draw.point((sx + col, 48 + row), fill=(214, 196, 165))
    return poster


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    a = Image.open(HERE / "references" / "poster-a.png").convert("RGB")
    # Clean forehead-to-chest crop: excludes the original top caption, lower
    # caption and LUMA watermark completely.  Only the supplied face/uniform
    # and a little of the warm doorway remain as reference.
    a = a.crop((180, 150, 620, 510))
    # The reference photographs are 900/1000 px; the script is deterministic.
    art_a = pixelate(a, PALETTE_A, 1.06)
    poster_a = finish(art_a, "ДО ВОСХОДА", "24", (219, 123, 84))
    poster_a.save(OUT / "postmaster.png", optimize=True)

    b = Image.open(HERE / "references" / "poster-b.png").convert("RGB")
    # Hair, eyes, beard, white tee and the top of the dark hooded jacket.
    b = b.crop((225, 129, 775, 600))
    # The supplied studio portrait has a seamless grey backdrop.  Replace
    # only that connected exterior (not the white tee or zip trim) with an
    # original teal-to-warm "before sunrise" gradient and a small rising sun.
    # This also gives the dark hair and hood a readable silhouette.
    rgb = np.asarray(b, dtype=np.int16)
    border = np.concatenate([rgb[0], rgb[-1], rgb[:, 0], rgb[:, -1]])
    bg_reference = np.median(border, axis=0)
    candidate = (np.abs(rgb - bg_reference).max(axis=2) < 38) & (rgb.mean(axis=2) > 183)
    h, w = candidate.shape
    seen = np.zeros((h, w), dtype=bool)
    queue: deque[tuple[int, int]] = deque()
    for x in range(w):
        for y in (0, h - 1):
            if candidate[y, x] and not seen[y, x]:
                seen[y, x] = True
                queue.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if candidate[y, x] and not seen[y, x]:
                seen[y, x] = True
                queue.append((y, x))
    while queue:
        cy, cx = queue.popleft()
        for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
            if 0 <= ny < h and 0 <= nx < w and candidate[ny, nx] and not seen[ny, nx]:
                seen[ny, nx] = True
                queue.append((ny, nx))
    bg = rgb.astype(np.float64)
    yy, xx = np.mgrid[0:h, 0:w]
    t = (yy / (h - 1))[..., None]
    sky = np.array([70, 103, 118]) * (1 - t) + np.array([219, 195, 166]) * t
    sun = ((xx - 278) ** 2 + (yy - 228) ** 2) < 128 ** 2
    sky[sun] = sky[sun] * 0.12 + np.array([219, 158, 91]) * 0.88
    bg[seen] = sky[seen]
    b = Image.fromarray(bg.clip(0, 255).astype(np.uint8), "RGB")
    art_b = pixelate(b, PALETTE_B, 1.08)
    poster_b = finish(art_b, "ГОРОД ЖДЁТ", "07", (224, 168, 91))
    poster_b.save(OUT / "lamplighter.png", optimize=True)


if __name__ == "__main__":
    main()
