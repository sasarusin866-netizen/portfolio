from __future__ import annotations

from collections.abc import Iterable
from decimal import Decimal

from .models import Book


def apply_filters(
    books: Iterable[Book], max_price: float | None = None, min_rating: int = 0
) -> tuple[list[Book], int]:
    """Вернуть подходящие книги и число отсеянных."""
    kept: list[Book] = []
    dropped = 0
    limit = Decimal(str(max_price)) if max_price is not None else None
    for book in books:
        if limit is not None:
            if book.price is None or book.price > limit:
                dropped += 1
                continue
        if (book.rating or 0) < min_rating:
            dropped += 1
            continue
        kept.append(book)
    return kept, dropped
