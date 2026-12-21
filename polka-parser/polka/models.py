from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

SOURCE = "https://books.toscrape.com/"
SITE = "books.toscrape.com"


@dataclass(frozen=True)
class Category:
    slug: str
    path: str
    title: str


# Только проверенные категории с главной страницы сайта.
_CATEGORY_ROWS = [
    ("travel", "travel_2", "Путешествия"),
    ("mystery", "mystery_3", "Детективы"),
    ("historical-fiction", "historical-fiction_4", "Историческая проза"),
    ("classics", "classics_6", "Классика"),
    ("philosophy", "philosophy_7", "Философия"),
    ("romance", "romance_8", "Романы о любви"),
    ("fiction", "fiction_10", "Художественная литература"),
    ("poetry", "poetry_23", "Поэзия"),
    ("science", "science_22", "Наука"),
    ("young-adult", "young-adult_21", "Подростковая литература"),
]
CATEGORIES: dict[str, Category] = {
    slug: Category(slug, path, title) for slug, path, title in _CATEGORY_ROWS
}


@dataclass(frozen=True)
class Book:
    title: str
    price: Decimal | None
    rating: int | None
    availability: str | None
    url: str
    image_url: str | None
    category: str

    def as_dict(self) -> dict:
        return {
            "title": self.title,
            "price": float(self.price) if self.price is not None else None,
            "currency": "GBP",
            "rating": self.rating,
            "availability": self.availability,
            "url": self.url,
            "image_url": self.image_url,
            "category": self.category,
        }


@dataclass
class CatalogResult:
    books: list[Book]
    category: str
    category_title: str
    pages: int
    pages_fetched: int
    max_price: float | None
    min_rating: int
    found: int
    filtered: int
    elapsed: float
    collected_at: str
    source: str = SOURCE

    def as_dict(self) -> dict:
        return {
            "books": [book.as_dict() for book in self.books],
            "summary": {
                "category": self.category,
                "category_title": self.category_title,
                "pages": self.pages,
                "pages_fetched": self.pages_fetched,
                "max_price": self.max_price,
                "min_rating": self.min_rating,
                "found": self.found,
                "filtered": self.filtered,
                "returned": len(self.books),
                "elapsed_seconds": round(self.elapsed, 2),
                "collected_at": self.collected_at,
                "source": self.source,
            },
        }
