from __future__ import annotations

from decimal import Decimal

import httpx
import pytest
from bs4 import BeautifulSoup

from polka.scraper import (
    PolkaScraper,
    parse_book_card,
    parse_catalog_page,
    parse_price,
    parse_rating,
)

from conftest import FICTION_URL, TRAVEL_URL


def test_travel_fixture_parses_all_fields(travel_html):
    books, next_url = parse_catalog_page(travel_html, TRAVEL_URL, "Путешествия")
    assert len(books) == 11
    assert next_url is None
    first = books[0]
    assert first.title == "It's Only the Himalayas"
    assert first.price == Decimal("45.17")
    assert first.rating == 2
    assert first.availability == "In stock"
    assert first.url == "https://books.toscrape.com/catalogue/its-only-the-himalayas_981/index.html"
    assert first.image_url.startswith("https://books.toscrape.com/media/cache/")
    assert first.category == "Путешествия"
    assert all(book.url.startswith("https://books.toscrape.com/catalogue/") for book in books)
    assert all(book.rating in range(1, 6) for book in books)


@pytest.mark.parametrize(
    ("word", "number"), [("One", 1), ("Two", 2), ("Three", 3), ("Four", 4), ("Five", 5)]
)
def test_rating_words(word, number):
    tag = BeautifulSoup(f'<p class="star-rating {word}">', "html.parser").find("p")
    assert parse_rating(tag) == number


def test_rating_missing_or_unknown_is_none():
    soup = BeautifulSoup('<p class="star-rating Unknown"></p><p></p>', "html.parser")
    paragraphs = soup.find_all("p")
    assert parse_rating(paragraphs[0]) is None
    assert parse_rating(paragraphs[1]) is None
    assert parse_rating(None) is None


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("£51.77", Decimal("51.77")),
        ("£1,234.56", Decimal("1234.56")),
        ("  £0.99 ", Decimal("0.99")),
        ("", None),
        ("нет цены", None),
        (None, None),
    ],
)
def test_parse_price(text, expected):
    assert parse_price(text) == expected


def test_missing_fields_do_not_break_card():
    html = """
    <article class="product_pod"><h3><a href="/catalogue/book_1/index.html">Книга без цены</a></h3></article>
    <article class="product_pod"><h3><a href="/catalogue/book_2/index.html" title="Только ссылка"></a></h3></article>
    <article class="product_pod"><h3>Нет ссылки</h3></article>
    <article class="product_pod"></article>
    """
    books, next_url = parse_catalog_page(html, "https://books.toscrape.com/catalogue/page.html", "Тест")
    assert next_url is None
    assert len(books) == 2
    assert books[0].price is None
    assert books[0].rating is None
    assert books[0].availability is None
    assert books[0].image_url is None
    assert books[0].url == "https://books.toscrape.com/catalogue/book_1/index.html"
    assert books[1].title == "Только ссылка"


def test_product_url_without_title_attr_uses_text():
    soup = BeautifulSoup(
        '<article class="product_pod"><h3><a href="x_1/index.html">Название из текста</a></h3></article>',
        "html.parser",
    )
    book = parse_book_card(
        soup.find("article"), "https://books.toscrape.com/catalogue/a/index.html", "Тест"
    )
    assert book.title == "Название из текста"
    assert book.url == "https://books.toscrape.com/catalogue/a/x_1/index.html"


def test_fixture_pagination_links(fiction_p1_html, fiction_p2_html, travel_html):
    _, next_first = parse_catalog_page(fiction_p1_html, FICTION_URL, "Художественная литература")
    assert next_first == FICTION_URL.removesuffix("index.html") + "page-2.html"
    books, next_second = parse_catalog_page(fiction_p2_html, next_first, "Художественная литература")
    assert len(books) == 20
    assert next_second.endswith("/page-3.html")
    _, next_travel = parse_catalog_page(travel_html, TRAVEL_URL, "Путешествия")
    assert next_travel is None


def _page(title: str, href: str, next_href: str | None = None) -> str:
    nxt = f'<li class="next"><a href="{next_href}">next</a></li>' if next_href else ""
    return (
        '<html><body><article class="product_pod"><h3><a href="'
        + href
        + '" title="'
        + title
        + '"></a></h3><p class="price_color">£12.50</p>'
        '<p class="star-rating Four"></p><p class="instock availability">In stock</p></article>'
        + nxt
        + "</body></html>"
    )


class FakeClient:
    def __init__(self, answers):
        self.answers = list(answers)
        self.urls: list[str] = []

    def get(self, url):
        self.urls.append(url)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return httpx.Response(answer[0], text=answer[1], request=httpx.Request("GET", url))


def test_deduplication_by_url_across_pages():
    base = "https://books.toscrape.com/catalogue/category/books/travel_2/"
    first = _page("Первая версия", "book_1/index.html", "page-2.html")
    second = _page("Вторая версия", "book_1/index.html") + _page("Другая книга", "book_2/index.html")
    client = FakeClient([(200, first), (200, second)])
    pauses: list[float] = []
    scraper = PolkaScraper(client=client, sleep=pauses.append, page_delay=0.3)
    result = scraper.scrape_category("travel", pages=3)
    assert result.pages_fetched == 2
    assert result.found == 2
    assert [book.title for book in result.books] == ["Первая версия", "Другая книга"]
    assert pauses == [0.3]
    assert client.urls[0] == base + "index.html"
    assert client.urls[1] == base + "page-2.html"


def test_pagination_stops_when_no_next_link():
    client = FakeClient([(200, _page("Одна", "book_1/index.html"))])
    pauses: list[float] = []
    scraper = PolkaScraper(client=client, sleep=pauses.append)
    result = scraper.scrape_category("travel", pages=5)
    assert result.pages_fetched == 1
    assert len(client.urls) == 1
    assert pauses == []


def test_unknown_category_rejected_before_network():
    client = FakeClient([])
    scraper = PolkaScraper(client=client)
    with pytest.raises(ValueError):
        scraper.scrape_category("https://example.org/", pages=1)
    assert client.urls == []
