from __future__ import annotations

import csv
import io
import time
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook

import polka.demo as demo
from polka.filters import apply_filters
from polka.scraper import ScrapeError


@pytest.fixture
def calls(monkeypatch, travel_result):
    recorded: list[tuple] = []

    def fake(category, pages, max_price, min_rating):
        recorded.append((category, pages, max_price, min_rating))
        kept, dropped = apply_filters(travel_result.books, max_price, min_rating)
        return replace(
            travel_result,
            books=kept,
            pages=pages,
            pages_fetched=min(pages, 1),
            max_price=max_price,
            min_rating=min_rating,
            found=len(travel_result.books),
            filtered=dropped,
        )

    monkeypatch.setattr(demo, "collect_books", fake)
    return recorded


@pytest.fixture
def client(calls):
    return TestClient(demo.create_app())


def test_pages_and_legal_are_real(client):
    index = client.get("/")
    assert index.status_code == 200
    assert "Полка" in index.text
    assert "/static/app.js" in index.text
    assert "/legal/offer" in index.text and "/legal/privacy" in index.text
    assert "Собрать каталог" in index.text
    assert "http://" not in index.text and "https://cdn" not in index.text

    privacy = client.get("/legal/privacy")
    offer = client.get("/legal/offer")
    assert privacy.status_code == 200 and offer.status_code == 200
    assert "Политика конфиденциальности" in privacy.text
    assert "персональные данные" in privacy.text.lower()
    assert "cookies" in privacy.text
    assert "файлов журналов" in privacy.text
    assert "Условия использования" in offer.text
    assert "как есть" in offer.text
    assert "не связан" in offer.text
    assert "перепродажи контента" in offer.text
    assert "Условия использования" in offer.text
    assert len(privacy.text) > 2000 and len(offer.text) > 2000


def test_static_assets_and_headers(client):
    css = client.get("/static/style.css")
    js = client.get("/static/app.js")
    font = client.get("/static/fonts/PTSerif-700-cyr.woff2")
    assert css.status_code == 200 and js.status_code == 200 and font.status_code == 200
    assert "PT Serif" in css.text and "@keyframes sk-pulse" in css.text
    assert "xlsxBtn.disabled" in js.text
    docs = client.get("/api/docs")
    assert docs.status_code == 200
    assert "POST /api/books" in docs.text and "GET /api/export.xlsx" in docs.text
    assert "/static/style.css" in docs.text
    assert "jsdelivr" not in docs.text and "cdn." not in docs.text
    schema = client.get("/openapi.json")
    assert schema.status_code == 200
    assert {"/api/books", "/api/export.xlsx", "/api/export.csv", "/api/categories"} <= set(schema.json()["paths"])
    assert client.get("/health").json() == {"status": "ok", "service": "polka"}
    assert "default-src 'self'" in client.get("/").headers["content-security-policy"]
    assert client.get("/").headers["x-content-type-options"] == "nosniff"
    assert "set-cookie" not in client.get("/").headers


def test_categories_are_allowlisted(client):
    data = client.get("/api/categories").json()
    slugs = {item["slug"] for item in data["categories"]}
    assert len(slugs) == 10
    assert {"travel", "mystery", "historical-fiction", "poetry", "science", "young-adult", "fiction", "philosophy"} <= slugs
    assert data["max_pages"] == 5
    assert data["source"] == "books.toscrape.com"


def test_post_filter_cache_and_exports(client, calls, travel_result):
    payload = {"category": "travel", "pages": 1, "max_price": 40, "min_rating": 4}
    first = client.post("/api/books", json=payload)
    assert first.status_code == 200
    data = first.json()
    assert calls == [("travel", 1, 40.0, 4)]
    assert [book["title"] for book in data["books"]] == ["1,000 Places to See Before You Die"]
    book = data["books"][0]
    assert book["price"] == 26.08
    assert book["rating"] == 5
    assert book["availability"] == "In stock"
    assert book["currency"] == "GBP"
    assert book["url"].startswith("https://books.toscrape.com/catalogue/")
    assert book["image_url"].startswith("https://books.toscrape.com/")
    summary = data["summary"]
    assert summary["found"] == 11
    assert summary["filtered"] == 10
    assert summary["returned"] == 1
    assert summary["pages"] == 1 and summary["pages_fetched"] == 1
    assert summary["cached"] is False
    assert summary["source"] == "https://books.toscrape.com/"

    second = client.post("/api/books", json=payload)
    assert second.status_code == 200
    assert second.json()["summary"]["cached"] is True
    assert len(calls) == 1

    different = client.post("/api/books", json={**payload, "min_rating": 3})
    assert different.status_code == 200
    assert different.json()["summary"]["cached"] is False
    assert len(calls) == 2

    xlsx = client.get("/api/export.xlsx", params=payload)
    assert xlsx.status_code == 200
    assert xlsx.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    assert 'filename="polka-travel.xlsx"' in xlsx.headers["content-disposition"]
    assert len(calls) == 2
    wb = load_workbook(io.BytesIO(xlsx.content))
    assert wb.sheetnames == ["Книги", "Сводка"]
    ws = wb["Книги"]
    assert ws.max_row == 2
    assert ws["A2"].value == book["title"]
    assert ws["B2"].value == 26.08
    assert ws["B2"].number_format == "£#,##0.00"
    assert ws["C2"].value == 5
    assert ws["D2"].value == "In stock"
    assert ws["F2"].hyperlink.target == book["url"]
    info = {row[0].value: row[1].value for row in wb["Сводка"].iter_rows(max_col=2)}
    assert info["Найдено книг"] == 11
    assert info["Отфильтровано"] == 10
    assert info["Максимальная цена, GBP"] == 40.0
    assert info["Минимальный рейтинг"] == 4

    csv_response = client.get("/api/export.csv", params=payload)
    assert csv_response.status_code == 200
    assert csv_response.headers["content-type"].startswith("text/csv")
    assert 'filename="polka-travel.csv"' in csv_response.headers["content-disposition"]
    assert csv_response.content.startswith(b"\xef\xbb\xbf")
    rows = list(csv.reader(io.StringIO(csv_response.content.decode("utf-8-sig"), newline="")))
    assert len(rows) == 2
    assert rows[0][0] == "Название"
    assert rows[1][0] == book["title"]
    assert rows[1][1] == "26.08"
    assert len(calls) == 2


def test_pages_two_without_next_page_reports_actual(client, calls):
    response = client.post("/api/books", json={"category": "travel", "pages": 2})
    assert response.status_code == 200
    assert response.json()["summary"]["pages"] == 2
    assert response.json()["summary"]["pages_fetched"] == 1
    assert calls[0] == ("travel", 2, None, 0)


@pytest.mark.parametrize(
    "payload",
    [
        {"pages": 1},
        {"category": "", "pages": 1},
        {"category": "unknown", "pages": 1},
        {"category": "https://example.org/", "pages": 1},
        {"category": "travel", "pages": 0},
        {"category": "travel", "pages": 6},
        {"category": "travel", "pages": -1},
        {"category": "travel", "pages": 1.5},
        {"category": "travel", "pages": "abc"},
        {"category": "travel", "pages": True},
        {"category": "travel", "pages": 1, "min_rating": -1},
        {"category": "travel", "pages": 1, "min_rating": 6},
        {"category": "travel", "pages": 1, "min_rating": 2.5},
        {"category": "travel", "pages": 1, "max_price": -0.01},
        {"category": "travel", "pages": 1, "max_price": "abc"},
        {"category": "travel", "pages": 1, "max_price": True},
    ],
)
def test_invalid_payload_returns_russian_json(client, calls, payload):
    response = client.post("/api/books", json=payload)
    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "validation_error"
    message = error["message"].lower()
    assert any(word in message for word in ("проверьте", "рейтинг", "цена", "страниц", "неизвестная"))
    assert any("а" <= char <= "я" for char in message)
    assert calls == []


@pytest.mark.parametrize(
    "params",
    [
        {},
        {"category": "unknown", "pages": 1},
        {"category": "travel", "pages": 0},
        {"category": "travel", "pages": 6},
        {"category": "travel", "pages": 1, "min_rating": 6},
        {"category": "travel", "pages": 1, "min_rating": -1},
        {"category": "travel", "pages": 1, "max_price": -1},
        {"category": "travel", "pages": "x"},
    ],
)
def test_invalid_export_returns_json_422(client, calls, params):
    for fmt in ("xlsx", "csv"):
        response = client.get(f"/api/export.{fmt}", params=params)
        assert response.status_code == 422
        assert response.headers["content-type"].startswith("application/json")
        error = response.json()["error"]
        assert error["code"] == "validation_error"
        assert error["message"]
    assert calls == []


def test_zero_price_and_zero_rating_are_valid(client, calls):
    response = client.post("/api/books", json={"category": "travel", "pages": 1, "max_price": 0, "min_rating": 0})
    assert response.status_code == 200
    assert response.json()["books"] == []
    assert response.json()["summary"]["filtered"] == 11
    csv_response = client.get("/api/export.csv", params={"category": "travel", "pages": 1, "max_price": 0, "min_rating": 0})
    assert csv_response.status_code == 200
    rows = list(csv.reader(io.StringIO(csv_response.content.decode("utf-8-sig"), newline="")))
    assert len(rows) == 1


@pytest.mark.parametrize("route", ["/api/books", "/api/export.xlsx", "/api/export.csv"])
def test_source_failure_returns_502_json(client, calls, route):
    app = client.app
    app.state.cache.clear()
    app.state.fetch = lambda *params: (_ for _ in ()).throw(ScrapeError("Не удалось получить страницу каталога (HTTP 503). Повторите запрос позже."))
    if route == "/api/books":
        response = client.post(route, json={"category": "poetry", "pages": 1})
    else:
        response = client.get(route, params={"category": "poetry", "pages": 1})
    assert response.status_code == 502
    error = response.json()["error"]
    assert error["code"] == "source_unavailable"
    assert "HTTP 503" in error["message"]
    assert calls == []


def test_cache_expires_after_ttl(monkeypatch, travel_result, calls):
    now = [100.0]
    app = demo.create_app(ttl=300, clock=lambda: now[0])
    with TestClient(app) as client:
        payload = {"category": "travel", "pages": 1}
        assert client.post("/api/books", json=payload).json()["summary"]["cached"] is False
        now[0] += 299
        assert client.post("/api/books", json=payload).json()["summary"]["cached"] is True
        now[0] += 2
        assert client.post("/api/books", json=payload).json()["summary"]["cached"] is False
        assert len(calls) == 2
        client.get("/api/export.csv", params=payload)
        assert len(calls) == 2
