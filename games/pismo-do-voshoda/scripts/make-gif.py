# Собирает artifacts/gameplay.gif из реальных кадров кампании, снятых qa-bot.mjs --gif.
# Запуск: python scripts/make-gif.py (нужен Pillow; запускать после pnpm test:e2e
# и pnpm exec node scripts/qa-bot.mjs --gif: меню и финальный экран берутся из artifacts/).
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ART = ROOT / "artifacts"
FRAMES = ART / "_gif-frames"
SIZE = (640, 360)
COLORS = 128
FRAME_MS = 130


def fit(path: Path) -> Image.Image:
    return Image.open(path).convert("RGB").resize(SIZE, Image.Resampling.NEAREST)


def main() -> None:
    files = sorted(FRAMES.glob("f*.jpg"))
    if not files:
        raise SystemExit("Нет кадров в artifacts/_gif-frames. Сначала запустите scripts/qa-bot.mjs --gif")
    menu_path = ART / "desktop-menu.png"
    win_path = ART / "desktop-win.png"
    if not menu_path.exists() or not win_path.exists():
        raise SystemExit("Сначала запустите pnpm test:e2e: нужны artifacts/desktop-menu.png и desktop-win.png")

    menu = fit(menu_path)
    win = fit(win_path)
    # Одна общая палитра на весь GIF: меньше вес и нет мерцания цветов между кадрами.
    palette = menu.quantize(colors=COLORS, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    quantize = lambda im: im.quantize(palette=palette, dither=Image.Dither.NONE)

    frames = [quantize(menu)] + [quantize(fit(f)) for f in files] + [quantize(win)]
    # Кадры бот снимает примерно каждые 130 мс; меню и финальный экран держим дольше.
    durations = [1500] + [FRAME_MS] * len(files) + [2600]

    out = ART / "gameplay.gif"
    frames[0].save(
        out,
        save_all=True,
        append_images=frames[1:],
        duration=durations,
        loop=0,
        optimize=True,
        disposal=1,
    )
    print(f"{out.name}: {out.stat().st_size / 1024 / 1024:.2f} MiB, frames {len(frames)}, {sum(durations) / 1000:.1f} s")


if __name__ == "__main__":
    main()
