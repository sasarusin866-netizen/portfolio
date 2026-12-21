from __future__ import annotations

import os
from decimal import Decimal

import pytest

from polka.scraper import PolkaScraper

pytestmark = pytest.mark.skipif(
    os.environ.get("RUN_NETWORK_TESTS") != "1",
    reason="Сетевой smoke-тест запускается только с RUN_NETWORK_TESTS=1",
)


def test_real_travel_page_and_next_page():
    with PolkaScraper(page_delay=0.3) as scraper:
        result = scraper.scrape_category("travel", pages=2, max_price=None, min_rating=0)
    assert result.pages_fetched >= 1
    assert result.found >= 1
    assert len(result.books) == result.found
    first = result.books[0]
    assert first.url.startswith("https://books.toscrape.com/catalogue/")
    assert first.price is not None and first.price > Decimal("0")
    assert first.rating in range(1, 6)
    assert first.availability == "In stock"
