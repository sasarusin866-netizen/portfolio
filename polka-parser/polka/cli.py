from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .exporters import write_csv, write_xlsx
from .models import CATEGORIES
from .scraper import ScrapeError
from .service import collect_books
from .validation import MAX_PAGES, ValidationError, validate_params


def _configure_output() -> None:
    """В перенаправленном выводе отдавать UTF-8, чтобы кириллица не терялась."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            continue
        try:
            if not stream.isatty():
                reconfigure(encoding="utf-8")
        except (OSError, ValueError):
            pass


def _books_word(count: int) -> str:
    if count % 10 == 1 and count % 100 != 11:
        return "книга"
    if count % 10 in (2, 3, 4) and count % 100 not in (12, 13, 14):
        return "книги"
    return "книг"


def build_parser() -> argparse.ArgumentParser:
    slugs = ", ".join(CATEGORIES)
    parser = argparse.ArgumentParser(
        prog="python -m polka.cli",
        description=(
            "Полка собирает каталог books.toscrape.com в таблицу Excel или CSV. "
            "Доступны только категории из списка, произвольные адреса не принимаются."
        ),
        epilog=f"Категории: {slugs}.",
    )
    parser.add_argument("--category", required=True, help="слаг категории из списка ниже")
    parser.add_argument(
        "--pages", type=int, default=5, help=f"страниц каталога, от 1 до {MAX_PAGES} (по умолчанию 5)"
    )
    parser.add_argument("--max-price", type=float, default=None, help="максимальная цена в GBP, например 40")
    parser.add_argument("--min-rating", type=int, default=0, help="минимальный рейтинг от 0 до 5 (по умолчанию 0)")
    parser.add_argument(
        "--format",
        choices=("xlsx", "csv", "both"),
        default="xlsx",
        help="формат результата: xlsx, csv или both (по умолчанию xlsx)",
    )
    parser.add_argument(
        "--out",
        default="out/books.xlsx",
        help="путь к файлу результата; расширение определяется форматом (по умолчанию out/books.xlsx)",
    )
    return parser


def _output_paths(out: str, fmt: str) -> list[tuple[str, Path]]:
    path = Path(out)
    base = path.with_suffix("") if path.suffix.lower() in {".xlsx", ".csv"} else path
    paths: list[tuple[str, Path]] = []
    if fmt in ("xlsx", "both"):
        paths.append(("xlsx", base.with_suffix(".xlsx")))
    if fmt in ("csv", "both"):
        paths.append(("csv", base.with_suffix(".csv")))
    return paths


def main(argv: list[str] | None = None) -> int:
    _configure_output()
    args = build_parser().parse_args(argv)
    try:
        category, pages, max_price, min_rating = validate_params(
            args.category, args.pages, args.max_price, args.min_rating, max_pages=MAX_PAGES
        )
    except ValidationError as exc:
        print(f"Ошибка параметров: {exc}", file=sys.stderr)
        print("Доступные категории: " + ", ".join(CATEGORIES), file=sys.stderr)
        return 2
    try:
        result = collect_books(category, pages, max_price, min_rating)
    except ScrapeError as exc:
        print(f"Ошибка: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("Сбор отменён.", file=sys.stderr)
        return 130
    try:
        written: list[tuple[str, Path]] = []
        for fmt, path in _output_paths(args.out, args.format):
            if fmt == "xlsx":
                written.append((fmt, write_xlsx(result, path)))
            else:
                written.append((fmt, write_csv(result.books, path)))
    except OSError as exc:
        print(f"Не удалось записать файл: {exc}", file=sys.stderr)
        return 1
    print(
        f"Готово: {len(result.books)} {_books_word(len(result.books))} после фильтров, "
        f"найдено уникальных: {result.found}, отфильтровано: {result.filtered}. "
        f"Страниц получено: {result.pages_fetched} из {result.pages}. "
        f"Время: {result.elapsed:.2f} с."
    )
    if not result.books:
        print("Ничего не найдено. Ослабьте фильтры цены или рейтинга.")
    for fmt, path in written:
        print(f"{fmt.upper()}: {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
