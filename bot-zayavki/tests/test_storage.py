from __future__ import annotations

import threading

import pytest
from support import ADMIN_ID, CLIENT_ID, DAY
from zayavka.models import Booking
from zayavka.storage import (
    BookingNotFound,
    MemoryStorage,
    SQLiteStorage,
    SlotTakenError,
)


def booking(**overrides) -> Booking:
    data = dict(
        id=None,
        user_id=CLIENT_ID,
        service_id="diagnostics",
        date=DAY,
        time="10:00",
        duration_min=30,
        name="Анна",
        phone="+79131234567",
    )
    data.update(overrides)
    return Booking(**data)


@pytest.fixture(params=["memory", "sqlite"])
def storage(request, tmp_path):
    if request.param == "memory":
        store = MemoryStorage()
    else:
        store = SQLiteStorage(tmp_path / "bookings.sqlite3")
    yield store
    store.close()


def test_add_get_and_numbering(storage) -> None:
    first = booking(time="10:00")
    saved = storage.add_booking(first)
    assert saved.id == 1
    assert saved.status == "new"
    assert saved.created_at
    assert first.id is None  # входной объект не меняется
    second = storage.add_booking(booking(time="11:00", name="Борис", user_id=ADMIN_ID))
    assert second.id == 2
    got = storage.get(1)
    assert got is not None
    assert got.name == "Анна" and got.phone == "+79131234567"
    assert storage.get(999) is None
    assert [item.id for item in storage.list_all()] == [1, 2]
    assert {item.id for item in storage.list_active()} == {1, 2}


def test_list_is_sorted_by_date_and_time(storage) -> None:
    later_day = storage.add_booking(booking(date="2026-03-17", time="10:00"))
    late = storage.add_booking(booking(time="16:00"))
    early = storage.add_booking(booking(time="09:00"))
    assert [item.id for item in storage.list_all()] == [early.id, late.id, later_day.id]


def test_created_at_is_kept(storage) -> None:
    saved = storage.add_booking(booking(created_at="2026-01-01T00:00:00+00:00"))
    assert saved.created_at == "2026-01-01T00:00:00+00:00"


def test_overlap_is_rejected_and_adjacent_is_allowed(storage) -> None:
    first = storage.add_booking(booking(time="10:00", duration_min=60))
    with pytest.raises(SlotTakenError):
        storage.add_booking(booking(time="10:00", duration_min=20))
    with pytest.raises(SlotTakenError):
        storage.add_booking(booking(time="10:30", duration_min=30))
    adjacent = storage.add_booking(booking(time="11:00", duration_min=30))
    assert adjacent.id == first.id + 1
    other_day = storage.add_booking(booking(date="2026-03-17", time="10:00", duration_min=60))
    assert other_day.id is not None
    assert len(storage.list_active()) == 3


def test_cancelled_booking_does_not_hold_window_and_leaves_user_list(storage) -> None:
    first = storage.add_booking(booking(user_id=CLIENT_ID, time="10:00", duration_min=60))
    other_user = storage.add_booking(booking(user_id=2, time="11:00", duration_min=30))
    updated = storage.set_status(first.id, "cancelled")
    assert updated.status == "cancelled"
    assert storage.get(first.id).status == "cancelled"
    assert {item.id for item in storage.list_active()} == {other_user.id}
    assert storage.list_for_user(CLIENT_ID) == []
    assert [item.id for item in storage.list_for_user(2)] == [other_user.id]
    assert len(storage.list_all()) == 2
    replacement = storage.add_booking(booking(user_id=3, time="10:00", duration_min=60))
    assert replacement.id is not None
    assert replacement.status == "new"


def test_confirm_frees_nothing(storage) -> None:
    saved = storage.add_booking(booking(time="10:00", duration_min=30))
    assert storage.set_status(saved.id, "confirmed").status == "confirmed"
    with pytest.raises(SlotTakenError):
        storage.add_booking(booking(time="10:00", duration_min=30))
    assert [item.id for item in storage.list_active()] == [saved.id]


def test_set_status_validates_and_missing_id(storage) -> None:
    saved = storage.add_booking(booking())
    with pytest.raises(ValueError):
        storage.set_status(saved.id, "archived")
    assert storage.get(saved.id).status == "new"
    with pytest.raises(BookingNotFound):
        storage.set_status(12345, "confirmed")
    with pytest.raises(BookingNotFound):
        storage.set_status(12345, "cancelled")


def test_delete_user_data_only_touches_one_user(storage) -> None:
    one = storage.add_booking(booking(user_id=CLIENT_ID, time="10:00"))
    two = storage.add_booking(booking(user_id=CLIENT_ID, time="10:30"))
    stranger = storage.add_booking(booking(user_id=2, time="11:00"))
    assert storage.delete_user_data(CLIENT_ID) == 2
    assert storage.get(one.id) is None and storage.get(two.id) is None
    assert storage.get(stranger.id) is not None
    assert [item.id for item in storage.list_all()] == [stranger.id]
    assert storage.delete_user_data(CLIENT_ID) == 0
    # Освободившееся окно снова можно занять
    again = storage.add_booking(booking(user_id=3, time="10:00"))
    assert again.id is not None


def test_missing_ids_are_none_or_exception(storage) -> None:
    assert storage.get(42) is None
    with pytest.raises(BookingNotFound):
        storage.set_status(42, "new")


def test_memory_and_sqlite_are_thread_safe_for_same_slot() -> None:
    for kind in ("memory", "sqlite"):
        if kind == "memory":
            store = MemoryStorage()
        else:
            import tempfile
            from pathlib import Path

            directory = tempfile.TemporaryDirectory()
            store = SQLiteStorage(Path(directory.name) / "race.sqlite3")
        try:
            barrier = threading.Barrier(8)
            lock = threading.Lock()
            winners: list[int] = []
            conflicts: list[str] = []

            def worker(index: int) -> None:
                barrier.wait()
                try:
                    saved = store.add_booking(booking(name=f"Гость {index}", time="10:00"))
                    with lock:
                        winners.append(saved.id)
                except SlotTakenError as error:
                    with lock:
                        conflicts.append(str(error))

            threads = [threading.Thread(target=worker, args=(i,)) for i in range(8)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(timeout=10)
            assert len(winners) == 1, kind
            assert len(conflicts) == 7, kind
            assert len(store.list_all()) == 1, kind
        finally:
            store.close()
            if kind == "sqlite":
                directory.cleanup()


def test_sqlite_persists_between_connections(tmp_path) -> None:
    path = tmp_path / "nested" / "bot.sqlite3"
    first = SQLiteStorage(path)
    saved = first.add_booking(booking(time="10:00", duration_min=60))
    first.set_status(saved.id, "confirmed")
    first.close()

    second = SQLiteStorage(path)
    try:
        restored = second.get(saved.id)
        assert restored is not None
        assert restored.status == "confirmed"
        assert restored.name == "Анна"
        assert restored.phone == "+79131234567"
        assert restored.duration_min == 60
        other = second.add_booking(booking(time="11:30"))
        assert other.id == saved.id + 1
    finally:
        second.close()


def test_two_sqlite_connections_do_not_double_book(tmp_path) -> None:
    path = tmp_path / "shared.sqlite3"
    left = SQLiteStorage(path)
    right = SQLiteStorage(path)
    try:
        barrier = threading.Barrier(2)
        lock = threading.Lock()
        outcomes: list[str] = []

        def worker(store, name: str) -> None:
            barrier.wait()
            try:
                store.add_booking(booking(name=name, time="10:00", duration_min=30))
                outcome = "ok"
            except SlotTakenError:
                outcome = "taken"
            with lock:
                outcomes.append(outcome)

        threads = [
            threading.Thread(target=worker, args=(left, "Первый")),
            threading.Thread(target=worker, args=(right, "Второй")),
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=10)
        assert sorted(outcomes) == ["ok", "taken"]
        assert len(left.list_all()) == 1
    finally:
        left.close()
        right.close()
