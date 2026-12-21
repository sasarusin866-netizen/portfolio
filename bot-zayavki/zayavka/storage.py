"""Хранилище заявок: SQLite для бота и память для тестов и веб-демо."""

from __future__ import annotations

import sqlite3
import threading
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path

from .models import ACTIVE_STATUSES, STATUS_CANCELLED, STATUS_LABELS, STATUS_NEW, Booking


class SlotTakenError(Exception):
    """Выбранное окно уже занято активной заявкой."""


class BookingNotFound(Exception):
    """Заявка с таким номером не найдена."""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _start(booking: Booking) -> int:
    hours, minutes = booking.time.split(":", 1)
    return int(hours) * 60 + int(minutes)


def _overlaps(candidate: Booking, existing: Booking) -> bool:
    if existing.date != candidate.date or existing.status not in ACTIVE_STATUSES:
        return False
    start = _start(candidate)
    other_start = _start(existing)
    return start < other_start + existing.duration_min and other_start < start + candidate.duration_min


def _assert_free(candidate: Booking, existing: list[Booking]) -> None:
    for other in existing:
        if _overlaps(candidate, other):
            raise SlotTakenError(f"Окно {candidate.date} {candidate.time} уже занято")


class MemoryStorage:
    """Потокобезопасное хранилище в памяти. Используется веб-демо и тестами."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._items: dict[int, Booking] = {}
        self._next_id = 1

    def add_booking(self, booking: Booking) -> Booking:
        with self._lock:
            candidate = replace(booking, id=None, status=STATUS_NEW)
            _assert_free(candidate, list(self._items.values()))
            stored = replace(candidate, id=self._next_id, created_at=candidate.created_at or _now_iso())
            self._items[stored.id] = stored
            self._next_id += 1
            return replace(stored)

    def get(self, booking_id: int) -> Booking | None:
        with self._lock:
            item = self._items.get(booking_id)
            return replace(item) if item else None

    def list_all(self) -> list[Booking]:
        with self._lock:
            return sorted((replace(item) for item in self._items.values()), key=lambda b: (b.date, b.time, b.id))

    def list_active(self) -> list[Booking]:
        return [booking for booking in self.list_all() if booking.status in ACTIVE_STATUSES]

    def list_for_user(self, user_id: int) -> list[Booking]:
        return [booking for booking in self.list_active() if booking.user_id == user_id]

    def set_status(self, booking_id: int, status: str) -> Booking:
        if status not in STATUS_LABELS:
            raise ValueError(f"Неизвестный статус: {status}")
        with self._lock:
            item = self._items.get(booking_id)
            if item is None:
                raise BookingNotFound(booking_id)
            item.status = status
            return replace(item)

    def delete_user_data(self, user_id: int) -> int:
        with self._lock:
            ids = [key for key, item in self._items.items() if item.user_id == user_id]
            for key in ids:
                del self._items[key]
            return len(ids)

    def close(self) -> None:
        return None


class SQLiteStorage:
    """Хранилище бота. Одно соединение под замком: бот обрабатывает обновления последовательно."""

    def __init__(self, path: str | Path) -> None:
        self.path = str(path)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(self.path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        if self.path != ":memory:":
            self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute(
            """
            CREATE TABLE IF NOT EXISTS bookings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                service_id TEXT NOT NULL,
                date TEXT NOT NULL,
                time TEXT NOT NULL,
                duration_min INTEGER NOT NULL,
                name TEXT NOT NULL,
                phone TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'new',
                created_at TEXT NOT NULL
            )
            """
        )
        self._conn.execute("CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings(user_id)")
        self._conn.execute("CREATE INDEX IF NOT EXISTS idx_bookings_date ON bookings(date)")
        self._conn.commit()

    @staticmethod
    def _row(row: sqlite3.Row) -> Booking:
        return Booking(**dict(row))

    def add_booking(self, booking: Booking) -> Booking:
        with self._lock:
            candidate = replace(booking, id=None, status=STATUS_NEW,
                                created_at=booking.created_at or _now_iso())
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                rows = self._conn.execute(
                    "SELECT * FROM bookings WHERE date = ? AND status IN ('new', 'confirmed')",
                    (candidate.date,),
                ).fetchall()
                _assert_free(candidate, [self._row(row) for row in rows])
                cursor = self._conn.execute(
                    """INSERT INTO bookings
                       (user_id, service_id, date, time, duration_min, name, phone, status, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        candidate.user_id, candidate.service_id, candidate.date, candidate.time,
                        candidate.duration_min, candidate.name, candidate.phone,
                        STATUS_NEW, candidate.created_at,
                    ),
                )
                self._conn.commit()
                return replace(candidate, id=int(cursor.lastrowid))
            except Exception:
                self._conn.rollback()
                raise

    def get(self, booking_id: int) -> Booking | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM bookings WHERE id = ?", (booking_id,)).fetchone()
            return self._row(row) if row else None

    def list_all(self) -> list[Booking]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM bookings ORDER BY date, time, id").fetchall()
            return [self._row(row) for row in rows]

    def list_active(self) -> list[Booking]:
        return [booking for booking in self.list_all() if booking.status in ACTIVE_STATUSES]

    def list_for_user(self, user_id: int) -> list[Booking]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM bookings WHERE user_id = ? AND status IN ('new', 'confirmed') ORDER BY date, time, id",
                (user_id,),
            ).fetchall()
            return [self._row(row) for row in rows]

    def set_status(self, booking_id: int, status: str) -> Booking:
        if status not in STATUS_LABELS:
            raise ValueError(f"Неизвестный статус: {status}")
        with self._lock:
            cursor = self._conn.execute("UPDATE bookings SET status = ? WHERE id = ?", (status, booking_id))
            self._conn.commit()
            if cursor.rowcount == 0:
                raise BookingNotFound(booking_id)
            row = self._conn.execute("SELECT * FROM bookings WHERE id = ?", (booking_id,)).fetchone()
            return self._row(row)

    def delete_user_data(self, user_id: int) -> int:
        with self._lock:
            cursor = self._conn.execute("DELETE FROM bookings WHERE user_id = ?", (user_id,))
            self._conn.commit()
            return int(cursor.rowcount)

    def close(self) -> None:
        with self._lock:
            self._conn.close()


__all__ = [
    "SlotTakenError",
    "BookingNotFound",
    "MemoryStorage",
    "SQLiteStorage",
    "STATUS_CANCELLED",
    "STATUS_NEW",
]
