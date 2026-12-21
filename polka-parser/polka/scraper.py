from __future__ import annotations

import re
import time
from collections.abc import Callable
from datetime import datetime
from decimal import Decimal, InvalidOperation
from urllib.parse import urljoin

import httpx
from bs4 import BeautifulSoup, Tag

from .filters import apply_filters
from .models import CATEGORIES, SOURCE, Book, CatalogResult, Category

BASE_URL = SOURCE
USER_AGENT = (
    "PolkaCatalogDemo/1.0 (educational portfolio parser; "
    "single requests, no bulk crawling; +https://books.toscrape.com/)"
)
TIMEOUT = 15.0
MAX_RETRIES = 3
BACKOFF = 0.8
PAGE_DELAY = 0.3

_RATINGS = {"One": 1, "Two": 2, "Three": 3, "Four": 4, "Five": 5}


class ScrapeError(RuntimeError):
    """Не удалось получить или разобрать страницу каталога."""


def parse_price(text: str | None) -> Decimal | None:
    if not text:
        return None
    match = re.search(r"\d[\d,]*(?:\.\d+)?", text)
    if not match:
        return None
    try:
        value = Decimal(match.group(0).replace(",", ""))
    except InvalidOperation:
        return None
    return value.quantize(Decimal("0.01"))


def parse_rating(tag: Tag | None) -> int | None:
    if tag is None:
        return None
    classes = tag.get("class") or []
    for name in classes:
        if name in _RATINGS:
            return _RATINGS[name]
    return None


def _text(parent: Tag | None) -> str | None:
    if parent is None:
        return None
    value = parent.get_text(" ", strip=True)
    return value or None


def _absolute(base: str, link: str | None) -> str | None:
    if not link or not link.strip():
        return None
    return urljoin(base, link.strip())


def parse_book_card(
    article: Tag, page_url: str, category_title: str
) -> Book | None:
    """Разобрать карточку. Без ссылки на товар карточка не сохраняется."""
    heading = article.select_one("h3")
    link_tag = heading.select_one("a[href]") if heading else None
    url = _absolute(page_url, link_tag.get("href") if link_tag else None)
    if url is None:
        return None
    title = ""
    if link_tag is not None:
        title = (link_tag.get("title") or link_tag.get_text(" ", strip=True) or "").strip()
    if not title:
        title = "Название не указано"
    image = article.select_one("img")
    image_url = _absolute(page_url, image.get("src") if image else None)
    price_tag = article.select_one("p.price_color")
    rating_tag = article.select_one("p.star-rating")
    stock_tag = article.select_one("p.instock.availability")
    return Book(
        title=title,
        price=parse_price(_text(price_tag)),
        rating=parse_rating(rating_tag),
        availability=_text(stock_tag),
        url=url,
        image_url=image_url,
        category=category_title,
    )


def parse_catalog_page(
    html: str, page_url: str, category_title: str
) -> tuple[list[Book], str | None]:
    soup = BeautifulSoup(html, "html.parser")
    books: list[Book] = []
    for article in soup.select("article.product_pod"):
        book = parse_book_card(article, page_url, category_title)
        if book is not None:
            books.append(book)
    next_link = soup.select_one("li.next a[href]")
    next_url = _absolute(page_url, next_link.get("href") if next_link else None)
    return books, next_url


def category_url(category: Category) -> str:
    return urljoin(BASE_URL, f"catalogue/category/books/{category.path}/index.html")


class PolkaScraper:
    """Вежливый скрапер: один источник, пауза, ограниченные повторы."""

    def __init__(
        self,
        client: httpx.Client | None = None,
        *,
        sleep: Callable[[float], None] = time.sleep,
        page_delay: float = PAGE_DELAY,
        retries: int = MAX_RETRIES,
        backoff: float = BACKOFF,
    ) -> None:
        self._owns_client = client is None
        self.client = client or httpx.Client(
            headers={"User-Agent": USER_AGENT},
            timeout=TIMEOUT,
            follow_redirects=True,
        )
        self._sleep = sleep
        self.page_delay = page_delay
        self.retries = retries
        self.backoff = backoff

    def close(self) -> None:
        if self._owns_client:
            self.client.close()

    def __enter__(self) -> PolkaScraper:
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.close()

    def _get(self, url: str) -> str:
        last_problem = "неизвестная ошибка"
        for attempt in range(self.retries + 1):
            try:
                response = self.client.get(url)
            except httpx.RequestError as exc:
                last_problem = type(exc).__name__
            else:
                if response.status_code < 400:
                    return response.text
                last_problem = f"HTTP {response.status_code}"
                if response.status_code != 429 and response.status_code < 500:
                    break
            if attempt < self.retries:
                self._sleep(self.backoff * (2**attempt))
        raise ScrapeError(
            f"Не удалось получить страницу каталога ({last_problem}). "
            "Повторите запрос позже."
        )

    def scrape_category(
        self,
        category_slug: str,
        pages: int = 5,
        max_price: float | None = None,
        min_rating: int = 0,
    ) -> CatalogResult:
        if category_slug not in CATEGORIES:
            raise ValueError("Неизвестная категория")
        if pages < 1:
            raise ValueError("Нужна хотя бы одна страница")
        category = CATEGORIES[category_slug]
        started = time.monotonic()
        collected_at = datetime.now().astimezone().isoformat(timespec="seconds")
        current_url: str | None = category_url(category)
        unique: dict[str, Book] = {}
        pages_fetched = 0
        for page_number in range(pages):
            if current_url is None:
                break
            html = self._get(current_url)
            books, next_url = parse_catalog_page(html, current_url, category.title)
            pages_fetched += 1
            for book in books:
                unique.setdefault(book.url, book)
            current_url = next_url
            if page_number + 1 < pages and current_url is not None:
                self._sleep(self.page_delay)
        all_books = list(unique.values())
        kept, dropped = apply_filters(all_books, max_price, min_rating)
        return CatalogResult(
            books=kept,
            category=category.slug,
            category_title=category.title,
            pages=pages,
            pages_fetched=pages_fetched,
            max_price=max_price,
            min_rating=min_rating,
            found=len(all_books),
            filtered=dropped,
            elapsed=time.monotonic() - started,
            collected_at=collected_at,
        )
