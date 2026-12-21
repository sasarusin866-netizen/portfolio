from __future__ import annotations

import csv
import io
from dataclasses import replace

from openpyxl import load_workbook

from polka.exporters import (
    BOOKS_HEADERS,
    CSV_HEADERS,
    build_csv,
    build_workbook,
    write_csv,
    write_xlsx,
)


def test_xlsx_workbook_structure(travel_result):
    wb = build_workbook(travel_result)
    assert wb.sheetnames == ["Книги", "Сводка"]
    ws = wb["Книги"]
    assert [cell.value for cell in ws[1]] == BOOKS_HEADERS
    assert ws.max_row == 12
    assert ws.max_column == 7
    assert ws.freeze_panes == "A2"
    assert ws.auto_filter.ref == "A1:G12"
    assert ws.column_dimensions["A"].width == 46
    assert len(ws._images) == 0

    first = ws[2]
    assert first[0].value == "It's Only the Himalayas"
    assert first[1].value == 45.17
    assert first[1].number_format == "£#,##0.00"
    assert first[1].data_type == "n"
    assert first[2].value == 2
    assert first[3].value == "In stock"
    assert first[4].value == "Путешествия"
    assert first[5].value == "https://books.toscrape.com/catalogue/its-only-the-himalayas_981/index.html"
    assert first[5].hyperlink.target == first[5].value
    assert first[6].hyperlink.target.startswith("https://books.toscrape.com/media/cache/")


def test_xlsx_summary_contains_parameters(travel_result):
    ws = build_workbook(travel_result)["Сводка"]
    summary = {row[0].value: row[1].value for row in ws.iter_rows(min_row=1, max_row=ws.max_row, max_col=2)}
    assert summary["Источник"] == "https://books.toscrape.com/"
    assert "travel" in summary["Категория"]
    assert summary["Запрошено страниц"] == 1
    assert summary["Получено страниц"] == 1
    assert summary["Найдено книг"] == 11
    assert summary["Отфильтровано"] == 0
    assert summary["В файле"] == 11
    assert summary["Дата сбора"] == travel_result.collected_at
    assert summary["Максимальная цена, GBP"] == "без ограничения"
    assert summary["Минимальный рейтинг"] == 0


def test_write_xlsx_and_reopen(tmp_path, travel_result):
    path = write_xlsx(replace(travel_result, pages=3, pages_fetched=1, max_price=40.0, min_rating=3), tmp_path / "out" / "books.xlsx")
    assert path.exists() and path.stat().st_size > 0
    wb = load_workbook(path)
    ws = wb["Книги"]
    assert ws.max_row == 12
    assert ws["B2"].number_format == "£#,##0.00"
    summary = wb["Сводка"]
    labels = {row[0].value: row[1].value for row in summary.iter_rows(max_col=2)}
    assert labels["Запрошено страниц"] == 3
    assert labels["Получено страниц"] == 1
    assert labels["Максимальная цена, GBP"] == 40.0
    assert labels["Минимальный рейтинг"] == 3
    assert labels["Найдено книг"] == 11


def test_csv_bom_headers_and_rows(travel_result):
    raw = build_csv(travel_result.books)
    assert raw.startswith(b"\xef\xbb\xbf")
    rows = list(csv.reader(io.StringIO(raw.decode("utf-8-sig"), newline="")))
    assert rows[0] == CSV_HEADERS
    assert len(rows) == 12
    assert rows[1][0] == "It's Only the Himalayas"
    assert rows[1][1] == "45.17"
    assert rows[1][2] == "2"
    assert rows[1][3] == "In stock"
    assert rows[1][4] == "Путешествия"
    assert rows[1][5].startswith("https://books.toscrape.com/catalogue/")
    assert any("Vagabonding" in row[0] for row in rows[1:])


def test_csv_with_crlf_and_commas_is_valid(tmp_path, travel_result):
    path = write_csv(travel_result.books, tmp_path / "books.csv")
    raw = path.read_bytes()
    assert raw.startswith(b"\xef\xbb\xbf")
    rows = list(csv.reader(io.StringIO(raw.decode("utf-8-sig"), newline="")))
    # В названии Vagabonding есть запятая, строка не должна распасться.
    vagabonding = next(row for row in rows if row[0].startswith("Vagabonding"))
    assert len(vagabonding) == len(CSV_HEADERS)
    assert "\r\n" in raw.decode("utf-8-sig")


def test_empty_result_still_writes_header(tmp_path, travel_result):
    empty = replace(travel_result, books=[], found=0, filtered=0)
    wb = build_workbook(empty)
    ws = wb["Книги"]
    assert ws.max_row == 1
    assert ws.auto_filter.ref == "A1:G1"
    rows = list(csv.reader(io.StringIO(build_csv([]).decode("utf-8-sig"), newline="")))
    assert rows == [CSV_HEADERS]
    assert write_csv([], tmp_path / "empty.csv").read_bytes().startswith(b"\xef\xbb\xbf")
