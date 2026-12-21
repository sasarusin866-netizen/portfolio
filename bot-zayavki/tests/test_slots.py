from __future__ import annotations

from datetime import date, datetime, timedelta

from support import DAY, NOW, TZ, make_booking
from zayavka.models import Booking
from zayavka.slots import available_dates, available_times, day_label, parse_day
from zayavka.storage import MemoryStorage


def test_full_day_has_expected_windows() -> None:
    slots = available_times(date(2026, 3, 16), 30, [], NOW)
    assert len(slots) == 14
    assert slots[0] == "10:00"
    assert slots[-1] == "17:30"
    assert "12:30" in slots
    assert "13:00" not in slots and "13:30" not in slots
    assert "14:00" in slots


def test_duration_changes_last_start() -> None:
    short = available_times(date(2026, 3, 16), 20, [], NOW)
    long = available_times(date(2026, 3, 16), 60, [], NOW)
    assert short == available_times(date(2026, 3, 16), 30, [], NOW)
    assert len(long) == 12
    assert long[-1] == "17:00"
    assert "12:00" in long and "12:30" not in long
    assert "17:30" not in long


def test_booking_blocks_overlapping_starts_only() -> None:
    storage = MemoryStorage()
    make_booking(storage, time="10:30", duration_min=30)
    for_minute = available_times(date(2026, 3, 16), 30, storage.list_active(), NOW)
    assert "10:00" in for_minute  # заканчивается ровно к началу чужой заявки
    assert "10:30" not in for_minute
    assert "11:00" in for_minute
    for_hour = available_times(date(2026, 3, 16), 60, storage.list_active(), NOW)
    assert "10:00" not in for_hour
    assert "10:30" not in for_hour
    assert "11:00" in for_hour
    assert len(for_hour) == 10


def test_cancelled_booking_frees_window() -> None:
    storage = MemoryStorage()
    booked = make_booking(storage, time="10:00", duration_min=60)
    assert "10:00" not in available_times(date(2026, 3, 16), 30, storage.list_active(), NOW)
    storage.set_status(booked.id, "cancelled")
    assert "10:00" in available_times(date(2026, 3, 16), 30, storage.list_active(), NOW)


def test_booking_on_other_day_does_not_block() -> None:
    storage = MemoryStorage()
    make_booking(storage, date="2026-03-17", time="10:00", duration_min=60)
    assert "10:00" in available_times(date(2026, 3, 16), 30, storage.list_active(), NOW)


def test_minimum_lead_time_for_today() -> None:
    now = datetime(2026, 3, 16, 12, 50, tzinfo=TZ)
    slots = available_times(date(2026, 3, 16), 30, [], now)
    assert slots[0] == "14:00"
    assert "12:30" not in slots
    assert "13:00" not in slots


def test_no_windows_left_today_moves_to_next_day() -> None:
    now = datetime(2026, 3, 16, 17, 35, tzinfo=TZ)
    assert available_times(date(2026, 3, 16), 30, [], now) == []
    dates = available_dates(now, 30, [])
    assert dates[0] == date(2026, 3, 17)
    assert len(dates) == 5


def test_sunday_is_closed() -> None:
    sunday = date(2026, 3, 22)
    assert sunday.weekday() == 6
    assert available_times(sunday, 30, [], NOW) == []
    now = datetime(2026, 3, 21, 9, 0, tzinfo=TZ)  # суббота
    dates = available_dates(now, 30, [])
    assert dates == [
        date(2026, 3, 21),
        date(2026, 3, 23),
        date(2026, 3, 24),
        date(2026, 3, 25),
        date(2026, 3, 26),
    ]


def test_available_dates_skip_sunday_with_larger_limit() -> None:
    friday = datetime(2026, 3, 20, 9, 0, tzinfo=TZ)
    dates = available_dates(friday, 30, [], limit=7)
    assert date(2026, 3, 22) not in dates
    assert dates[:2] == [date(2026, 3, 20), date(2026, 3, 21)]
    assert dates[2] == date(2026, 3, 23)
    assert len(dates) == 7


def test_available_dates_skip_fully_booked_day() -> None:
    storage = MemoryStorage()
    make_booking(storage, time="10:00", duration_min=180)
    make_booking(storage, time="14:00", duration_min=240)
    assert available_times(date(2026, 3, 16), 30, storage.list_active(), NOW) == []
    dates = available_dates(NOW, 30, storage.list_active())
    assert date(2026, 3, 16) not in dates
    assert dates[0] == date(2026, 3, 17)


def test_available_dates_respects_limit_and_horizon() -> None:
    dates = available_dates(NOW, 30, [], limit=5, days_ahead=13)
    assert len(dates) == 5
    assert dates[-1] <= NOW.date() + timedelta(days=13)
    assert available_dates(NOW, 30, [], limit=0) == []
    assert available_dates(NOW, 30, [], days_ahead=0) == [date(2026, 3, 16)]


def test_zero_or_negative_duration_is_not_offered() -> None:
    assert available_times(date(2026, 3, 16), 0, [], NOW) == []
    assert available_times(date(2026, 3, 16), -30, [], NOW) == []
    assert available_dates(NOW, 0, []) == []


def test_bad_booking_time_is_ignored_by_slots() -> None:
    bad = Booking(id=1, user_id=2, service_id="diagnostics", date="2026-03-16", time="oops",
                  duration_min=30, name="Тест", phone="+79130000000")
    assert "10:00" in available_times(date(2026, 3, 16), 30, [bad], NOW)


def test_day_label_and_parse_day() -> None:
    assert day_label(date(2026, 3, 16)) == "пн, 16.03"
    assert day_label(date(2026, 1, 4)) == "вс, 04.01"
    assert parse_day(DAY) == date(2026, 3, 16)
    assert parse_day("2026-02-30") is None
    assert parse_day("16.03.2026") is None
    assert parse_day("") is None
    assert parse_day(None) is None
