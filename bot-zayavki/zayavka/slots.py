"""Расчёт свободных дат и окон. Чистые функции, без Telegram и БД."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Iterable
from zoneinfo import ZoneInfo

from .config import (
    BOOKING_DAYS_AHEAD,
    DATES_SHOWN,
    MIN_LEAD_MIN,
    SLOT_STEP_MIN,
    WORK_INTERVALS,
    WORKDAYS,
)
from .models import ACTIVE_STATUSES

WEEKDAYS_SHORT = ("пн", "вт", "ср", "чт", "пт", "сб", "вс")


def local_now(timezone: str) -> datetime:
    """Текущее время в часовом поясе мастерской."""
    return datetime.now(ZoneInfo(timezone))


def day_label(day: date) -> str:
    return f"{WEEKDAYS_SHORT[day.weekday()]}, {day.strftime('%d.%m')}"


def _minutes(value: str) -> int:
    hours, minutes = value.split(":", 1)
    return int(hours) * 60 + int(minutes)


def _hhmm(total: int) -> str:
    return f"{total // 60:02d}:{total % 60:02d}"


def _taken(day_iso: str, bookings: Iterable) -> list[tuple[int, int]]:
    taken: list[tuple[int, int]] = []
    for booking in bookings:
        if booking.date != day_iso or booking.status not in ACTIVE_STATUSES:
            continue
        try:
            start = _minutes(booking.time)
        except (ValueError, AttributeError):
            continue
        taken.append((start, start + int(booking.duration_min)))
    return taken


def available_times(
    day: date,
    duration_min: int,
    bookings: Iterable,
    now: datetime,
) -> list[str]:
    """Свободные старты для услуги длительности duration_min.

    now должен быть в часовом поясе мастерской. Для сегодняшнего дня окна,
    которые начинаются раньше чем через MIN_LEAD_MIN минут, не предлагаются.
    """
    if duration_min <= 0:
        return []
    if day.weekday() not in WORKDAYS:
        return []
    taken = _taken(day.isoformat(), bookings)
    now_minutes = now.hour * 60 + now.minute
    slots: list[str] = []
    for window_start, window_end in WORK_INTERVALS:
        first = window_start.hour * 60 + window_start.minute
        last = window_end.hour * 60 + window_end.minute
        for start in range(first, last - duration_min + 1, SLOT_STEP_MIN):
            end = start + duration_min
            if day == now.date() and start < now_minutes + MIN_LEAD_MIN:
                continue
            if any(start < busy_end and busy_start < end for busy_start, busy_end in taken):
                continue
            slots.append(_hhmm(start))
    return slots


def available_dates(
    now: datetime,
    duration_min: int,
    bookings: Iterable,
    *,
    days_ahead: int = BOOKING_DAYS_AHEAD,
    limit: int = DATES_SHOWN,
) -> list[date]:
    """Ближайшие рабочие дни, в которых есть хотя бы одно свободное окно."""
    if limit <= 0:
        return []
    bookings = list(bookings)
    result: list[date] = []
    day = now.date()
    for _ in range(max(days_ahead, 0) + 1):
        if day.weekday() in WORKDAYS and available_times(day, duration_min, bookings, now):
            result.append(day)
            if len(result) >= limit:
                break
        day += timedelta(days=1)
    return result


def parse_day(value: str) -> date | None:
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        return None
