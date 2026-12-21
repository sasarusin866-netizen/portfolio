from __future__ import annotations

import csv
import io
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from .models import SOURCE, Book, CatalogResult

BOOKS_SHEET = "Книги"
SUMMARY_SHEET = "Сводка"
BOOKS_HEADERS = [
    "Название",
    "Цена, GBP",
    "Рейтинг",
    "Наличие",
    "Категория",
    "Ссылка на товар",
    "Ссылка на обложку",
]
CSV_HEADERS = BOOKS_HEADERS
PRICE_FORMAT = '£#,##0.00'
_HEADER_FILL = PatternFill("solid", fgColor="E6DBC6")
_HEADER_FONT = Font(name="Calibri", bold=True, color="1F2723")
_WIDTHS = [46, 13, 10, 16, 28, 62, 62]


def _book_row(book: Book) -> list[object]:
    return [
        book.title,
        float(book.price) if book.price is not None else None,
        book.rating,
        book.availability,
        book.category,
        book.url,
        book.image_url,
    ]


def build_workbook(result: CatalogResult) -> Workbook:
    wb = Workbook()
    ws = wb.active
    ws.title = BOOKS_SHEET
    ws.append(BOOKS_HEADERS)
    for cell in ws[1]:
        cell.font = _HEADER_FONT
        cell.fill = _HEADER_FILL
        cell.alignment = Alignment(vertical="center", wrap_text=True)
    ws.row_dimensions[1].height = 24
    for col, width in enumerate(_WIDTHS, start=1):
        ws.column_dimensions[get_column_letter(col)].width = width
    for book in result.books:
        ws.append(_book_row(book))
        row = ws.max_row
        ws.cell(row, 2).number_format = PRICE_FORMAT
        ws.cell(row, 1).alignment = Alignment(wrap_text=True, vertical="top")
        ws.cell(row, 6).hyperlink = book.url
        ws.cell(row, 6).style = "Hyperlink"
        if book.image_url:
            ws.cell(row, 7).hyperlink = book.image_url
            ws.cell(row, 7).style = "Hyperlink"
        ws.cell(row, 3).alignment = Alignment(horizontal="center")
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(BOOKS_HEADERS))}{max(1, ws.max_row)}"
    ws.sheet_view.showGridLines = False

    info = wb.create_sheet(SUMMARY_SHEET)
    rows = [
        ("Источник", SOURCE),
        ("Категория", f"{result.category_title} ({result.category})"),
        ("Запрошено страниц", result.pages),
        ("Получено страниц", result.pages_fetched),
        ("Дата сбора", result.collected_at),
        ("Максимальная цена, GBP", result.max_price if result.max_price is not None else "без ограничения"),
        ("Минимальный рейтинг", result.min_rating),
        ("Найдено книг", result.found),
        ("Отфильтровано", result.filtered),
        ("В файле", len(result.books)),
        ("Время сбора, с", round(result.elapsed, 2)),
        (
            "Примечание",
            "Учебная выгрузка. Цену и наличие проверяйте на странице товара. "
            "Ссылки ведут на books.toscrape.com.",
        ),
    ]
    for label, value in rows:
        info.append([label, value])
    info.column_dimensions["A"].width = 28
    info.column_dimensions["B"].width = 86
    for row in info.iter_rows(min_row=1, max_row=info.max_row, min_col=1, max_col=1):
        row[0].font = Font(bold=True)
        row[0].alignment = Alignment(vertical="top")
    for row in info.iter_rows(min_row=1, max_row=info.max_row, min_col=2, max_col=2):
        row[0].alignment = Alignment(wrap_text=True, vertical="top")
    info["B5"].number_format = "@"
    return wb


def write_xlsx(result: CatalogResult, path: str | Path) -> Path:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    build_workbook(result).save(target)
    return target


def build_csv(books: list[Book]) -> bytes:
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer)
    writer.writerow(CSV_HEADERS)
    for book in books:
        writer.writerow(
            [
                book.title,
                f"{book.price:.2f}" if book.price is not None else "",
                book.rating if book.rating is not None else "",
                book.availability or "",
                book.category,
                book.url,
                book.image_url or "",
            ]
        )
    return buffer.getvalue().encode("utf-8-sig")


def write_csv(books: list[Book], path: str | Path) -> Path:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(build_csv(books))
    return target
