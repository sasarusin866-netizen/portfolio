from __future__ import annotations

from pathlib import Path

import pytest

from polka.models import CatalogResult
from polka.scraper import parse_catalog_page

FIXTURES = Path(__file__).parent / "fixtures"
TRAVEL_URL = "https://books.toscrape.com/catalogue/category/books/travel_2/index.html"
FICTION_URL = "https://books.toscrape.com/catalogue/category/books/fiction_10/index.html"


@pytest.fixture
def travel_html() -> str:
    return (FIXTURES / "travel_p1.html").read_text(encoding="utf-8")


@pytest.fixture
def fiction_p1_html() -> str:
    return (FIXTURES / "fiction_p1.html").read_text(encoding="utf-8")


@pytest.fixture
def fiction_p2_html() -> str:
    return (FIXTURES / "fiction_p2.html").read_text(encoding="utf-8")


@pytest.fixture
def travel_result(travel_html: str) -> CatalogResult:
    books, _ = parse_catalog_page(travel_html, TRAVEL_URL, "Путешествия")
    return CatalogResult(
        books=books,
        category="travel",
        category_title="Путешествия",
        pages=1,
        pages_fetched=1,
        max_price=None,
        min_rating=0,
        found=len(books),
        filtered=0,
        elapsed=0.12,
        collected_at="2026-12-22T00:00:00+07:00",
    )
