from __future__ import annotations

from decimal import Decimal

import pytest

from polka.filters import apply_filters
from polka.models import Book
from polka.scraper import parse_catalog_page

from conftest import TRAVEL_URL


@pytest.mark.parametrize(
    ("max_price", "min_rating", "kept", "dropped"),
    [(None, 0, 11, 0), (40, 0, 6, 5), (40, 4, 1, 10), (None, 4, 3, 8), (0, 0, 0, 11)],
)
def test_filters_on_real_fixture(travel_html, max_price, min_rating, kept, dropped):
    books, _ = parse_catalog_page(travel_html, TRAVEL_URL, "Путешествия")
    result, removed = apply_filters(books, max_price, min_rating)
    assert len(result) == kept
    assert removed == dropped
    if max_price is not None:
        assert all(book.price <= Decimal(str(max_price)) for book in result)
    assert all((book.rating or 0) >= min_rating for book in result)


def test_boundary_price_is_included():
    book = Book("На границе", Decimal("40.00"), 5, "In stock", "https://books.toscrape.com/a", None, "Тест")
    assert apply_filters([book], 40, 0) == ([book], 0)
    assert apply_filters([book], 39.99, 0) == ([], 1)


def test_missing_price_and_rating_are_conservative():
    book = Book("Без данных", None, None, None, "https://books.toscrape.com/x", None, "Тест")
    assert apply_filters([book], None, 0) == ([book], 0)
    assert apply_filters([book], None, 1) == ([], 1)
    assert apply_filters([book], 100, 0) == ([], 1)
