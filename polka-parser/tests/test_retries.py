from __future__ import annotations

import httpx
import pytest

from polka.scraper import PolkaScraper, ScrapeError, USER_AGENT


class FakeClient:
    def __init__(self, answers):
        self.answers = list(answers)
        self.urls: list[str] = []

    def get(self, url):
        self.urls.append(url)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        status, text = answer
        return httpx.Response(status, text=text, request=httpx.Request("GET", url))


GOOD = (
    '<html><body><article class="product_pod"><h3><a href="book_1/index.html" title="Книга"></a></h3>'
    '<p class="price_color">£10.20</p><p class="star-rating Three"></p>'
    '<p class="instock availability">In stock</p></article></body></html>'
)


def test_user_agent_is_clear():
    assert "PolkaCatalogDemo" in USER_AGENT
    assert "educational" in USER_AGENT


def test_retry_on_5xx_then_success():
    client = FakeClient([(500, "error"), (503, "error"), (200, GOOD)])
    pauses: list[float] = []
    scraper = PolkaScraper(client=client, sleep=pauses.append, backoff=0.8, retries=3)
    result = scraper.scrape_category("travel", pages=1)
    assert result.pages_fetched == 1
    assert len(result.books) == 1
    assert len(client.urls) == 3
    assert pauses == [0.8, 1.6]


def test_retry_on_429_exhausts_three_retries():
    client = FakeClient([(429, "slow down")] * 4)
    pauses: list[float] = []
    scraper = PolkaScraper(client=client, sleep=pauses.append, backoff=0.8, retries=3)
    with pytest.raises(ScrapeError) as error:
        scraper.scrape_category("travel", pages=1)
    assert "429" in str(error.value)
    assert len(client.urls) == 4
    assert pauses == [0.8, 1.6, 3.2]


def test_retry_on_network_error():
    request = httpx.Request("GET", "https://books.toscrape.com/")
    client = FakeClient([httpx.ConnectError("connection refused", request=request), (200, GOOD)])
    pauses: list[float] = []
    scraper = PolkaScraper(client=client, sleep=pauses.append, retries=3)
    result = scraper.scrape_category("travel", pages=1)
    assert len(result.books) == 1
    assert pauses == [0.8]


def test_retries_exhausted_on_network_errors():
    request = httpx.Request("GET", "https://books.toscrape.com/")
    client = FakeClient([httpx.ReadTimeout("timeout", request=request)] * 4)
    pauses: list[float] = []
    scraper = PolkaScraper(client=client, sleep=pauses.append, retries=3)
    with pytest.raises(ScrapeError) as error:
        scraper.scrape_category("travel", pages=1)
    assert "ReadTimeout" in str(error.value)
    assert len(pauses) == 3


def test_404_is_not_retried():
    client = FakeClient([(404, "not found"), (200, GOOD)])
    pauses: list[float] = []
    scraper = PolkaScraper(client=client, sleep=pauses.append, retries=3)
    with pytest.raises(ScrapeError) as error:
        scraper.scrape_category("travel", pages=1)
    assert "404" in str(error.value)
    assert len(client.urls) == 1
    assert pauses == []
