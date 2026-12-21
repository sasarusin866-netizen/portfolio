from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

from zayavka.engine import Engine, Turn
from zayavka.models import Booking
from zayavka.storage import MemoryStorage

TZ = ZoneInfo("Asia/Novosibirsk")
NOW = datetime(2026, 3, 16, 9, 0, tzinfo=TZ)  # понедельник
DAY = "2026-03-16"
CLIENT_ID = 1
ADMIN_ID = 90


def make_engine(storage=None, admin_ids=(ADMIN_ID,), now_value=NOW) -> Engine:
    if storage is None:
        storage = MemoryStorage()
    return Engine(storage, admin_ids=admin_ids, now_fn=lambda: now_value)


def make_booking(
    storage,
    *,
    user_id=CLIENT_ID,
    service_id="diagnostics",
    date=DAY,
    time="10:00",
    duration_min=30,
    name="Гость",
    phone="+79130000000",
    status="new",
) -> Booking:
    booking = Booking(
        id=None,
        user_id=user_id,
        service_id=service_id,
        date=date,
        time=time,
        duration_min=duration_min,
        name=name,
        phone=phone,
    )
    saved = storage.add_booking(booking)
    if status != "new":
        saved = storage.set_status(saved.id, status)
    return saved


def texts(turn: Turn) -> str:
    return "\n".join(message.text for message in turn.messages)


def buttons(turn: Turn):
    return [button for message in turn.messages for row in message.buttons for button in row]


def button_data(turn: Turn) -> list[str]:
    return [button.data for button in buttons(turn)]


def notification_texts(turn: Turn, user_id=None) -> str:
    return "\n".join(
        notification.message.text
        for notification in turn.notifications
        if user_id is None or notification.user_id == user_id
    )
