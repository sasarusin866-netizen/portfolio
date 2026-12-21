"""Модели данных и словари статусов."""

from __future__ import annotations

from dataclasses import dataclass

STATUS_NEW = "new"
STATUS_CONFIRMED = "confirmed"
STATUS_CANCELLED = "cancelled"

ACTIVE_STATUSES = (STATUS_NEW, STATUS_CONFIRMED)

STATUS_LABELS = {
    STATUS_NEW: "новая",
    STATUS_CONFIRMED: "подтверждена",
    STATUS_CANCELLED: "отменена",
}


@dataclass
class Booking:
    id: int | None
    user_id: int
    service_id: str
    date: str  # ISO, YYYY-MM-DD
    time: str  # HH:MM
    duration_min: int
    name: str
    phone: str
    status: str = STATUS_NEW
    created_at: str = ""
