from __future__ import annotations

from .models import CatalogResult
from .scraper import PolkaScraper


def collect_books(
    category: str,
    pages: int,
    max_price: float | None = None,
    min_rating: int = 0,
) -> CatalogResult:
    """Общая точка сбора для CLI, демо и экспорта."""
    with PolkaScraper() as scraper:
        return scraper.scrape_category(category, pages, max_price, min_rating)
