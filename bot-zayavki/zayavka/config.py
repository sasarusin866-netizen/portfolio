"""Настройки демо и пример конфигурации мастерской."""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import time

from dotenv import load_dotenv


@dataclass(frozen=True)
class Service:
    id: str
    title: str
    duration_min: int
    note: str = ""


SERVICES: tuple[Service, ...] = (
    Service("diagnostics", "Диагностика", 30, "Осмотр и поиск причины"),
    Service("strap", "Замена ремешка", 20, "Подберём и установим"),
    Service("cleaning", "Чистка механизма", 60, "Разборка, чистка, смазка"),
)

# Рабочие интервалы мастерской. Обед с 13:00 до 14:00.
WORK_INTERVALS: tuple[tuple[time, time], ...] = (
    (time(10, 0), time(13, 0)),
    (time(14, 0), time(18, 0)),
)
SLOT_STEP_MIN = 30
MIN_LEAD_MIN = 30
WORKDAYS = (0, 1, 2, 3, 4, 5)  # понедельник - суббота
BOOKING_DAYS_AHEAD = 13
DATES_SHOWN = 5

DEFAULT_WORKSHOP = "Мастерская «Тихий ключ»"
DEFAULT_TIMEZONE = "Asia/Novosibirsk"


@dataclass(frozen=True)
class Settings:
    bot_token: str
    admin_ids: tuple[int, ...]
    db_path: str
    timezone: str
    workshop: str


def load_settings() -> Settings:
    """Читает окружение. Токен и ID админов никогда не печатаются."""
    load_dotenv()
    raw_admins = os.getenv("ADMIN_IDS", "").replace(" ", "")
    admin_ids: list[int] = []
    for chunk in filter(None, raw_admins.split(",")):
        if not chunk.lstrip("-").isdigit():
            raise ValueError("ADMIN_IDS: ожидаются числовые ID через запятую")
        admin_ids.append(int(chunk))
    return Settings(
        bot_token=os.getenv("BOT_TOKEN", "").strip(),
        admin_ids=tuple(admin_ids),
        db_path=os.getenv("DB_PATH", "data/zayavki.sqlite3"),
        timezone=os.getenv("TIMEZONE", DEFAULT_TIMEZONE),
        workshop=os.getenv("WORKSHOP", DEFAULT_WORKSHOP),
    )
