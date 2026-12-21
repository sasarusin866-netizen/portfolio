"""Веб-песочница Telegram-бота: http://127.0.0.1:8020

Тот же Engine и те же тексты, что в Telegram. Хранилище у каждой сессии своё
и живёт в памяти процесса. Реальные Telegram-пользователи не затрагиваются.
"""

from __future__ import annotations

import os
import secrets
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .config import DEFAULT_TIMEZONE, DEFAULT_WORKSHOP, SERVICES
from .engine import Engine, Outgoing, Turn
from .models import STATUS_CANCELLED, STATUS_CONFIRMED, STATUS_LABELS, STATUS_NEW
from .slots import day_label, parse_day
from .storage import MemoryStorage

WEB_DIR = Path(__file__).resolve().parent / "web"
CLIENT_ID = 1
ADMIN_ID = 0
MAX_SESSIONS = 100


def _outgoing(message: Outgoing) -> dict:
    return {
        "text": message.text,
        "buttons": [[{"text": b.text, "data": b.data} for b in row] for row in message.buttons],
    }


@dataclass
class DemoSession:
    sid: str
    store: MemoryStorage = field(default_factory=MemoryStorage)
    engine: Engine = field(init=False)
    inbox: list[Outgoing] = field(default_factory=list)
    created_at: float = field(default_factory=time.monotonic)
    last_seen: float = field(default_factory=time.monotonic)
    lock: threading.RLock = field(default_factory=threading.RLock)

    def __post_init__(self) -> None:
        self.engine = Engine(
            self.store,
            admin_ids={ADMIN_ID},
            workshop=DEFAULT_WORKSHOP,
            timezone=DEFAULT_TIMEZONE,
        )

    def _collect(self, turn: Turn) -> list[dict]:
        for notification in turn.notifications:
            if notification.user_id == CLIENT_ID:
                self.inbox.append(notification.message)
        return [_outgoing(message) for message in turn.messages]

    def journal(self) -> list[dict]:
        bookings = self.store.list_all()
        bookings.sort(key=lambda b: (0 if b.status != STATUS_CANCELLED else 1, b.date, b.time, b.id))
        titles = {service.id: service.title for service in SERVICES}
        result = []
        for booking in bookings:
            day = parse_day(booking.date)
            result.append({
                "id": booking.id,
                "service": titles.get(booking.service_id, "Услуга"),
                "date": booking.date,
                "day": day_label(day) if day else booking.date,
                "time": booking.time,
                "duration": booking.duration_min,
                "name": booking.name,
                "phone": booking.phone,
                "status": booking.status,
                "status_label": STATUS_LABELS.get(booking.status, booking.status),
            })
        return result

    def state(self) -> dict:
        counts = {STATUS_NEW: 0, STATUS_CONFIRMED: 0, STATUS_CANCELLED: 0}
        for booking in self.store.list_all():
            if booking.status in counts:
                counts[booking.status] += 1
        return {"journal": self.journal(), "counts": counts}

    def start(self) -> dict:
        with self.lock:
            self.last_seen = time.monotonic()
            turn = self.engine.handle_text(CLIENT_ID, "/start")
            data = {"messages": self._collect(turn)}
            data.update(self.state())
            return data

    def message(self, text: str) -> dict:
        with self.lock:
            self.last_seen = time.monotonic()
            turn = self.engine.handle_text(CLIENT_ID, text)
            data = {"messages": self._collect(turn)}
            data.update(self.state())
            return data

    def callback(self, data: str) -> dict:
        with self.lock:
            self.last_seen = time.monotonic()
            turn = self.engine.handle_callback(CLIENT_ID, data)
            payload = {"messages": self._collect(turn)}
            payload.update(self.state())
            return payload

    def admin(self, data: str) -> dict:
        with self.lock:
            self.last_seen = time.monotonic()
            turn = self.engine.handle_callback(ADMIN_ID, data)
            self._collect(turn)
            payload: dict = {}
            payload.update(self.state())
            return payload

    def poll(self) -> dict:
        with self.lock:
            self.last_seen = time.monotonic()
            incoming = [_outgoing(message) for message in self.inbox]
            self.inbox.clear()
            payload = {"inbox": incoming}
            payload.update(self.state())
            return payload


class SessionBook:
    def __init__(self, limit: int = MAX_SESSIONS) -> None:
        self._sessions: dict[str, DemoSession] = {}
        self._lock = threading.RLock()
        self._limit = limit

    def create(self) -> DemoSession:
        with self._lock:
            if len(self._sessions) >= self._limit:
                oldest = min(self._sessions.values(), key=lambda s: s.last_seen)
                self._sessions.pop(oldest.sid, None)
            sid = secrets.token_urlsafe(12)
            session = DemoSession(sid)
            self._sessions[sid] = session
            return session

    def get(self, sid: str) -> DemoSession:
        with self._lock:
            session = self._sessions.get(sid)
        if session is None:
            raise HTTPException(status_code=404, detail="Сессия не найдена. Откройте новую или обновите страницу.")
        return session


class MessageIn(BaseModel):
    sid: str = Field(min_length=4, max_length=64)
    text: str = Field(max_length=1000)


class CallbackIn(BaseModel):
    sid: str = Field(min_length=4, max_length=64)
    data: str = Field(max_length=128)


class AdminIn(BaseModel):
    sid: str = Field(min_length=4, max_length=64)
    data: str = Field(max_length=128)


def create_app() -> FastAPI:
    app = FastAPI(title="Заявки: веб-песочница", docs_url=None, redoc_url=None)
    book = SessionBook()
    app.state.book = book

    if (WEB_DIR / "fonts").exists():
        app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")

    def page(name: str) -> FileResponse:
        return FileResponse(WEB_DIR / name, media_type="text/html; charset=utf-8")

    @app.get("/", include_in_schema=False)
    def index() -> FileResponse:
        return page("index.html")

    @app.get("/legal/offer", include_in_schema=False)
    def offer() -> FileResponse:
        return page("legal/offer.html")

    @app.get("/legal/privacy", include_in_schema=False)
    def privacy() -> FileResponse:
        return page("legal/privacy.html")

    @app.get("/health")
    def health() -> dict:
        return {"status": "ok"}

    @app.post("/api/start")
    def start() -> dict:
        session = book.create()
        payload = {"sid": session.sid}
        payload.update(session.start())
        return payload

    @app.post("/api/message")
    def message(body: MessageIn) -> dict:
        session = book.get(body.sid)
        text = body.text.strip()
        if not text:
            raise HTTPException(status_code=400, detail="Пустое сообщение. Напишите текст или нажмите кнопку.")
        return session.message(text)

    @app.post("/api/callback")
    def callback(body: CallbackIn) -> dict:
        session = book.get(body.sid)
        return session.callback(body.data.strip())

    @app.post("/api/admin")
    def admin(body: AdminIn) -> dict:
        session = book.get(body.sid)
        data = body.data.strip()
        if not data.startswith("adm:"):
            raise HTTPException(status_code=400, detail="Недоступное действие.")
        return session.admin(data)

    @app.get("/api/journal")
    def journal(sid: str) -> dict:
        session = book.get(sid)
        return session.poll()

    return app


app = create_app()


def main() -> None:
    host = os.getenv("HOST", "127.0.0.1")
    port = int(os.getenv("PORT", "8020"))
    print(f"Веб-песочница «Заявки»: http://{host}:{port}")
    print("Без токена, только локальные данные в памяти. Остановка: Ctrl+C.")
    uvicorn.run(app, host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
