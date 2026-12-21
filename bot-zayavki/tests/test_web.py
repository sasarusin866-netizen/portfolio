from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from zayavka.demo import MAX_SESSIONS, SessionBook, create_app

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "zayavka" / "web"


@pytest.fixture
def client() -> TestClient:
    return TestClient(create_app())


def start(client: TestClient) -> dict:
    response = client.post("/api/start")
    assert response.status_code == 200
    payload = response.json()
    assert payload["sid"] and len(payload["sid"]) >= 8
    assert payload["messages"] and payload["journal"] == []
    assert payload["counts"] == {"new": 0, "confirmed": 0, "cancelled": 0}
    return payload


def pick(response, prefix: str) -> str:
    for message in response.json()["messages"]:
        for row in message["buttons"]:
            for button in row:
                if button["data"].startswith(prefix):
                    return button["data"]
    raise AssertionError(f"Нет кнопки с data, начинающимся на {prefix}")


def callback(client: TestClient, sid: str, data: str):
    response = client.post("/api/callback", json={"sid": sid, "data": data})
    assert response.status_code == 200, response.text
    return response


def message(client: TestClient, sid: str, text: str):
    response = client.post("/api/message", json={"sid": sid, "text": text})
    assert response.status_code == 200, response.text
    return response


def book(client: TestClient, payload: dict, *, name="Анна Петрова", phone="8 913 123-45-67",
         service="diagnostics") -> tuple[dict, dict]:
    """Проходит диалог до создания заявки. Возвращает ответ confirm и выбранные поля."""
    sid = payload["sid"]
    response = callback(client, sid, f"svc:{service}")
    date_data = pick(response, "date:")
    response = callback(client, sid, date_data)
    time_data = pick(response, "time:")
    response = callback(client, sid, time_data)
    message(client, sid, name)
    response = message(client, sid, phone)
    assert "confirm" in [b["data"] for m in response.json()["messages"] for row in m["buttons"] for b in row]
    response = callback(client, sid, "confirm")
    chosen = {"date": date_data.split(":", 1)[1], "time": time_data.split(":", 1)[1]}
    return response.json(), chosen


def test_index_legal_pages_and_health(client: TestClient) -> None:
    index = client.get("/")
    assert index.status_code == 200
    assert "text/html" in index.headers["content-type"]
    html = index.text
    for marker in ('id="chat-log"', 'id="journal-list"', 'id="chat-form"', 'id="chat-error"',
                   'id="new-dialog"', 'id="journal-counts"', "skeleton", "/static/styles.css",
                   "/static/app.js", "/legal/offer", "/legal/privacy"):
        assert marker in html, marker
    assert 'aria-live' in html and 'role="log"' in html

    offer = client.get("/legal/offer")
    assert offer.status_code == 200
    assert "Условия использования" in offer.text
    assert "как есть" in offer.text and "MIT" in offer.text
    assert "/legal/privacy" in offer.text
    privacy = client.get("/legal/privacy")
    assert privacy.status_code == 200
    assert "Политика конфиденциальности" in privacy.text
    assert "/forget" in privacy.text and "SQLite" in privacy.text
    assert client.get("/health").json() == {"status": "ok"}


def test_static_assets_are_served(client: TestClient) -> None:
    css = client.get("/static/styles.css")
    assert css.status_code == 200 and "--paper: #F2EADB" in css.text
    js = client.get("/static/app.js")
    assert js.status_code == 200 and "/api/start" in js.text
    fonts_css = client.get("/static/fonts/fonts.css")
    assert fonts_css.status_code == 200 and "@font-face" in fonts_css.text
    font = client.get("/static/fonts/PTSans-400-cyr.woff2")
    assert font.status_code == 200 and len(font.content) > 1000


def test_web_messages_and_pages_have_no_long_dash(client: TestClient) -> None:
    pages = [client.get("/").text, client.get("/legal/offer").text, client.get("/legal/privacy").text]
    for name in ("styles.css", "app.js", "index.html", "legal/offer.html", "legal/privacy.html"):
        pages.append((WEB / name).read_text(encoding="utf-8"))
    for text in pages:
        assert "\u2014" not in text


def test_full_web_flow_and_admin_inbox(client: TestClient) -> None:
    payload = start(client)
    sid = payload["sid"]
    greeting = payload["messages"][0]["text"]
    assert "Тихий ключ" in greeting
    assert any(b["data"] == "svc:diagnostics" for m in payload["messages"] for row in m["buttons"] for b in row)

    created, chosen = book(client, payload)
    assert "Заявка №1 создана." in created["messages"][0]["text"]
    assert created["counts"] == {"new": 1, "confirmed": 0, "cancelled": 0}
    assert len(created["journal"]) == 1
    entry = created["journal"][0]
    assert entry["id"] == 1
    assert entry["status"] == "new" and entry["status_label"] == "новая"
    assert entry["service"] == "Диагностика" and entry["duration"] == 30
    assert entry["name"] == "Анна Петрова" and entry["phone"] == "+79131234567"
    assert entry["date"] == chosen["date"] and entry["time"] == chosen["time"]
    assert "," in entry["day"] and "." in entry["day"]

    # До действия мастера очередь входящих пуста
    empty_poll = client.get("/api/journal", params={"sid": sid})
    assert empty_poll.status_code == 200
    assert empty_poll.json()["inbox"] == []
    assert len(empty_poll.json()["journal"]) == 1

    confirmed = client.post("/api/admin", json={"sid": sid, "data": "adm:confirm:1"})
    assert confirmed.status_code == 200
    body = confirmed.json()
    assert body["journal"][0]["status"] == "confirmed"
    assert body["counts"] == {"new": 0, "confirmed": 1, "cancelled": 0}
    assert "messages" not in body  # ответы мастера не показываются клиентскому чату

    polled = client.get("/api/journal", params={"sid": sid}).json()
    assert len(polled["inbox"]) == 1
    notice = polled["inbox"][0]
    assert "Мастер подтвердил вашу запись №1." in notice["text"]
    assert any(b["data"] == "my" for row in notice["buttons"] for b in row)
    assert polled["journal"][0]["status"] == "confirmed"
    # Входящее отдаётся один раз
    second = client.get("/api/journal", params={"sid": sid}).json()
    assert second["inbox"] == []
    assert len(second["journal"]) == 1

    cancelled = client.post("/api/admin", json={"sid": sid, "data": "adm:cancel:1"})
    assert cancelled.status_code == 200
    assert cancelled.json()["journal"][0]["status"] == "cancelled"
    assert cancelled.json()["counts"] == {"new": 0, "confirmed": 0, "cancelled": 1}
    polled = client.get("/api/journal", params={"sid": sid}).json()
    assert len(polled["inbox"]) == 1
    assert "Мастер отменил запись №1" in polled["inbox"][0]["text"]
    assert "status_label" in polled["journal"][0]


def test_client_cannot_call_admin_actions(client: TestClient) -> None:
    payload = start(client)
    sid = payload["sid"]
    response = callback(client, sid, "adm:list")
    data = response.json()
    assert "только мастеру" in data["messages"][0]["text"]
    assert "journal" in data and data["journal"] == []
    assert data["counts"] == {"new": 0, "confirmed": 0, "cancelled": 0}
    # Публичный админ-эндпоинт не принимает клиентские действия
    bad = client.post("/api/admin", json={"sid": sid, "data": "svc:diagnostics"})
    assert bad.status_code == 400
    assert "detail" in bad.json()
    # Этот запрос не должен был создать черновик
    assert "Я не понял сообщение" in message(client, sid, "Анна").json()["messages"][0]["text"]


def test_web_validation_unknown_session_and_empty_text(client: TestClient) -> None:
    payload = start(client)
    sid = payload["sid"]
    blank = client.post("/api/message", json={"sid": sid, "text": "   "})
    assert blank.status_code == 400
    assert "Пустое сообщение" in blank.json()["detail"]
    too_long = client.post("/api/message", json={"sid": sid, "text": "а" * 1001})
    assert too_long.status_code == 422
    unknown = client.post("/api/message", json={"sid": "no-such-session", "text": "Привет"})
    assert unknown.status_code == 404
    assert "Сессия не найдена" in unknown.json()["detail"]
    assert client.get("/api/journal", params={"sid": "no-such-session"}).status_code == 404
    assert client.post("/api/callback", json={"sid": "no-such-session", "data": "my"}).status_code == 404
    no_sid = client.get("/api/journal")
    assert no_sid.status_code == 422


def test_web_blank_text_does_not_break_dialog(client: TestClient) -> None:
    payload = start(client)
    sid = payload["sid"]
    response = callback(client, sid, "svc:diagnostics")
    response = callback(client, sid, pick(response, "date:"))
    response = callback(client, sid, pick(response, "time:"))
    assert "Как к вам обращаться" in response.json()["messages"][0]["text"]
    assert client.post("/api/message", json={"sid": sid, "text": "  "}).status_code == 400
    response = message(client, sid, "Анна")
    assert "Теперь оставьте телефон" in response.json()["messages"][0]["text"]
    assert response.json()["journal"] == []


def test_web_sessions_are_isolated(client: TestClient) -> None:
    first = start(client)
    second = start(client)
    assert first["sid"] != second["sid"]
    created, _ = book(client, first)
    assert created["counts"]["new"] == 1

    untouched = client.get("/api/journal", params={"sid": second["sid"]}).json()
    assert untouched["journal"] == [] and untouched["inbox"] == []
    assert untouched["counts"] == {"new": 0, "confirmed": 0, "cancelled": 0}

    # Вторая сессия может занять то же время: хранилища независимы
    created_second, _ = book(client, second, name="Борис", phone="+79130000002")
    assert created_second["counts"]["new"] == 1
    assert created_second["journal"][0]["id"] == 1
    first_now = client.get("/api/journal", params={"sid": first["sid"]}).json()
    assert len(first_now["journal"]) == 1 and first_now["journal"][0]["name"] == "Анна Петрова"


def test_web_dialog_keeps_text_between_steps_and_my_button(client: TestClient) -> None:
    payload = start(client)
    sid = payload["sid"]
    response = callback(client, sid, "svc:strap")
    text = response.json()["messages"][0]["text"]
    assert "Замена ремешка · 20 мин" in text
    response = callback(client, sid, pick(response, "date:"))
    response = callback(client, sid, pick(response, "time:"))
    assert "Вы выбрали" in response.json()["messages"][0]["text"]
    response = message(client, sid, "Анна")
    assert "Спасибо, Анна" in response.json()["messages"][0]["text"]
    # Случайный текст на шаге телефона возвращает подсказку и не теряет имя
    bad = message(client, sid, "не номер")
    assert "Не получается разобрать номер" in bad.json()["messages"][0]["text"]
    response = message(client, sid, "+7 913 123-45-67")
    text = response.json()["messages"][0]["text"]
    assert "Имя: Анна" in text and "Телефон: +79131234567" in text
    assert "Замена ремешка" in text
    my = callback(client, sid, "my")
    assert "У вас пока нет активных записей." in my.json()["messages"][0]["text"]


def test_web_journal_puts_cancelled_last(client: TestClient) -> None:
    payload = start(client)
    sid = payload["sid"]
    first, _ = book(client, payload, name="Анна")
    assert first["counts"]["new"] == 1
    # Вторая заявка: диалог заново показывает только свободные окна
    callback(client, sid, "start")
    response = callback(client, sid, "svc:diagnostics")
    response = callback(client, sid, pick(response, "date:"))
    response = callback(client, sid, pick(response, "time:"))
    assert "Как к вам обращаться" in response.json()["messages"][0]["text"]
    message(client, sid, "Борис")
    message(client, sid, "+79130000002")
    response = callback(client, sid, "confirm")
    entries = response.json()["journal"]
    assert len(entries) == 2
    assert entries[0]["name"] == "Анна" and entries[1]["name"] == "Борис"
    ids = [entry["id"] for entry in entries]
    admin_cancel = client.post("/api/admin", json={"sid": sid, "data": f"adm:cancel:{ids[0]}"})
    assert admin_cancel.status_code == 200
    journal = admin_cancel.json()["journal"]
    assert journal[-1]["status"] == "cancelled"
    assert all(entry["status"] != "cancelled" for entry in journal[:-1])


def test_session_book_evicts_oldest_and_raises_404() -> None:
    book_ = SessionBook(limit=2)
    first = book_.create()
    second = book_.create()
    assert book_.get(first.sid) is first
    third = book_.create()
    assert book_.get(second.sid) is second
    assert book_.get(third.sid) is third
    with pytest.raises(HTTPException) as error:
        book_.get(first.sid)
    assert error.value.status_code == 404
    assert MAX_SESSIONS == 100


def test_demo_session_journal_fields_and_inbox_non_destructive_to_state(client: TestClient) -> None:
    payload = start(client)
    sid = payload["sid"]
    created, chosen = book(client, payload)
    entry = created["journal"][0]
    expected_keys = {"id", "service", "date", "day", "time", "duration", "name", "phone",
                     "status", "status_label"}
    assert set(entry) == expected_keys
    assert entry["date"] == chosen["date"] and entry["time"] == chosen["time"]
    polled = client.get("/api/journal", params={"sid": sid}).json()
    assert set(polled) == {"inbox", "journal", "counts"}
    assert polled["journal"] == created["journal"]
