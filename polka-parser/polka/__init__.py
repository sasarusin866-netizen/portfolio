"""Полка: каталог учебного магазина books.toscrape.com в Excel и CSV."""

from .models import CATEGORIES, SOURCE, Book, CatalogResult

__all__ = ["Book", "CatalogResult", "CATEGORIES", "SOURCE"]
__version__ = "1.0.0"
