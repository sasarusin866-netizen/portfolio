from __future__ import annotations

import math

from .models import CATEGORIES

MAX_PAGES = 50
DEMO_MAX_PAGES = 5


class ValidationError(ValueError):
    """Понятная ошибка входных параметров."""


def validate_params(
    category: object,
    pages: object,
    max_price: object = None,
    min_rating: object = 0,
    *,
    max_pages: int = MAX_PAGES,
) -> tuple[str, int, float | None, int]:
    if not isinstance(category, str) or category not in CATEGORIES:
        raise ValidationError("Неизвестная категория. Выберите её из списка.")
    if isinstance(pages, bool) or not isinstance(pages, int):
        raise ValidationError("Число страниц должно быть целым числом.")
    if not 1 <= pages <= max_pages:
        raise ValidationError(f"Число страниц: от 1 до {max_pages}.")
    if isinstance(min_rating, bool) or not isinstance(min_rating, int):
        raise ValidationError("Минимальный рейтинг должен быть целым числом.")
    if not 0 <= min_rating <= 5:
        raise ValidationError("Минимальный рейтинг: от 0 до 5.")
    if max_price is not None:
        if isinstance(max_price, bool) or not isinstance(max_price, (int, float)):
            raise ValidationError("Максимальная цена должна быть числом.")
        max_price = float(max_price)
        if not math.isfinite(max_price) or max_price < 0:
            raise ValidationError("Максимальная цена: число не меньше 0.")
    else:
        max_price = None
    return category, pages, max_price, min_rating
