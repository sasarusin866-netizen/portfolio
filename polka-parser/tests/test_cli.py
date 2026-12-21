from __future__ import annotations

from dataclasses import replace

import pytest
from openpyxl import load_workbook

from polka import cli
from polka.filters import apply_filters
from polka.scraper import ScrapeError


def test_help_mentions_source_limits_and_examples(capsys):
    with pytest.raises(SystemExit) as exit_info:
        cli.main(["--help"])
    assert exit_info.value.code == 0
    text = capsys.readouterr().out
    for value in ("books.toscrape.com", "--category", "--pages", "--max-price", "--min-rating", "--format", "--out", "travel", "poetry", "both"):
        assert value in text
    assert "произвольные адреса не принимаются" in text


def test_output_paths_for_formats():
    both = cli._output_paths("out/books.xlsx", "both")
    assert [fmt for fmt, _ in both] == ["xlsx", "csv"]
    assert [path.name for _, path in both] == ["books.xlsx", "books.csv"]
    assert all(path.parent.name == "out" for _, path in both)
    assert cli._output_paths("result", "csv")[0][1].name == "result.csv"
    assert cli._output_paths("result.txt", "xlsx")[0][1].name == "result.xlsx"


def test_cli_filters_and_writes_both_formats(monkeypatch, capsys, tmp_path, travel_result):
    captured = {}

    def fake(category, pages, max_price, min_rating):
        captured.update(category=category, pages=pages, max_price=max_price, min_rating=min_rating)
        kept, dropped = apply_filters(travel_result.books, max_price, min_rating)
        return replace(
            travel_result, books=kept, max_price=max_price, min_rating=min_rating, filtered=dropped
        )

    monkeypatch.setattr(cli, "collect_books", fake)
    out = tmp_path / "out" / "books.xlsx"
    code = cli.main(
        [
            "--category", "travel", "--pages", "1", "--max-price", "40",
            "--min-rating", "4", "--format", "both", "--out", str(out),
        ]
    )
    assert code == 0
    assert captured == {"category": "travel", "pages": 1, "max_price": 40.0, "min_rating": 4}
    xlsx = tmp_path / "out" / "books.xlsx"
    csv_file = tmp_path / "out" / "books.csv"
    assert xlsx.exists() and csv_file.exists()
    wb = load_workbook(xlsx)
    assert wb.sheetnames == ["Книги", "Сводка"]
    ws = wb["Книги"]
    assert ws.max_row == 2
    assert ws["A2"].value == "1,000 Places to See Before You Die"
    assert ws["B2"].number_format == "£#,##0.00"
    assert csv_file.read_bytes().startswith(b"\xef\xbb\xbf")
    lines = csv_file.read_text(encoding="utf-8-sig").splitlines()
    assert len(lines) == 2
    printed = capsys.readouterr().out
    assert "1 книга после фильтров" in printed
    assert "XLSX:" in printed and "CSV:" in printed


@pytest.mark.parametrize(
    "args",
    [
        ["--category", "https://example.org/"],
        ["--category", "travel", "--pages", "0"],
        ["--category", "travel", "--pages", "1", "--min-rating", "6"],
        ["--category", "travel", "--pages", "1", "--max-price", "-1"],
    ],
)
def test_cli_rejects_bad_params(monkeypatch, capsys, tmp_path, args):
    monkeypatch.setattr(cli, "collect_books", lambda *a: pytest.fail("сеть не должна вызываться"))
    target = tmp_path / "should-not-exist.xlsx"
    code = cli.main([*args, "--out", str(target)])
    assert code == 2
    assert "Ошибка параметров:" in capsys.readouterr().err
    assert not target.exists()


def test_cli_returns_one_on_source_error(monkeypatch, capsys, tmp_path):
    def fail(*args):
        raise ScrapeError("Не удалось получить страницу каталога (HTTP 503). Повторите запрос позже.")

    monkeypatch.setattr(cli, "collect_books", fail)
    target = tmp_path / "books.xlsx"
    assert cli.main(["--category", "travel", "--out", str(target)]) == 1
    assert "Ошибка: Не удалось получить страницу каталога" in capsys.readouterr().err
    assert not target.exists()


def test_cli_missing_required_category_exits_two(capsys):
    with pytest.raises(SystemExit) as exit_info:
        cli.main([])
    assert exit_info.value.code == 2
    assert "--category" in capsys.readouterr().err
